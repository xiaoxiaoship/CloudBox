import type { RequestHandler } from 'express';
import type { CoreServices } from '../../core/container.ts';

function normalizeHostname(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, '');
}

/**
 * Rewrite <username>.<baseDomain> requests to the existing /host/<username>/ route.
 * Only active when hosting is in auto mode and network.baseDomain is configured.
 * A matching subdomain with no enabled hosted site returns 404 instead of falling
 * through to the main Web UI.
 */
export function createWildcardHostingMiddleware(services: CoreServices): RequestHandler {
  return (req, res, next) => {
    const baseDomain = services.hosting.configuredBaseDomain();
    if (!baseDomain || !services.hosting.wildcardEnabled()) {
      next();
      return;
    }

    const hostname = normalizeHostname(req.hostname);
    const suffix = `.${baseDomain}`;
    if (hostname === baseDomain || !hostname.endsWith(suffix)) {
      next();
      return;
    }

    const label = hostname.slice(0, -suffix.length);
    if (label === '' || label.includes('.')) {
      res.status(404).type('text/plain').send('站点不存在');
      return;
    }

    const site = services.hosting.findByUsername(label);
    if (site === null || !site.record.enabled) {
      res.status(404).type('text/plain').send('站点不存在');
      return;
    }

    const requestPath = req.url === '' ? '/' : req.url;
    req.url = `/host/${encodeURIComponent(label)}${requestPath.startsWith('/') ? requestPath : `/${requestPath}`}`;
    next();
  };
}
