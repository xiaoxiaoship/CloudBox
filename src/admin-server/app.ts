import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { CoreServices } from '../core/container.ts';
import type { AdminAuthService } from '../core/services/admin/adminAuthService.ts';
import type { InitTokenService } from '../server-entry/initToken.ts';
import { createIntranetOnly } from './middleware/intranetOnly.ts';
import { createAdminCsrf, createRequireAdmin } from './middleware/adminAuth.ts';
import { createAdminAuthRouter } from './routes/auth.routes.ts';
import { createAdminWriteAudit } from './middleware/adminAudit.ts';
import { createAdminUsersRouter } from './routes/users.routes.ts';
import { createAdminServerRouter } from './routes/server.routes.ts';
import { createAdminSettingsRouter } from './routes/settings.routes.ts';
import { createAdminSystemRouter } from './routes/system.routes.ts';
import { createAdminFilesRouter } from './routes/files.routes.ts';
import { createAdminPluginsRouter } from './routes/plugins.routes.ts';
import { createAdminFrpRouter } from './routes/frp.routes.ts';
import { createAdminDdnsRouter } from './routes/ddns.routes.ts';
import { AdminDdnsService } from '../core/services/admin/adminDdnsService.ts';
import { createAdminCaRouter } from './routes/ca.routes.ts';
import { createAdminAppRouter } from './routes/app.routes.ts';
import { createAdminAnnouncementsRouter } from './routes/announcements.routes.ts';
import { AdminPersonalizationService } from '../core/services/admin/adminPersonalizationService.ts';
import type { AdminFrpService } from '../core/services/admin/adminFrpService.ts';
import type { AdminCaService } from '../core/services/admin/adminCaService.ts';
import type { AdminUserService } from '../core/services/admin/adminUserService.ts';
import type { AdminDirectoryService } from '../core/services/admin/adminDirectoryService.ts';
import type { UpdateManager } from '../core/services/updateManager.ts';
import type { ServiceController } from '../server-entry/serviceController.ts';
import type { AdminServerService } from '../core/services/admin/adminServerService.ts';

export interface AdminAppOptions {
  services: CoreServices;
  version: string;
  adminAuth?: AdminAuthService;
  initToken?: InitTokenService;
  adminUsers?: AdminUserService;
  serviceController?: ServiceController;
  adminServer?: AdminServerService;
  adminFrp?: AdminFrpService;
  adminCa?: AdminCaService;
  adminDist?: string;
  appInfo?: { dataDir: string; storageDir: string; pluginsDir: string };
  adminDirectory?: AdminDirectoryService;
  updateManager?: UpdateManager;
}

/**
 * 独立的 headless 管理端 Express 应用。
 * 不共享用户 Web 的 session/csrf/CSP；Phase 1 只提供健康检查。
 */
