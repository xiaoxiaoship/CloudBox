import { Router, type RequestHandler } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { z } from 'zod';
import type { AdminDdnsService } from '../../core/services/admin/adminDdnsService.ts';
import type { DdnsConfigInput } from '../../shared/ipcTypes.ts';

const ddnsConfigSchema = z.object({
  provider: z.enum(['alidns', 'tencentcloud', 'cloudflare', 'huaweicloud']),
  secretId: z.string().max(2000).optional(),
  secretKey: z.string().max(2000).optional(),
  domain: z.string().max(253),
  ipv4: z.boolean(),
  ipv6: z.boolean(),
  ttl: z.string().max(10),
});

export function createAdminDdnsRouter(
  ddns: AdminDdnsService,
  csrf: RequestHandler,
): Router {
  const router = Router();

  router.get('/status', (_req, res) => {
    res.json(ddns.status());
  });

  router.post('/config', csrf, async (req, res) => {
    const input = ddnsConfigSchema.parse(req.body) as DdnsConfigInput;
    res.json(await ddns.saveConfig(input));
  });

  router.post('/start', csrf, async (_req, res) => {
    res.json(await ddns.start());
  });

  router.post('/stop', csrf, async (_req, res) => {
    res.json(await ddns.stop());
  });

  router.post('/restart', csrf, async (_req, res) => {
    res.json(await ddns.restart());
  });

  router.get('/sync', (_req, res) => {
    res.json(ddns.getSync());
  });

  router.post('/sync', csrf, (req, res) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    res.json(ddns.setSync(enabled));
  });

  // Admin-authenticated escape hatch to the ddns-go WebUI. The target is
  // resolved per request because the engine uses a fresh loopback port each run.
  router.use('/engine', (req, res, next) => {
    const status = ddns.status();
    if (!status.running || status.port === null) {
      res.status(503).json({ code: 'DDNS_NOT_RUNNING', message: 'DDNS 引擎未运行' });
      return;
    }
    // Express has stripped /api/admin/ddns; remove /engine so ddns-go receives
    // the same path it would see on its own WebUI.
    req.url = req.url.replace(/^\/engine/, '') || '/';
    const proxy = createProxyMiddleware({
      target: `http://127.0.0.1:${status.port}`,
      changeOrigin: false,
      ws: true,
      on: {
        error: (_error, _request, response) => {
          const res = response as import('node:http').ServerResponse;
          if (!res.headersSent) {
            res.statusCode = 502;
            res.end('DDNS 引擎代理失败');
          }
        },
      },
    });
    proxy(req, res, next);
  });

  return router;
}
