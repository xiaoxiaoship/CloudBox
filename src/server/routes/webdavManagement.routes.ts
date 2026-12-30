import { Router, type Request, type RequestHandler } from 'express';
import type { CoreServices } from '../../core/container.ts';
import type { SessionUser } from '../../core/types/models.ts';
import { requestOrigin } from '../http/origin.ts';

function webdavUrl(services: CoreServices, req: Request): string {
  return services.hosting.absoluteUrl(
    '/webdav/',
    requestOrigin(req),
    services.settings.get('webdav.addressMode'),
    services.settings.get('webdav.base_url'),
  );
}

function statusWithUrl(services: CoreServices, req: Request, user: SessionUser): Record<string, unknown> {
  return { ...services.webdav.status(user), url: webdavUrl(services, req) };
}

export function createWebdavManagementRouter(services: CoreServices, deps: { csrf: RequestHandler }): Router {
  const router = Router();

  router.get('/status', (req, res) => {
    res.json(statusWithUrl(services, req, req.user!));
  });

  router.post('/enable', deps.csrf, (req, res) => {
    try {
      const status = services.webdav.enable(req.user!);
      services.audit.record({
        actorType: req.user!.role === 'admin' ? 'admin' : 'user',
        actorId: req.user!.id,
        action: 'webdav.enable',
        result: 'success',
        targetType: 'user',
        targetId: String(req.user!.id),
        ip: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
        requestId: (res.locals.requestId as string | undefined) ?? null,
      });
      res.json({ ...status, url: webdavUrl(services, req) });
    } catch (error) {
      res.status(403).json({ code: 'WEBDAV_DISABLED', message: error instanceof Error ? error.message : 'WebDAV 不可用' });
    }
  });

  router.post('/disable', deps.csrf, (req, res) => {
    services.webdav.disable(req.user!);
    services.audit.record({
      actorType: req.user!.role === 'admin' ? 'admin' : 'user',
      actorId: req.user!.id,
      action: 'webdav.disable',
      result: 'success',
      targetType: 'user',
      targetId: String(req.user!.id),
      ip: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
      requestId: (res.locals.requestId as string | undefined) ?? null,
    });
    res.json(statusWithUrl(services, req, req.user!));
  });

  router.post('/token', deps.csrf, (req, res) => {
    try {
      const status = services.webdav.resetToken(req.user!);
      services.audit.record({
        actorType: req.user!.role === 'admin' ? 'admin' : 'user',
        actorId: req.user!.id,
        action: 'webdav.token.reset',
        result: 'success',
        targetType: 'user',
        targetId: String(req.user!.id),
        ip: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
        requestId: (res.locals.requestId as string | undefined) ?? null,
      });
      res.json({ ...status, url: webdavUrl(services, req) });
    } catch (error) {
      res.status(403).json({ code: 'WEBDAV_DISABLED', message: error instanceof Error ? error.message : 'WebDAV 不可用' });
    }
  });

  router.delete('/', deps.csrf, (req, res) => {
    const removed = services.webdav.remove(req.user!);
    services.audit.record({
      actorType: req.user!.role === 'admin' ? 'admin' : 'user',
      actorId: req.user!.id,
      action: 'webdav.delete',
      result: 'success',
      targetType: 'user',
      targetId: String(req.user!.id),
      ip: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
      requestId: (res.locals.requestId as string | undefined) ?? null,
      detail: { removed },
    });
    res.json(statusWithUrl(services, req, req.user!));
  });

  return router;
}
