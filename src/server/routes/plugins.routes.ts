import type { Request, RequestHandler, Response } from 'express';
import { Router } from 'express';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { CoreServices } from '../../core/container.ts';
import { requestContext } from '../http/context.ts';
import { sendInline } from '../http/download.ts';
import { requestOrigin } from '../http/origin.ts';

function publicOriginOf(req: Request): string | null {
  const origin = requestOrigin(req);
  return origin === null ? null : `${origin.protocol}://${origin.host}`;
}

/**
 * A plugin can return a private-storage file descriptor instead of a JSON
 * body. The host resolves the path inside that plugin's storage and streams it
 * through the existing single-range response helper, so video seeking never
 * buffers the whole file and plugins still never receive a user file path.
 */
async function sendPluginFile(
  services: CoreServices,
  name: string,
  req: Request,
  res: Response,
  response: { status: number; headers: Record<string, string>; body: unknown },
): Promise<boolean> {
  const body = response.body as { __cloudboxFile?: unknown; mime?: unknown; name?: unknown } | null;
  if (body === null || typeof body !== 'object' || typeof body.__cloudboxFile !== 'string') return false;
  const absolutePath = services.plugins.resolveStoragePath(name, body.__cloudboxFile);
  if (absolutePath === null) {
    res.status(400).json({ code: 'PLUGIN_FILE_INVALID', message: '插件返回了非法文件路径' });
    return true;
  }
  try {
    const info = await stat(absolutePath);
    if (!info.isFile()) throw new Error('not a file');
    const mime = typeof body.mime === 'string' && /^(video|audio|image)\/[a-z0-9.+-]+$/i.test(body.mime)
      ? body.mime
      : 'application/octet-stream';
    const name = typeof body.name === 'string' ? path.basename(body.name) : path.basename(absolutePath);
    await sendInline(req, res, {
      absolutePath,
      relativePath: body.__cloudboxFile,
      name,
      size: info.size,
      modifiedAt: Math.trunc(info.mtimeMs),
    }, mime);
  } catch {
    if (!res.headersSent) res.status(404).json({ code: 'PLUGIN_FILE_NOT_FOUND', message: '插件预览文件不存在' });
  }
  return true;
}

/**
 * Token-only external bridge routes. Only plugins whose manifest declares
 * tokenAuth:true are allowed through; the plugin itself must validate the
 * X-Auth-Token header. Session/CSRF routes remain in createPluginsRouter.
 */
export function createExternalPluginsRouter(services: CoreServices): Router {
  const router = Router();

  router.use('/:name', async (req, res, next) => {
    const name = Array.isArray(req.params.name) ? req.params.name[0] ?? '' : (req.params.name ?? '');
    if (name === 'slots' || name === 'previewers') {
      next();
      return;
    }
    const record = services.plugins.list().find((entry) => entry.name === name);
    let tokenAuth = false;
    try {
      tokenAuth = record !== undefined && (JSON.parse(record.manifestJson) as { tokenAuth?: unknown }).tokenAuth === true;
    } catch {
      tokenAuth = false;
    }
    if (!tokenAuth) {
      next();
      return;
    }
    // Slot iframes are sandboxed without same-origin. Token-auth plugin UIs
    // therefore use an explicit bearer header, with token validation done by
    // the plugin via ctx.ui.resolveToken().
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'x-auth-token, authorization, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    // Sandboxed slot iframes have an opaque origin; Helmet's default CORP
    // same-origin would block their CORS fetch responses even with ACAO "*".
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    if (req.get('x-auth-token') === undefined && req.get('authorization') === undefined) {
      next();
      return;
    }

    const prefix = `/api/plugins/${name}`;
    const original = req.originalUrl.split('?')[0] ?? '';
    const relative = original.startsWith(prefix) ? original.slice(prefix.length) : req.path;
    const query: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') query[key] = value;
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string' && key !== 'cookie') headers[key] = value;
    }

    try {
      const response = await services.plugins.proxy(name, {
        method: req.method,
        path: relative === '' ? '/' : relative,
        query,
        headers,
        body: req.body ?? null,
        user: null,
        ip: req.ip ?? null,
        publicOrigin: publicOriginOf(req),
      });
      if (response === null) {
        res.status(404).json({ code: 'PLUGIN_NOT_RUNNING', message: '插件未启用或未运行' });
        return;
      }
      if (await sendPluginFile(services, name, req, res, response)) return;
      if (typeof response.body === 'string') {
        res.status(response.status).set(response.headers).send(response.body);
      } else {
        res.status(response.status).set(response.headers).json(response.body);
      }
    } catch (error) {
      res.status(502).json({
        code: 'PLUGIN_PROXY_FAILED',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  return router;
}

export function createPluginsRouter(
  services: CoreServices,
  deps: { csrf: RequestHandler },
): Router {
  const router = Router();

  router.get('/slots', (req, res) => {
    res.json(services.plugins.getUiSlots(req.user!.id));
  });

  router.get('/previewers', (_req, res) => {
    res.json(services.plugins.previewers());
  });

  router.use('/:name', deps.csrf, async (req, res) => {
    const name = Array.isArray(req.params.name) ? req.params.name[0] ?? '' : (req.params.name ?? '');
    const prefix = `/api/plugins/${name}`;
    const original = req.originalUrl.split('?')[0] ?? '';
    const relative = original.startsWith(prefix) ? original.slice(prefix.length) : req.path;
    const query: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') query[key] = value;
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string' && key !== 'cookie' && key !== 'authorization') {
        headers[key] = value;
      }
    }

    let fileContent: string | undefined;
    if (relative === '/preview' && typeof query.path === 'string') {
      const extension = path.extname(query.path).toLowerCase();
      if (services.plugins.previewers()[extension] !== name) {
        res.status(404).json({ code: 'PREVIEWER_NOT_FOUND', message: '插件未声明预览此类型' });
        return;
      }
      if (!services.plugins.isBinaryPreview(name, extension)) {
        try {
          fileContent = (await services.files.readText(
            req.user!,
            query.path,
            requestContext(req, res),
          )).content;
        } catch (error) {
          res.status(400).json({
            code: 'PREVIEW_READ_FAILED',
            message: error instanceof Error ? error.message : String(error),
          });
          return;
        }
      }
    }

    try {
      const response = await services.plugins.proxy(name, {
        method: req.method,
        path: relative === '' ? '/' : relative,
        query,
        headers,
        body: req.body ?? null,
        user: req.user
          ? { id: req.user.id, username: req.user.username, role: req.user.role }
          : null,
        ip: req.ip ?? null,
        publicOrigin: publicOriginOf(req),
        ...(fileContent === undefined ? {} : { fileContent }),
      });
      if (response === null) {
        res.status(404).json({ code: 'PLUGIN_NOT_RUNNING', message: '插件未启用或未运行' });
        return;
      }
      if (await sendPluginFile(services, name, req, res, response)) return;
      if (typeof response.body === 'string') {
        res.status(response.status).set(response.headers).send(response.body);
      } else {
        res.status(response.status).set(response.headers).json(response.body);
      }
    } catch (error) {
      res.status(502).json({
        code: 'PLUGIN_PROXY_FAILED',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  return router;
}