export function createAdminApp(options: AdminAppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        // Admin Web is HTTP by default; upgrading assets to HTTPS makes the
        // login/setup page blank because this port has no TLS listener.
        upgradeInsecureRequests: null,
      },
    },
    // HSTS is ignored on HTTP and must not be advertised by the plain admin port.
    strictTransportSecurity: false,
    crossOriginEmbedderPolicy: false,
  }));
  app.use(express.json({ limit: '5mb' }));
  app.use(createIntranetOnly(options.services.settings, options.services.audit));

  // Appearance is non-secret and must also be available on the login/setup
  // screen so the admin UI does not flash the default purple theme before auth.
  app.get('/api/admin/public/personalization', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(new AdminPersonalizationService(options.services).getPublic('/api/admin/public/personalization/asset'));
  });

  app.get('/api/admin/public/personalization/asset/:kind', (req, res) => {
    const kind = req.params.kind;
    if (kind !== 'background-dark' && kind !== 'background-light' && kind !== 'font') {
      res.status(404).json({ code: 'NOT_FOUND', message: '个性化素材不存在' });
      return;
    }
    const asset = new AdminPersonalizationService(options.services).readAssetBinary(kind);
    if (asset === null) {
      res.status(404).json({ code: 'NOT_FOUND', message: '个性化素材不存在' });
      return;
    }
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Content-Length', String(asset.bytes.length));
    res.end(asset.bytes);
  });

  /**
   * Sandboxed plugin admin pages have an opaque origin, so their relative
   * script/style requests do not carry the admin cookie. The UI shell is not
   * secret data; serve those static files publicly with a CSP that only allows
   * framing by the admin origin. All plugin data APIs remain session + CSRF
   * authenticated through /api/admin/plugins/:name/proxy/*.
   */
  app.get('/plugin-admin-ui/:name/*splat', (req, res) => {
    const name = Array.isArray(req.params.name) ? req.params.name[0] ?? '' : (req.params.name ?? '');
    const splat = req.params.splat;
    const relative = Array.isArray(splat) ? splat.join('/') : (splat ?? 'index.html');
    const target = options.services.plugins.getAdminUiPath(name, relative);
    if (target === null) {
      res.status(404).json({ code: 'PLUGIN_ADMIN_NOT_FOUND', message: '插件管理页面不存在' });
      return;
    }
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
    );
    res.sendFile(path.resolve(target), { dotfiles: 'allow' });
  });

  if (options.adminAuth !== undefined && options.initToken !== undefined) {
    const csrf = createAdminCsrf(options.services.audit);
    const requireAdmin = createRequireAdmin(options.adminAuth);
    app.get('/api/admin/app/info', requireAdmin, (_req, res) => {
      res.json({
        version: options.version,
        dataDir: options.appInfo?.dataDir ?? '',
        storageDir: options.appInfo?.storageDir ?? '',
        pluginsDir: options.appInfo?.pluginsDir ?? '',
        isPackaged: true,
        isPortable: false,
      });
    });
    app.use('/api/admin', createAdminAuthRouter(options.adminAuth, options.initToken, csrf));
    app.use('/api/admin', createAdminWriteAudit(options.services.audit));
    if (options.adminUsers !== undefined) {
      const requireAdmin = createRequireAdmin(options.adminAuth);
      app.use('/api/admin/users', requireAdmin, createAdminUsersRouter(options.adminUsers, csrf));
    }
    if (options.adminServer !== undefined) {
      const requireAdmin = createRequireAdmin(options.adminAuth);
      app.use('/api/admin/server', requireAdmin, createAdminServerRouter(options.adminServer, csrf));
    }
    {
      const requireAdmin = createRequireAdmin(options.adminAuth);
      app.use('/api/admin/settings', requireAdmin, createAdminSettingsRouter(options.services, csrf));
      app.use('/api/admin/system', requireAdmin, createAdminSystemRouter(options.services, options.version, csrf, options.updateManager));
      app.use('/api/admin/files', requireAdmin, createAdminFilesRouter(options.services));
      app.use('/api/admin/plugins', requireAdmin, createAdminPluginsRouter(options.services, csrf));
      app.use('/api/admin/announcements', requireAdmin, createAdminAnnouncementsRouter(options.services, csrf));
      if (options.adminFrp !== undefined) {
        app.use('/api/admin/frp', requireAdmin, createAdminFrpRouter(options.adminFrp, csrf));
      }
      {
        const adminDdns = new AdminDdnsService({
          ddns: options.services.ddns,
          config: options.services.ddnsConfig,
          settings: options.services.settings,
        });
        app.use('/api/admin/ddns', requireAdmin, createAdminDdnsRouter(adminDdns, csrf));
      }
      if (options.adminCa !== undefined) {
        app.use('/api/admin/ca', requireAdmin, createAdminCaRouter(options.adminCa, csrf));
      }
      if (options.appInfo !== undefined) {
        app.use('/api/admin/app', requireAdmin, createAdminAppRouter(options.services, options.appInfo.dataDir, options.adminDirectory!, csrf));
      }
    }
  }

  app.get('/api/admin/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'cloudbox-admin',
      version: options.version,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  if (options.adminDist !== undefined && existsSync(path.join(options.adminDist, 'index.html'))) {
    app.use(express.static(options.adminDist, { index: false }));
    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(options.adminDist!, 'index.html'));
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ code: 'NOT_FOUND', message: '管理接口不存在' });
  });

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return;
    const record = (error ?? {}) as { name?: unknown; code?: unknown; message?: unknown; httpStatus?: unknown };
    const status = typeof record.httpStatus === 'number'
      ? record.httpStatus
      : record.name === 'ZodError' ? 400 : 500;
    res.status(status).json({
      code: typeof record.code === 'string' ? record.code : status === 400 ? 'INVALID_INPUT' : 'ADMIN_INTERNAL_ERROR',
      message: typeof record.message === 'string' ? record.message : '管理端操作失败',
    });
  });

  return app;
}
