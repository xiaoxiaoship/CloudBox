import express, { Router, type RequestHandler } from 'express';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { z } from 'zod';
import type { CoreServices } from '../../core/container.ts';

export function createAdminPluginsRouter(
  services: CoreServices,
  csrf: RequestHandler,
): Router {
  const router = Router();
  const nameOf = (value: string | string[] | undefined): string => Array.isArray(value) ? value[0] ?? '' : (value ?? '');

  router.post('/import', csrf, express.raw({ type: 'application/zip', limit: '101mb' }), async (req, res) => {
    const fileName = req.get('x-plugin-filename') ?? '';
    if (!/^[^/\\]+\.zip$/i.test(fileName) || !Buffer.isBuffer(req.body)) {
      res.status(400).json({ code: 'INVALID_PLUGIN_PACKAGE', message: '请上传 ZIP 插件包' });
      return;
    }
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'cloudbox-plugin-'));
    const file = path.join(temporary, fileName);
    try {
      await writeFile(file, req.body);
      const result = await services.plugins.importZip(file);
      const user = res.locals.adminUser as { id: number };
      services.audit.record({ actorType: 'admin', actorId: user.id, action: 'plugin.import', result: 'success', targetType: 'plugin', detail: { fileName } });
      res.json(result);
    } catch (error) {
      res.status(400).json({ code: 'PLUGIN_IMPORT_FAILED', message: error instanceof Error ? error.message : String(error) });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  router.get('/', (_req, res) => {
    res.json(services.plugins.list());
  });

  router.get('/:name/config', (req, res) => {
    try {
      res.json(services.plugins.getConfig(nameOf(req.params.name)));
    } catch (error) {
      res.status(404).json({ code: 'PLUGIN_CONFIG_NOT_FOUND', message: error instanceof Error ? error.message : String(error) });
    }
  });

  /**
   * Authenticated plugin-admin API bridge. Only an admin session (mounted by
   * createAdminApp) plus CSRF can reach it, and it is scoped to the named
   * plugin; the plugin must still check `req.admin === true` on its routes.
   */
  router.all('/:name/proxy/*splat', csrf, async (req, res) => {
    const name = nameOf(req.params.name);
    const splat = req.params.splat;
    const suffix = Array.isArray(splat) ? splat.join('/') : (splat ?? '');
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') query.set(key, value);
    }
    const queryString = query.toString();
    const path = `/${suffix}${queryString === '' ? '' : `?${queryString}`}`;
    if (path.length > 2_000 || /[\r\n]/.test(path)) {
      res.status(400).json({ code: 'PLUGIN_ADMIN_PATH_INVALID', message: '插件管理接口路径不合法' });
      return;
    }
    const admin = res.locals.adminUser as { id: number; username: string };
    try {
      const response = await services.plugins.proxyAdmin(name, {
        method: req.method,
        path,
        body: req.body ?? null,
        admin: { id: admin.id, username: admin.username },
        ip: req.ip ?? null,
      });
      if (response === null) {
        res.status(404).json({ code: 'PLUGIN_NOT_RUNNING', message: '插件未启用或未运行' });
        return;
      }
      if (typeof response.body === 'string') {
        res.status(response.status).set(response.headers).send(response.body);
      } else {
        res.status(response.status).set(response.headers).json(response.body);
      }
    } catch (error) {
      res.status(502).json({
        code: 'PLUGIN_ADMIN_PROXY_FAILED',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  router.post('/:name/config', csrf, async (req, res) => {
    try {
      const config = await services.plugins.setConfig(
        nameOf(req.params.name),
        z.record(z.string(), z.unknown()).parse(req.body),
      );
      const user = res.locals.adminUser as { id: number };
      services.audit.record({
        actorType: 'admin',
        actorId: user.id,
        action: 'plugin.config',
        result: 'success',
        targetType: 'plugin',
        targetId: nameOf(req.params.name),
        detail: { keys: Object.keys(config) },
      });
      res.json(config);
    } catch (error) {
      res.status(400).json({ code: 'PLUGIN_CONFIG_INVALID', message: error instanceof Error ? error.message : String(error) });
    }
  });

  router.post('/:name/enabled', csrf, async (req, res) => {
    const input = z.object({ enabled: z.boolean() }).parse(req.body);
    await services.plugins.setEnabled(nameOf(req.params.name), input.enabled);
    res.json(services.plugins.list());
  });

  router.post('/:name/scopes', csrf, (req, res) => {
    const input = z.object({ scopes: z.array(z.string().max(64)).max(20) }).parse(req.body);
    const result = services.plugins.setGrantedScopes(nameOf(req.params.name), input.scopes);
    const user = res.locals.adminUser as { id: number };
    services.audit.record({
      actorType: 'admin',
      actorId: user.id,
      action: 'plugin.scopes',
      result: 'success',
      targetType: 'plugin',
      targetId: nameOf(req.params.name),
      detail: { scopes: input.scopes },
    });
    res.json(result);
  });

  router.post('/:name/web-override', csrf, (req, res) => {
    const input = z.object({ allowed: z.boolean() }).parse(req.body);
    services.plugins.setAllowWebOverride(nameOf(req.params.name), input.allowed);
    res.json(services.plugins.list());
  });

  router.delete('/:name', csrf, async (req, res) => {
    const name = nameOf(req.params.name);
    await services.plugins.uninstall(name);
    res.json(services.plugins.list());
  });

  router.get('/:name/admin/*splat', (req, res) => {
    const name = nameOf(req.params.name);
    const splat = req.params.splat;
    const relative = Array.isArray(splat) ? splat.join('/') : (splat ?? 'index.html');
    const target = services.plugins.getAdminUiPath(name, relative);
    if (target === null) {
      res.status(404).json({ code: 'PLUGIN_ADMIN_NOT_FOUND', message: '插件管理页面不存在' });
      return;
    }
    // The admin UI is embedded in a sandboxed opaque-origin iframe.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    // The admin app frames this page same-origin. Override Helmet's global
    // frame-ancestors 'none' and allow the inline style attributes used by the
    // plugin's own UI while keeping scripts self-hosted and network access off.
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
    );
    // Plugin roots may live under a dot-directory (for example .plugins in
    // tests or portable installs); sendFile rejects dotfile path segments by
    // default even though this is an explicitly resolved plugin asset.
    res.sendFile(path.resolve(target), { dotfiles: 'allow' });
  });

  return router;
}
