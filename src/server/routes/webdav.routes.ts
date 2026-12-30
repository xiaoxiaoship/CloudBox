import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import type { CoreServices } from '../../core/container.ts';
import { FileServiceError, type DownloadTarget } from '../../core/services/fileService.ts';
import { normalizeRelativePath, PathSecurityError } from '../../core/security/safePath.ts';
import type { SessionUser } from '../../core/types/models.ts';
import { sendInline } from '../http/download.ts';
import { requestContext } from '../http/context.ts';

class DavHttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'DavHttpError';
    this.status = status;
    this.code = code;
  }
}

type DavTarget = DownloadTarget & { isDirectory: boolean };

function basicCredentials(req: import('express').Request): { username: string; token: string } | null {
  const header = req.get('authorization');
  if (!header || !/^Basic\s+/i.test(header)) return null;
  try {
    const decoded = Buffer.from(header.replace(/^Basic\s+/i, ''), 'base64').toString('utf8');
    const index = decoded.indexOf(':');
    if (index < 0) return null;
    return { username: decoded.slice(0, index), token: decoded.slice(index + 1) };
  } catch {
    return null;
  }
}

function rawPath(req: import('express').Request): string {
  const rawUrl = (req.originalUrl.split('?')[0] ?? '');
  const raw = rawUrl.startsWith('/webdav') ? rawUrl.slice('/webdav'.length) : '';
  return raw === '' ? '/' : raw;
}

function decodeDavPath(raw: string): string {
  if (raw === '' || raw === '/') return '';
  if (raw.startsWith('//') || raw.startsWith('/\\')) {
    throw new PathSecurityError('PATH_INVALID', '不允许使用 UNC 或绝对路径');
  }
  const withoutLeading = raw.replace(/^\/+/, '');
  if (/%2e|%2f|%5c/i.test(withoutLeading)) {
    throw new PathSecurityError('PATH_INVALID', '路径包含可疑的百分号编码');
  }
  const decoded = withoutLeading.split('/').map((part) => {
    try { return decodeURIComponent(part); } catch { throw new PathSecurityError('PATH_INVALID', '路径编码不合法'); }
  }).join('/');
  return normalizeRelativePath(decoded);
}

