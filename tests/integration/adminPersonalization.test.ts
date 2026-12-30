import assert from 'node:assert/strict';
import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createAdminApp } from '../../src/admin-server/app.ts';
import { AdminSessionRepository } from '../../src/core/db/repositories/adminSessionRepo.ts';
import { AdminAuthService } from '../../src/core/services/admin/adminAuthService.ts';
import { AdminUserService } from '../../src/core/services/admin/adminUserService.ts';
import {
  AdminPersonalizationError,
  AdminPersonalizationService,
} from '../../src/core/services/admin/adminPersonalizationService.ts';
import { InitTokenService } from '../../src/server-entry/initToken.ts';
import { DEFAULT_LOW_LEVEL_SECURITY } from '../../src/shared/lowLevelSecurity.ts';
import { createTestServer, type TestServer } from '../helpers/testServer.ts';
import { clearResourceCache } from '../../src/core/services/cacheCleanupService.ts';

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const FONT = Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00]);

const DEFAULT_GRADIENTS = {
  auto: false,
  colorDark: '',
  colorLight: '',
};

describe('admin personalization', () => {
  it('updates accent and opacity, validates assets, and stores them under the data directory', async () => {
    const t = await createTestServer();
    try {
      const service = new AdminPersonalizationService(t.services);
      assert.deepEqual(service.get(), {
        enabled: true,
        accentColor: '',
        accentColorDark: '',
        accentColorLight: '',
        accentColorAuto: false,
        opacity: 1,
        opacitySecondary: 1,
        uiColorDark: '',
        uiColorLight: '',
        uiColorAuto: false,
        gradients: DEFAULT_GRADIENTS,
        maskEnabled: false,
        maskOpacity: 0.35,
        maskBlur: 8,
        backgroundDark: null,
        backgroundLight: null,
        font: null,
      });

      const saved = service.update({ accentColor: '#12ab34', opacity: 0.72 }, 1);
      assert.equal(saved.accentColor, '#12ab34');
      assert.equal(saved.opacity, 0.72);
      assert.equal(saved.opacitySecondary, 1);
      assert.equal(service.update({ enabled: false, accentColor: '#12ab34', opacity: 0.72 }, 1).enabled, false);
      assert.equal(service.getPublic().enabled, false);
      assert.equal(service.update({ enabled: true, accentColor: '#12ab34', opacity: 0.72 }, 1).enabled, true);
      const withSecondary = service.update({ accentColor: '#12ab34', opacity: 0.72, opacitySecondary: 0.63 }, 1);
      assert.equal(withSecondary.opacitySecondary, 0.63);
      const styled = service.update({
        accentColor: '#12ab34',
        accentColorAuto: true,
        opacity: 0.72,
        opacitySecondary: 0.63,
        uiColorDark: '#112233',
        uiColorLight: '#445566',
        uiColorAuto: true,
        maskEnabled: true,
        maskOpacity: 0.5,
        maskBlur: 12,
      }, 1);
      assert.equal(styled.uiColorDark, '#112233');
      assert.equal(styled.accentColorAuto, true);
      assert.equal(styled.uiColorLight, '#445566');
      assert.equal(styled.uiColorAuto, true);
      assert.equal(styled.maskEnabled, true);
      assert.equal(styled.maskOpacity, 0.5);
      assert.equal(styled.maskBlur, 12);
      assert.throws(
        () => service.update({ accentColor: '#12ab34', opacity: 0.72, uiColorDark: 'blue' }, 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 400,
      );
      // Older clients do not send the secondary value and must not reset it.
      const legacy = service.update({ accentColor: '#12ab34', opacity: 0.72 }, 1);
      assert.equal(legacy.opacitySecondary, 0.63);
      assert.equal(legacy.accentColorAuto, true);

      const withGradients = service.update({
        accentColor: '#12ab34',
        opacity: 0.72,
        gradients: {
          auto: true,
          colorDark: '#010203',
          colorLight: '#aabbcc',
        },
      }, 1);
      assert.equal(withGradients.gradients.auto, true);
      assert.equal(withGradients.gradients.colorDark, '#010203');
      assert.equal(withGradients.gradients.colorLight, '#aabbcc');

      // Older clients that omit gradients must not clear the saved gradient setup.
      const legacyGradients = service.update({ accentColor: '#12ab34', opacity: 0.72 }, 1);
      assert.equal(legacyGradients.gradients.auto, true);
      assert.equal(legacyGradients.gradients.colorDark, '#010203');

      assert.throws(
        () => service.update({ accentColor: '#12ab34', opacity: 0.72, gradients: { colorDark: 'red' } }, 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 400,
      );

      assert.throws(
        () => service.update({ accentColor: 'red', opacity: 0.8 }, 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 400,
      );
      assert.throws(
        () => service.update({ accentColor: '#12ab34', accentColorAuto: 'yes' as unknown as boolean, opacity: 0.8 }, 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 400,
      );
      assert.equal(service.update({ accentColor: '', opacity: 2 }, 1).opacity, 1);

      const withBackground = service.importAsset('background-dark', 'wallpaper.png', PNG, 1);
      assert.equal(withBackground.backgroundDark?.name, 'wallpaper.png');
      assert.equal(withBackground.backgroundDark?.mimeType, 'image/png');
      assert.equal(withBackground.backgroundDark?.size, PNG.length);
      assert.match(withBackground.backgroundDark?.dataUrl ?? '', /^data:image\/png;base64,/);
      assert.equal(existsSync(`${t.dataDir}/admin-personalization`), true);

      const withBoth = service.importAsset('background-light', 'daylight.png', PNG, 1);
      assert.equal(withBoth.backgroundDark?.name, 'wallpaper.png');
      assert.equal(withBoth.backgroundLight?.name, 'daylight.png');
      assert.equal(service.getPublic().backgroundDark?.url.includes('background-dark'), true);
      assert.equal(service.getPublic().backgroundLight?.url.includes('background-light'), true);

      const withFont = service.importAsset('font', '界面字体.ttf', FONT, 1);
      assert.equal(withFont.font?.name, '界面字体.ttf');
      assert.equal(withFont.font?.mimeType, 'font/ttf');
      assert.match(withFont.font?.dataUrl ?? '', /^data:font\/ttf;base64,/);

      assert.throws(
        () => service.importAsset('background-dark', 'not-image.png', Buffer.from('not an image'), 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 400,
      );
      assert.throws(
        () => service.importAsset('font', 'bad.svg', PNG, 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 400,
      );

      t.services.settings.set('security.lowLevel', JSON.stringify({
        ...DEFAULT_LOW_LEVEL_SECURITY,
        maxAdminBackgroundBytes: 64 * 1024,
      }), null);
      const tooBig = Buffer.concat([PNG, Buffer.alloc(64 * 1024)]);
      assert.throws(
        () => service.importAsset('background-dark', 'big.png', tooBig, 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 413,
      );

      const removed = service.removeAsset('font', 1);
      assert.equal(removed.font, null);
      assert.equal(service.get().backgroundDark?.name, 'wallpaper.png');
      assert.equal(service.get().backgroundLight?.name, 'daylight.png');
      const noLight = service.removeAsset('background-light', 1);
      assert.equal(noLight.backgroundLight, null);
      assert.equal(noLight.backgroundDark?.name, 'wallpaper.png');
    } finally {
      await t.close();
    }
  });

  it('stores per-theme accents, migrates the legacy accent, and resets to defaults', async () => {
    const t = await createTestServer();
    try {
      const service = new AdminPersonalizationService(t.services);
      t.services.settings.set('adminPersonalization.accentColor', '#123456', null);
      const migrated = service.get();
      assert.equal(migrated.accentColor, '#123456');
      assert.equal(migrated.accentColorDark, '#123456');
      assert.equal(migrated.accentColorLight, '#123456');

      const split = service.update({
        accentColorDark: '#112233',
        accentColorLight: '#445566',
        opacity: 0.8,
      }, 1);
      assert.equal(split.accentColorDark, '#112233');
      assert.equal(split.accentColorLight, '#445566');
      assert.equal(split.accentColor, '#112233');
      assert.equal(t.services.settings.get('adminPersonalization.accentColor'), '');
      assert.equal(service.getPublic().accentColorDark, '#112233');
      assert.equal(service.getPublic().accentColorLight, '#445566');

      // Legacy clients that still send a single accent colour keep updating both themes.
      const legacy = service.update({ accentColor: '#abcdef', opacity: 0.8 }, 1);
      assert.equal(legacy.accentColorDark, '#abcdef');
      assert.equal(legacy.accentColorLight, '#abcdef');
      assert.throws(
        () => service.update({ accentColorDark: 'blue', opacity: 0.8 }, 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 400,
      );
      assert.throws(
        () => service.update({ accentColorLight: 'blue', opacity: 0.8 }, 1),
        (error: unknown) => error instanceof AdminPersonalizationError && error.httpStatus === 400,
      );

      service.importAsset('background-dark', 'night.png', PNG, 1);
      service.importAsset('background-light', 'day.png', PNG, 1);
      service.importAsset('font', 'demo.ttf', FONT, 1);
      service.update({
        accentColorDark: '#112233',
        accentColorLight: '#445566',
        accentColorAuto: true,
        opacity: 0.7,
        opacitySecondary: 0.6,
        uiColorDark: '#010203',
        uiColorLight: '#f4f5f6',
        uiColorAuto: true,
        maskEnabled: true,
        maskOpacity: 0.5,
        maskBlur: 12,
        enabled: true,
      }, 1);
      const directory = path.join(t.dataDir, 'admin-personalization');
      assert.equal(readdirSync(directory).length, 3);

      const reset = service.reset(1);
      assert.deepEqual(reset, {
        enabled: true,
        accentColor: '',
        accentColorDark: '',
        accentColorLight: '',
        accentColorAuto: false,
        opacity: 1,
        opacitySecondary: 1,
        uiColorDark: '',
        uiColorLight: '',
        uiColorAuto: false,
        gradients: DEFAULT_GRADIENTS,
        maskEnabled: false,
        maskOpacity: 0.35,
        maskBlur: 8,
        backgroundDark: null,
        backgroundLight: null,
        font: null,
      });
      assert.deepEqual(readdirSync(directory), []);
    } finally {
      await t.close();
    }
  });

  it('serves admin personalization over HTTP including raw asset upload', async () => {
    const t: TestServer = await createTestServer();
    let server: import('node:http').Server | null = null;
    try {
      const adminUsers = new AdminUserService({
        db: t.services.db,
        users: t.services.users,
        quotas: t.services.quotas,
        sessions: t.services.sessions,
        auth: t.services.auth,
        audit: t.services.audit,
        settings: t.services.settings,
        loginIps: t.services.loginIps,
        storageRoot: t.storageRoot,
      });
      const auth = new AdminAuthService({
        users: t.services.users,
        sessions: new AdminSessionRepository(t.services.db),
        adminUsers,
        settings: t.services.settings,
        audit: t.services.audit,
      });
      const tokenService = new InitTokenService(t.dataDir);
      const token = tokenService.ensure(true, 1250).token!;
      const app = createAdminApp({
        services: t.services,
        version: '1.0.10-test',
        adminAuth: auth,
        adminUsers,
        initToken: tokenService,
      });
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('Test server has no port');
      const base = `http://127.0.0.1:${address.port}`;

      const setup = await fetch(`${base}/api/admin/setup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, username: 'webadmin', password: 'Passw0rd!' }),
      });
      assert.equal(setup.status, 201);
      const cookies = (setup.headers.getSetCookie?.() ?? [])
        .map((raw) => raw.split(';')[0] ?? '')
        .filter(Boolean);
      const cookie = cookies.join('; ');
      const csrf = cookies.find((value) => value.startsWith('admin_csrf='))?.split('=')[1] ?? '';

      const defaults = await fetch(`${base}/api/admin/settings/personalization`, { headers: { cookie } });
      assert.equal(defaults.status, 200);
      assert.deepEqual(await defaults.json(), {
        enabled: true,
        accentColor: '',
        accentColorDark: '',
        accentColorLight: '',
        accentColorAuto: false,
        opacity: 1,
        opacitySecondary: 1,
        uiColorDark: '',
        uiColorLight: '',
        uiColorAuto: false,
        gradients: DEFAULT_GRADIENTS,
        maskEnabled: false,
        maskOpacity: 0.35,
        maskBlur: 8,
        backgroundDark: null,
        backgroundLight: null,
        font: null,
      });

      const saved = await fetch(`${base}/api/admin/settings/personalization`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ accentColor: '#ff8800', accentColorAuto: true, opacity: 0.8, opacitySecondary: 0.6 }),
      });
      assert.equal(saved.status, 200);
      const savedView = await saved.json() as { accentColor: string; accentColorDark: string; accentColorLight: string; accentColorAuto: boolean; opacitySecondary: number };
      assert.equal(savedView.accentColor, '#ff8800');
      assert.equal(savedView.accentColorDark, '#ff8800');
      assert.equal(savedView.accentColorLight, '#ff8800');
      assert.equal(savedView.accentColorAuto, true);
      assert.equal(savedView.opacitySecondary, 0.6);

      // The login/setup screen must be able to read appearance before any admin cookie exists.
      const publicAppearance = await fetch(`${base}/api/admin/public/personalization`);
      assert.equal(publicAppearance.status, 200);
      assert.equal(publicAppearance.headers.get('cache-control'), 'no-store');
      const publicView = await publicAppearance.json() as { accentColor: string; accentColorAuto: boolean; opacitySecondary: number };
      assert.equal(publicView.accentColor, '#ff8800');
      assert.equal(publicView.accentColorAuto, true);
      assert.equal(publicView.opacitySecondary, 0.6);

      const upload = await fetch(`${base}/api/admin/settings/personalization/asset?kind=background-dark&name=bg.png`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/octet-stream', 'x-csrf-token': csrf },
        body: new Uint8Array(PNG),
      });
      assert.equal(upload.status, 200, await upload.clone().text());
      const uploaded = await upload.json() as { backgroundDark: { name: string; dataUrl: string } };
      assert.equal(uploaded.backgroundDark.name, 'bg.png');
      assert.match(uploaded.backgroundDark.dataUrl, /^data:image\/png;base64,/);

      const publicAppearanceWithAsset = await fetch(`${base}/api/admin/public/personalization`);
      assert.equal(publicAppearanceWithAsset.status, 200);
      const publicAssetView = await publicAppearanceWithAsset.json() as { backgroundDark: { url: string; dataUrl?: string } };
      assert.equal(publicAssetView.backgroundDark.dataUrl, undefined);
      assert.match(publicAssetView.backgroundDark.url, /^\/api\/admin\/public\/personalization\/asset\/background-dark\?v=\d+$/);
      const cachedAsset = await fetch(`${base}${publicAssetView.backgroundDark.url}`);
      assert.equal(cachedAsset.status, 200);
      assert.match(cachedAsset.headers.get('cache-control') ?? '', /immutable/);
      assert.deepEqual(Buffer.from(await cachedAsset.arrayBuffer()), PNG);

      const removed = await fetch(`${base}/api/admin/settings/personalization/asset/background-dark`, {
        method: 'DELETE',
        headers: { cookie, 'x-csrf-token': csrf },
      });
      assert.equal(removed.status, 200);
      assert.equal(((await removed.json()) as { backgroundDark: unknown }).backgroundDark, null);

      const reset = await fetch(`${base}/api/admin/settings/personalization/reset`, {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrf },
      });
      assert.equal(reset.status, 200);
      const resetView = await reset.json() as {
        enabled: boolean;
        accentColorDark: string;
        accentColorLight: string;
        accentColorAuto: boolean;
        opacity: number;
        backgroundDark: unknown;
      };
      assert.equal(resetView.enabled, true);
      assert.equal(resetView.accentColorDark, '');
      assert.equal(resetView.accentColorLight, '');
      assert.equal(resetView.accentColorAuto, false);
      assert.equal(resetView.opacity, 1);
      assert.equal(resetView.backgroundDark, null);
    } finally {
      await new Promise<void>((resolve) => { if (server === null) resolve(); else { server.close(() => resolve()); server.closeAllConnections?.(); } });
      await t.close();
    }
  });

  it('exposes lightweight public appearance with separate dark/light asset URLs', async () => {
    const t = await createTestServer();
    try {
      const service = new AdminPersonalizationService(t.services);
      service.update({ accentColor: '#123456', opacity: 0.65, opacitySecondary: 0.75 }, 1);
      service.importAsset('background-dark', 'night.png', PNG, 1);
      service.importAsset('background-light', 'day.png', PNG, 1);
      service.importAsset('font', 'demo.ttf', FONT, 1);

      const metadata = await t.client.request('/api/public/personalization');
      assert.equal(metadata.status, 200);
      assert.equal(metadata.headers.get('access-control-allow-origin'), '*');
      assert.equal(metadata.headers.get('cross-origin-resource-policy'), 'cross-origin');
      const publicView = await metadata.json() as {
        enabled: boolean;
        accentColor: string;
        accentColorDark: string;
        accentColorLight: string;
        opacity: number;
        opacitySecondary: number;
        backgroundDark: { name: string; url: string; dataUrl?: string };
        backgroundLight: { name: string; url: string };
        font: { name: string; url: string };
      };
      assert.equal(publicView.enabled, true);
      assert.equal(publicView.accentColor, '#123456');
      assert.equal(publicView.accentColorDark, '#123456');
      assert.equal(publicView.accentColorLight, '#123456');
      assert.equal(publicView.opacity, 0.65);
      assert.equal(publicView.opacitySecondary, 0.75);
      assert.equal(publicView.backgroundDark.name, 'night.png');
      assert.equal(publicView.backgroundLight.name, 'day.png');
      assert.equal(publicView.backgroundDark.dataUrl, undefined);
      assert.match(publicView.backgroundDark.url, /^\/api\/public\/personalization\/asset\/background-dark\?v=\d+$/);
      assert.match(publicView.font.url, /^\/api\/public\/personalization\/asset\/font\?v=\d+$/);

      const darkAsset = await fetch(`${t.client.baseUrl}${publicView.backgroundDark.url}`);
      assert.equal(darkAsset.status, 200);
      assert.equal(darkAsset.headers.get('content-type'), 'image/png');
      assert.equal(darkAsset.headers.get('access-control-allow-origin'), '*');
      assert.equal(darkAsset.headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.deepEqual(Buffer.from(await darkAsset.arrayBuffer()), PNG);
      const fontAsset = await fetch(`${t.client.baseUrl}${publicView.font.url}`);
      assert.equal(fontAsset.status, 200);
      assert.deepEqual(Buffer.from(await fontAsset.arrayBuffer()), FONT);
    } finally {
      await t.close();
    }
  });

  it('applies the bundled example personalization and keeps it while the master switch is off', async () => {
    const t = await createTestServer();
    try {
      const service = new AdminPersonalizationService(t.services);
      const preset = service.applyPreset(1);
      assert.equal(preset.enabled, true);
      assert.equal(preset.accentColor, '#16a394');
      assert.equal(preset.accentColorDark, '#16a394');
      assert.equal(preset.accentColorLight, '#16a394');
      assert.equal(preset.accentColorAuto, true);
      assert.equal(preset.opacity, 0.86);
      assert.equal(preset.opacitySecondary, 0.96);
      assert.equal(preset.uiColorDark, '#0a0a0a');
      assert.equal(preset.uiColorLight, '#f8fafc');
      assert.equal(preset.uiColorAuto, false);
      assert.deepEqual(preset.gradients, DEFAULT_GRADIENTS);
      assert.equal(preset.maskEnabled, true);
      assert.equal(preset.maskOpacity, 0.4);
      assert.equal(preset.maskBlur, 1);
      assert.equal(preset.backgroundDark?.name, '142839288_p4.jpg');
      assert.equal(preset.backgroundLight?.name, '142839288_p2.jpg');
      assert.match(preset.backgroundDark?.dataUrl ?? '', /^data:image\/jpeg;base64,/);
      assert.match(preset.backgroundLight?.dataUrl ?? '', /^data:image\/jpeg;base64,/);
      assert.equal(preset.font?.name, '荆南波波黑-Bold.ttf');
      assert.match(preset.font?.dataUrl ?? '', /^data:font\/ttf;base64,/);

      const off = service.update({
        enabled: false,
        accentColor: preset.accentColor,
        opacity: preset.opacity,
        opacitySecondary: preset.opacitySecondary,
      }, 1);
      assert.equal(off.enabled, false);
      assert.equal(off.accentColor, '#16a394');
      assert.deepEqual(service.getPublic(), {
        enabled: false,
        accentColor: '',
        accentColorDark: '',
        accentColorLight: '',
        accentColorAuto: false,
        opacity: 1,
        opacitySecondary: 1,
        uiColorDark: '',
        uiColorLight: '',
        uiColorAuto: false,
        gradients: DEFAULT_GRADIENTS,
        maskEnabled: false,
        maskOpacity: 0.35,
        maskBlur: 8,
        backgroundDark: null,
        backgroundLight: null,
        font: null,
      });
    } finally {
      await t.close();
    }
  });

  it('sweeps orphaned personalization assets through the shared cache cleanup', async () => {
    const t = await createTestServer();
    try {
      const service = new AdminPersonalizationService(t.services);
      service.importAsset('font', 'demo.ttf', FONT, 1);
      const directory = path.join(t.dataDir, 'admin-personalization');
      const activeFiles = readdirSync(directory);
      const oldOrphan = path.join(directory, 'orphan-old.png');
      const recentOrphan = path.join(directory, 'orphan-recent.png');
      writeFileSync(oldOrphan, PNG);
      writeFileSync(recentOrphan, PNG);
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
      utimesSync(oldOrphan, twoHoursAgo, twoHoursAgo);

      const result = await clearResourceCache(t.services);
      assert.ok(result.removedFiles >= 1);
      assert.equal(existsSync(oldOrphan), false);
      assert.equal(existsSync(recentOrphan), true);
      for (const file of activeFiles) assert.equal(existsSync(path.join(directory, file)), true);
    } finally {
      await t.close();
    }
  });
});
