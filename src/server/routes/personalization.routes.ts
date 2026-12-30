import { Router } from 'express';
import type { CoreServices } from '../../core/container.ts';
import { AdminPersonalizationService } from '../../core/services/admin/adminPersonalizationService.ts';
import type { AdminPersonalizationKind } from '../../shared/ipcTypes.ts';

const KINDS: AdminPersonalizationKind[] = ['background-dark', 'background-light', 'font'];

/** Public appearance metadata consumed by the user Web; contains no secrets. */
export function createPublicPersonalizationRouter(services: CoreServices): Router {
  const router = Router();
  const personalization = new AdminPersonalizationService(services);

  router.get('/', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    res.json(personalization.getPublic());
  });

  router.get('/asset/:kind', (req, res) => {
    const kind = req.params.kind as AdminPersonalizationKind;
    if (!KINDS.includes(kind)) {
      res.status(404).json({ code: 'NOT_FOUND', message: '个性化素材不存在' });
      return;
    }
    const asset = personalization.readAssetBinary(kind);
    if (asset === null) {
      res.status(404).json({ code: 'NOT_FOUND', message: '个性化素材不存在' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Content-Length', String(asset.bytes.length));
    res.end(asset.bytes);
  });

  return router;
}