function destinationPath(req: import('express').Request): string {
  const value = req.get('destination');
  if (!value) throw new DavHttpError(400, 'DESTINATION_REQUIRED', '缺少 Destination 请求头');
  let url: URL;
  try { url = new URL(value, 'http://cloudbox.invalid'); } catch { throw new DavHttpError(400, 'DESTINATION_INVALID', 'Destination 不合法'); }
  if (!url.pathname.startsWith('/webdav')) throw new DavHttpError(400, 'DESTINATION_OUTSIDE', 'Destination 必须位于 /webdav/ 下');
  const raw = url.pathname.slice('/webdav'.length);
  return decodeDavPath(raw === '' ? '/' : raw);
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function hrefFor(relative: string, isDirectory: boolean): string {
  const encoded = relative === '' ? '' : relative.split('/').map(encodeURIComponent).join('/');
  if (encoded === '') return '/webdav/';
  return `/webdav/${encoded}${isDirectory ? '/' : ''}`;
}

function davDate(ms: number): string {
  return new Date(ms).toUTCString();
}

interface DavQuota {
  quotaBytes: number | null;
  usedBytes: number;
}

function propResponse(
  href: string,
  name: string,
  isDirectory: boolean,
  size: number,
  mtime: number,
  quota?: DavQuota,
): string {
  const resourceType = isDirectory ? '<D:resourcetype><D:collection/></D:resourcetype>' : '<D:resourcetype/>';
  const length = isDirectory ? '' : `<D:getcontentlength>${size}</D:getcontentlength>`;
  const contentType = isDirectory ? '' : '<D:getcontenttype>application/octet-stream</D:getcontenttype>';
  const etag = `W/&quot;${size}-${Math.trunc(mtime)}&quot;`;
  // RFC 4331 quota properties are what Windows Explorer uses for capacity.
  // When the user has no quota limit, deliberately omit both properties.
  const quotaXml = isDirectory && quota !== undefined && quota.quotaBytes !== null
    ? `<D:quota-used-bytes>${quota.usedBytes}</D:quota-used-bytes><D:quota-available-bytes>${Math.max(0, quota.quotaBytes - quota.usedBytes)}</D:quota-available-bytes>`
    : '';
  return `<D:response><D:href>${xmlEscape(href)}</D:href><D:propstat><D:prop><D:displayname>${xmlEscape(name)}</D:displayname>${resourceType}<D:getlastmodified>${davDate(mtime)}</D:getlastmodified>${length}${contentType}<D:getetag>${etag}</D:getetag>${quotaXml}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

function parentAndName(relative: string): { parent: string; name: string } {
  const slash = relative.lastIndexOf('/');
  return slash < 0
    ? { parent: '', name: relative }
    : { parent: relative.slice(0, slash), name: relative.slice(slash + 1) };
}

function errorStatus(error: unknown): number {
  if (error instanceof DavHttpError) return error.status;
  if (error instanceof PathSecurityError) return error.httpStatus;
  if (error instanceof FileServiceError) return error.httpStatus;
  return 500;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'WebDAV 操作失败';
}

export function createWebdavRouter(services: CoreServices): Router {
  const router = Router();

  router.use(async (req, res, next) => {
    const credentials = basicCredentials(req);
    if (credentials === null) {
      challenge(res);
      auditAuthDenied(services, req, null, 'WEBDAV_AUTH_REQUIRED');
      res.status(401).end();
      return;
    }
    const auth = services.webdav.authenticate(credentials.username, credentials.token);
    if (!auth.ok) {
      auditAuthDenied(services, req, null, auth.code === 'disabled' ? 'WEBDAV_DISABLED' : 'WEBDAV_AUTH_INVALID');
      if (auth.code === 'disabled') {
        res.status(403).end();
        return;
      }
      challenge(res);
      res.status(401).end();
      return;
    }
    req.user = auth.user;
    res.setHeader('DAV', '1');
    res.setHeader('MS-Author-Via', 'DAV');
    try {
      await handle(req, res, auth.user);
      if (!res.headersSent) res.status(204).end();
    } catch (error) {
      if (!res.headersSent) {
        auditDenied(services, req, auth.user, error);
        const status = errorStatus(error);
        if (status === 401) challenge(res);
        res.status(status).type('text/plain').send(errorMessage(error));
      } else if (!res.destroyed) {
        res.end();
      }
    }
    void next;
  });

  return router;

  async function handle(req: import('express').Request, res: import('express').Response, user: SessionUser): Promise<void> {
    const ctx = requestContext(req, res);
    const method = req.method.toUpperCase();
    if (method === 'OPTIONS') {
      res.setHeader('Allow', 'OPTIONS, PROPFIND, GET, HEAD, PUT, MKCOL, DELETE, MOVE, COPY');
      res.setHeader('DAV', '1');
      res.status(200).end();
      return;
    }
    if (method === 'LOCK' || method === 'UNLOCK') {
      res.status(501).type('text/plain').send('WebDAV locking is not implemented');
      return;
    }
    if (!['PROPFIND', 'GET', 'HEAD', 'PUT', 'MKCOL', 'DELETE', 'MOVE', 'COPY'].includes(method)) {
      res.setHeader('Allow', 'OPTIONS, PROPFIND, GET, HEAD, PUT, MKCOL, DELETE, MOVE, COPY');
      res.status(405).end();
      return;
    }
    const relative = decodeDavPath(rawPath(req));
    const exists = await inspectOptional(user, relative, ctx);
    switch (method) {
      case 'PROPFIND':
        await handlePropfind(req, res, user, relative, ctx);
        return;
      case 'GET':
      case 'HEAD':
        if (relative === '' || exists?.isDirectory === true) throw new DavHttpError(405, 'NOT_A_FILE', '目录不能下载');
        await handleGet(req, res, user, relative, ctx);
        return;
      case 'PUT':
        if (relative === '') throw new DavHttpError(405, 'NOT_A_FILE', '不能写入根目录');
        await handlePut(req, res, user, relative, ctx);
        return;
      case 'MKCOL': {
        if (relative === '') throw new DavHttpError(405, 'NOT_ALLOWED', '根目录已存在');
        if (exists !== null) throw new DavHttpError(405, 'ALREADY_EXISTS', '目标已存在');
        const { parent, name } = parentAndName(relative);
        try {
          await services.files.createFolder(user, parent, name, ctx);
        } catch (error) {
          if (error instanceof PathSecurityError && error.httpStatus === 404) throw new DavHttpError(409, 'CONFLICT', '父目录不存在');
          throw error;
        }
        res.status(201).end();
        return;
      }
      case 'DELETE':
        if (relative === '') throw new DavHttpError(405, 'NOT_ALLOWED', '不能删除根目录');
        if (exists === null) throw new DavHttpError(404, 'NOT_FOUND', '目标不存在');
        await services.files.remove(user, [relative], ctx);
        res.status(204).end();
        return;
      case 'MOVE':
      case 'COPY':
        await handleTransfer(req, res, user, relative, method === 'MOVE', ctx);
        return;
    }
  }

  async function inspectOptional(user: SessionUser, relative: string, ctx: ReturnType<typeof requestContext>): Promise<DavTarget | null> {
    try {
      const target = await services.files.inspectPath(user, relative, ctx, 'webdav.inspect');
      const info = await lstat(target.absolutePath);
      return Object.assign(target, { isDirectory: info.isDirectory() }) as DavTarget;
    } catch (error) {
      if (error instanceof FileServiceError && error.httpStatus === 404) return null;
      if (error instanceof PathSecurityError && (error.httpStatus === 404 || error.code === 'PATH_NOT_FOUND')) return null;
      throw error;
    }
  }

  async function handlePropfind(
    req: import('express').Request,
    res: import('express').Response,
    user: SessionUser,
    relative: string,
    ctx: ReturnType<typeof requestContext>,
  ): Promise<void> {
    const depthHeader = (req.get('depth') ?? '1').trim().toLowerCase();
    if (depthHeader !== '0' && depthHeader !== '1') throw new DavHttpError(403, 'FINITE_DEPTH_REQUIRED', '仅支持 Depth: 0 或 Depth: 1');
    const target = await inspectOptional(user, relative, ctx);
    if (target === null) throw new DavHttpError(404, 'NOT_FOUND', '目标不存在');
    const isDirectory = target.isDirectory;
    const usage = services.files.getUsage(user);
    const quota: DavQuota = { quotaBytes: usage.quotaBytes, usedBytes: usage.usedBytes };
    const parts: string[] = [propResponse(
      hrefFor(relative, isDirectory),
      relative === '' ? 'root' : path.posix.basename(relative),
      isDirectory,
      target.size,
      target.modifiedAt,
      quota,
    )];
    if (isDirectory && depthHeader === '1') {
      const listing = await services.files.list(user, relative, ctx);
      for (const entry of listing.entries) {
        const entryIsDir = entry.type === 'dir';
        parts.push(propResponse(
          hrefFor(entry.path, entryIsDir),
          entry.name,
          entryIsDir,
          entry.size ?? 0,
          entry.modifiedAt,
          quota,
        ));
      }
    }
    const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${parts.join('')}</D:multistatus>`;
    res.status(207).type('application/xml; charset=utf-8').send(xml);
  }

  async function handleGet(
    req: import('express').Request,
    res: import('express').Response,
    user: SessionUser,
    relative: string,
    ctx: ReturnType<typeof requestContext>,
  ): Promise<void> {
    const target = await services.files.openDownload(user, relative, ctx);
    await sendInline(req, res, target, 'application/octet-stream');
  }

  async function handlePut(
    req: import('express').Request,
    res: import('express').Response,
    user: SessionUser,
    relative: string,
    ctx: ReturnType<typeof requestContext>,
  ): Promise<void> {
    const { parent, name } = parentAndName(relative);
    const prepared = services.files.prepareUpload(user, parent, name, true, ctx);
    if ((req.get('if-none-match') ?? '').trim() === '*' && prepared.existingSize > 0) {
      throw new DavHttpError(412, 'PRECONDITION_FAILED', '目标已存在');
    }
    const contentLength = Number(req.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > prepared.limitBytes) {
      req.resume();
      throw new DavHttpError(413, 'PAYLOAD_TOO_LARGE', '文件超出可用配额或单文件大小限制');
    }
    const tempPath = path.join(services.files.getTempDir(), `${randomUUID()}.part`);
    let size = 0;
    try {
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          size += chunk.length;
          if (size > prepared.limitBytes) {
            callback(new DavHttpError(413, 'PAYLOAD_TOO_LARGE', '文件超出可用配额或单文件大小限制'));
            return;
          }
          callback(null, chunk);
        },
      });
      await pipeline(req, limiter, createWriteStream(tempPath, { flags: 'wx' }));
      const entry = await services.files.runExclusive(user.id, () => services.files.commitUpload(user, prepared, tempPath, size, ctx));
      res.status(prepared.existingSize > 0 ? 204 : 201).json({ path: entry.path, size });
    } catch (error) {
      services.files.auditUploadFailure(user, prepared.relativePath, error, ctx);
      throw error;
    } finally {
      await unlink(tempPath).catch(() => {});
    }
  }

  async function handleTransfer(
    req: import('express').Request,
    res: import('express').Response,
    user: SessionUser,
    source: string,
    move: boolean,
    ctx: ReturnType<typeof requestContext>,
  ): Promise<void> {
    if (source === '') throw new DavHttpError(405, 'NOT_ALLOWED', '不能移动或复制根目录');
    const destination = destinationPath(req);
    if (destination === '') throw new DavHttpError(405, 'NOT_ALLOWED', '不能覆盖根目录');
    if (source === destination) {
      if (move) { res.status(204).end(); return; }
      throw new DavHttpError(403, 'INVALID_DESTINATION', '不能复制到自身');
    }
    const overwrite = (req.get('overwrite') ?? 'T').trim().toUpperCase() !== 'F';
    let destinationExists = false;
    try {
      const existing = await inspectOptional(user, destination, ctx);
      destinationExists = existing !== null;
    } catch (error) {
      if (!(error instanceof PathSecurityError && error.httpStatus === 404)) throw error;
    }
    if (destinationExists && !overwrite) throw new DavHttpError(412, 'PRECONDITION_FAILED', '目标已存在且 Overwrite 为 F');
    if (destinationExists) await services.files.remove(user, [destination], ctx);

    const { parent: sourceParent, name: sourceName } = parentAndName(source);
    const { parent: destinationParent, name: destinationName } = parentAndName(destination);
    try {
      if (destinationName === sourceName) {
        if (move) await services.files.move(user, [source], destinationParent, ctx);
        else await services.files.copy(user, [source], destinationParent, ctx);
      } else {
        const tempName = `webdav-tmp-${randomUUID()}`;
        await services.files.createFolder(user, '', tempName, ctx);
        try {
          if (move) await services.files.move(user, [source], tempName, ctx);
          else await services.files.copy(user, [source], tempName, ctx);
          const staged = `${tempName}/${sourceName}`;
          await services.files.rename(user, staged, destinationName, ctx);
          await services.files.move(user, [`${tempName}/${destinationName}`], destinationParent, ctx);
        } finally {
          await services.files.remove(user, [tempName], ctx).catch(() => {});
        }
      }
    } catch (error) {
      if (error instanceof PathSecurityError && error.httpStatus === 404) throw new DavHttpError(409, 'CONFLICT', '目标父目录不存在');
      throw error;
    }
    void sourceParent;
    res.status(destinationExists ? 204 : 201).end();
  }
}

function challenge(res: import('express').Response): void {
  res.setHeader('WWW-Authenticate', 'Basic realm="CloudBox WebDAV", charset="UTF-8"');
}

function auditAuthDenied(services: CoreServices, req: import('express').Request, user: SessionUser | null, code: string): void {
  services.audit.record({
    actorType: user === null ? 'anonymous' : user.role === 'admin' ? 'admin' : 'user',
    actorId: user?.id ?? null,
    action: 'webdav.auth',
    result: 'denied',
    targetType: 'webdav',
    targetId: null,
    targetPath: null,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
    requestId: resRequestId(req),
    detail: { code, method: req.method },
  });
}

function auditDenied(services: CoreServices, req: import('express').Request, user: SessionUser, error: unknown): void {
  const code = error instanceof Error && 'code' in error ? String((error as { code?: unknown }).code) : errorStatus(error);
  services.audit.record({
    actorType: user.role === 'admin' ? 'admin' : 'user',
    actorId: user.id,
    action: 'webdav.request',
    result: 'denied',
    targetType: 'webdav',
    targetId: String(user.id),
    targetPath: req.originalUrl.split('?')[0] ?? null,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
    requestId: resRequestId(req),
    detail: { code, method: req.method, message: errorMessage(error) },
  });
}

function resRequestId(req: import('express').Request): string | null {
  const value = (req.res?.locals as { requestId?: unknown } | undefined)?.requestId;
  return typeof value === 'string' ? value : null;
}
