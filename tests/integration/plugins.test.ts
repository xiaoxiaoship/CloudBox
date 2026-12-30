import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'node:test';
import { createTestServer, TestClient, type TestServer } from '../helpers/testServer.ts';
import { makeZip } from '../helpers/zip.ts';
import { AdminPersonalizationService } from '../../src/core/services/admin/adminPersonalizationService.ts';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const stagedRoots: string[] = [];

function stagePlugin(name: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-plugin-stage-'));
  const destination = path.join(root, name);
  cpSync(path.join(PROJECT_ROOT, 'resources', 'plugins', name), destination, { recursive: true });
  assert.ok(existsSync(path.join(destination, 'manifest.json')), `staged plugin manifest missing: ${destination}`);
  stagedRoots.push(root);
  return destination;
}

describe('plugin runtime and web extensions', () => {
  let t: TestServer | null = null;

  afterEach(async () => {
    await t?.close();
    t = null;
    while (stagedRoots.length > 0) { const root = stagedRoots.pop(); if (root) rmSync(root, { recursive: true, force: true }); }
  });

  it('导入示例插件、启用并调用 API；禁用后 404 且子进程停止', async () => {
    t = await createTestServer();
    const stagedAiSummary = stagePlugin('ai-summary');
    await t.services.plugins.importFolder(stagedAiSummary);
    const imported = t.services.plugins.list().find((plugin) => plugin.name === 'ai-summary');
    assert.ok(imported);
    assert.equal(imported.enabled, false);
    assert.equal(imported.hasAdminUi, true);

    const zipDirectory = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-plugin-zip-'));
    const zipPath = path.join(zipDirectory, 'zip-demo.zip');
    writeFileSync(
      zipPath,
      await makeZip({
        'manifest.json': JSON.stringify({ name: 'zip-demo', version: '1.0.0' }),
        'index.js': 'module.exports = async function activate() {};',
      }),
    );
    const zipped = await t.services.plugins.importZip(zipPath);
    assert.ok(zipped.some((plugin) => plugin.name === 'zip-demo'));

    const badZipPath = path.join(zipDirectory, 'not-a-plugin.zip');
    writeFileSync(badZipPath, await makeZip({ 'readme.txt': 'not a plugin' }));
    await assert.rejects(() => t!.services.plugins.importZip(badZipPath), /manifest\.json/);

    const oversizedPath = path.join(zipDirectory, 'oversized-plugin.zip');
    writeFileSync(oversizedPath, await makeZip({
      'manifest.json': JSON.stringify({ name: 'oversized-demo', version: '1.0.0' }),
      'large.bin': 'A'.repeat(17 * 1024 * 1024),
    }));
    await assert.rejects(() => t!.services.plugins.importZip(oversizedPath), /单文件解压后/);

    await t.services.plugins.setEnabled('ai-summary', true);
    const running = t.services.plugins.list().find((plugin) => plugin.name === 'ai-summary');
    assert.equal(running?.running, true);

    const response = await t.client.request('/api/plugins/ai-summary/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'CloudBox plugin runtime test' }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const body = (await response.json()) as { demo: boolean; summary: string };
    assert.equal(body.demo, true);
    assert.match(body.summary, /CloudBox/);

    await t.services.plugins.setEnabled('ai-summary', false);
    const stopped = t.services.plugins.list().find((plugin) => plugin.name === 'ai-summary');
    assert.equal(stopped?.running, false);
    const denied = await t.client.request('/api/plugins/ai-summary/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'after disable' }),
    });
    assert.equal(denied.status, 404);
  });

  it('astrbot-bridge 强制 Token、只读封禁和白名单设置', async () => {
    t = await createTestServer();
    const staged = stagePlugin('astrbot-bridge');
    await t.services.plugins.importFolder(staged);
    const storage = path.join(t.storageRoot, '.plugins', '.storage', 'astrbot-bridge');
    mkdirSync(storage, { recursive: true });
    writeFileSync(path.join(storage, 'config.json'), JSON.stringify({
      authToken: 'test-token-at-least-16-chars',
      webhookUrl: '',
    }));
    await t.services.plugins.setEnabled('astrbot-bridge', true);

    const unauthorized = await t.client.request('/api/plugins/astrbot-bridge/status');
    assert.equal(unauthorized.status, 401);

    const headers = { 'x-auth-token': 'test-token-at-least-16-chars' };
    const external = new TestClient(t.client.baseUrl);
    const externalStatus = await external.request('/api/plugins/astrbot-bridge/status', { headers });
    assert.equal(externalStatus.status, 200);
    const externalNoToken = await external.request('/api/plugins/astrbot-bridge/status');
    assert.equal(externalNoToken.status, 401);
    const status = await t.client.request('/api/plugins/astrbot-bridge/status', { headers });
    assert.equal(status.status, 200);
    const statusBody = (await status.json()) as { ok: boolean; stats: { onlineUsers: number } };
    assert.equal(statusBody.ok, true);
    assert.equal(typeof statusBody.stats.onlineUsers, 'number');

    const bans = await t.client.request('/api/plugins/astrbot-bridge/bans', { headers });
    assert.equal(bans.status, 200);
    const bansBody = (await bans.json()) as { ok: boolean; bans: unknown[] };
    assert.equal(bansBody.ok, true);
    assert.ok(Array.isArray(bansBody.bans));

    let frpRunning = false;
    t.services.plugins.setFrpController({
      status: () => ({ running: frpRunning }),
      start: async () => { frpRunning = true; return { running: true }; },
      stop: async () => { frpRunning = false; return { running: false }; },
      restart: async () => { frpRunning = true; return { running: true }; },
    });
    const frpStatus = await t.client.request('/api/plugins/astrbot-bridge/frp', { headers });
    assert.equal(frpStatus.status, 200);
    const frpStatusBody = (await frpStatus.json()) as { ok: boolean; frp: { running: boolean } };
    assert.equal(frpStatusBody.frp.running, false);
    const frpStart = await t.client.request('/api/plugins/astrbot-bridge/frp', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(frpStart.status, 200);
    assert.equal(frpRunning, true);
    const frpStop = await t.client.request('/api/plugins/astrbot-bridge/frp', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'stop' }),
    });
    assert.equal(frpStop.status, 200);
    assert.equal(frpRunning, false);

    const before = t.services.settings.get('allow_public_registration');
    const set = await t.client.request('/api/plugins/astrbot-bridge/settings', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'allow_public_registration', value: !before }),
    });
    assert.equal(set.status, 200, await set.clone().text());
    assert.equal(t.services.settings.get('allow_public_registration'), !before);

    for (const key of ['allow_user_webdav', 'allow_user_certificate'] as const) {
      const previous: boolean = t.services.settings.get(key);
      const toggled = await t.client.request('/api/plugins/astrbot-bridge/settings', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ key, value: !previous }),
      });
      assert.equal(toggled.status, 200, await toggled.clone().text());
      assert.equal(t.services.settings.get(key), !previous);
    }

    const denied = await t.client.request('/api/plugins/astrbot-bridge/settings', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'security.mode', value: 'simple' }),
    });
    assert.equal(denied.status, 400);
    assert.match(await denied.text(), /不允许修改/);
  });

  it('插件可读取主题字体并接收外观变更事件', async () => {
    t = await createTestServer();
    const root = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-appearance-plugin-'));
    const staged = path.join(root, 'appearance-probe');
    mkdirSync(staged, { recursive: true });
    stagedRoots.push(root);
    writeFileSync(
      path.join(staged, 'manifest.json'),
      JSON.stringify({ name: 'appearance-probe', version: '1.0.0' }),
    );
    writeFileSync(path.join(staged, 'index.js'), `module.exports = async function activate(ctx) {
      let count = 0;
      let last = null;
      ctx.on('appearance.changed', (payload) => { count += 1; last = payload; });
      const router = ctx.createRouter();
      router.get('/appearance', async () => ({ body: await ctx.appearance.get() }));
      router.get('/events', async () => ({ body: { count, last } }));
      ctx.registerRouter('', router);
    };`);
    await t.services.plugins.importFolder(staged);
    await t.services.plugins.setEnabled('appearance-probe', true);

    const service = new AdminPersonalizationService(t.services);
    service.update({ accentColor: '#123456', opacity: 0.76, opacitySecondary: 0.66 }, null);
    service.importAsset('font', 'demo.ttf', Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00]), null);

    const appearanceResponse = await t.client.request('/api/plugins/appearance-probe/appearance');
    assert.equal(appearanceResponse.status, 200, await appearanceResponse.clone().text());
    const appearance = await appearanceResponse.json() as {
      enabled: boolean;
      accentColor: string;
      opacity: number;
      opacitySecondary: number;
      font: { name: string; url: string } | null;
    };
    assert.equal(appearance.enabled, true);
    assert.equal(appearance.accentColor, '#123456');
    assert.equal(appearance.opacity, 0.76);
    assert.equal(appearance.opacitySecondary, 0.66);
    assert.equal(appearance.font?.name, 'demo.ttf');
    assert.match(appearance.font?.url ?? '', /^\/api\/public\/personalization\/asset\/font\?v=\d+$/);

    interface EventBody {
      count: number;
      last: { accentColor?: string; opacitySecondary?: number; font?: { name?: string } | null } | null;
    }
    let eventBody: EventBody = { count: 0, last: null };
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const eventResponse = await t.client.request('/api/plugins/appearance-probe/events');
      if (eventResponse.status !== 200) continue;
      eventBody = await eventResponse.json() as EventBody;
      if (eventBody.count >= 2) break;
    }
    assert.equal(eventBody.count, 2);
    assert.equal(eventBody.last?.accentColor, '#123456');
    assert.equal(eventBody.last?.opacitySecondary, 0.66);
    assert.equal(eventBody.last?.font?.name, 'demo.ttf');
  });

  it('获得 appearance.write 后可通过插件接口修改全部外观、导入素材并重置', async () => {
    t = await createTestServer();
    const root = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-appearance-writer-'));
    const staged = path.join(root, 'appearance-writer');
    mkdirSync(staged, { recursive: true });
    stagedRoots.push(root);
    writeFileSync(
      path.join(staged, 'manifest.json'),
      JSON.stringify({
        name: 'appearance-writer',
        version: '1.0.0',
        scopes: ['appearance.write'],
      }),
    );
    writeFileSync(path.join(staged, 'index.js'), `module.exports = async function activate(ctx) {
      let count = 0;
      let last = null;
      ctx.on('appearance.changed', (payload) => { count += 1; last = payload; });
      const router = ctx.createRouter();
      const fail = (error) => ({
        status: 400,
        body: { message: error && error.message ? error.message : String(error) },
      });
      router.get('/appearance', async () => ({ body: await ctx.appearance.get() }));
      router.get('/events', async () => ({ body: { count, last } }));
      router.post('/update', async (req) => {
        try { return { body: await ctx.appearance.update(req.body) }; } catch (error) { return fail(error); }
      });
      router.post('/preset', async () => {
        try { return { body: await ctx.appearance.applyPreset() }; } catch (error) { return fail(error); }
      });
      router.post('/reset', async () => {
        try { return { body: await ctx.appearance.reset() }; } catch (error) { return fail(error); }
      });
      router.post('/import', async (req) => {
        try {
          const bytes = Buffer.from(String(req.body && req.body.base64 || ''), 'base64');
          return { body: await ctx.appearance.importAsset(req.body.kind, req.body.name, bytes) };
        } catch (error) { return fail(error); }
      });
      router.post('/remove', async (req) => {
        try { return { body: await ctx.appearance.removeAsset(req.body.kind) }; } catch (error) { return fail(error); }
      });
      ctx.registerRouter('', router);
    };`);
    await t.services.plugins.importFolder(staged);
    await t.services.plugins.setEnabled('appearance-writer', true);
    const importedStatus = t.services.plugins.list().find((plugin) => plugin.name === 'appearance-writer');
    assert.deepEqual(importedStatus?.scopes, ['appearance.write']);
    assert.deepEqual(importedStatus?.grantedScopes, []);

    const post = (action: string, body: unknown = {}) => t!.client.request(`/api/plugins/appearance-writer/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    const denied = await post('update', { opacity: 0.8 });
    assert.equal(denied.status, 400);
    assert.match(((await denied.json()) as { message?: string }).message ?? '', /appearance\.write/);

    t.services.plugins.setGrantedScopes('appearance-writer', ['appearance.write']);
    const updated = await post('update', {
      enabled: true,
      accentColorDark: '#123456',
      accentColorLight: '#abcdef',
      accentColorAuto: false,
      opacity: 0.78,
      opacitySecondary: 0.88,
      uiColorDark: '#0a0a0a',
      uiColorLight: '#f8fafc',
      uiColorAuto: false,
      gradients: { auto: true, colorDark: '#112233', colorLight: '#445566' },
      maskEnabled: true,
      maskOpacity: 0.4,
      maskBlur: 1,
    });
    assert.equal(updated.status, 200, await updated.clone().text());
    interface AppearanceView {
      enabled: boolean;
      accentColorDark: string;
      accentColorLight: string;
      accentColorAuto: boolean;
      opacity: number;
      opacitySecondary: number;
      uiColorDark: string;
      uiColorLight: string;
      uiColorAuto: boolean;
      gradients: { auto: boolean; colorDark: string; colorLight: string };
      maskEnabled: boolean;
      maskOpacity: number;
      maskBlur: number;
      backgroundDark: { name: string } | null;
      backgroundLight: { name: string } | null;
      font: { name: string } | null;
    }
    const written = await updated.json() as AppearanceView;
    assert.equal(written.enabled, true);
    assert.equal(written.accentColorDark, '#123456');
    assert.equal(written.accentColorLight, '#abcdef');
    assert.equal(written.uiColorDark, '#0a0a0a');
    assert.equal(written.uiColorLight, '#f8fafc');
    assert.equal(written.opacity, 0.78);
    assert.equal(written.opacitySecondary, 0.88);
    assert.deepEqual(written.gradients, { auto: true, colorDark: '#112233', colorLight: '#445566' });
    assert.equal(written.maskEnabled, true);
    assert.equal(written.maskOpacity, 0.4);
    assert.equal(written.maskBlur, 1);

    const partial = await post('update', { maskOpacity: 0.66 });
    assert.equal(partial.status, 200, await partial.clone().text());
    const partialView = await partial.json() as AppearanceView;
    assert.equal(partialView.maskOpacity, 0.66);
    assert.equal(partialView.accentColorDark, '#123456');
    assert.equal(partialView.opacity, 0.78);
    const readBack = await t.client.request('/api/plugins/appearance-writer/appearance');
    assert.equal(readBack.status, 200);
    const readBackView = await readBack.json() as AppearanceView;
    assert.equal(readBackView.maskOpacity, 0.66);
    assert.deepEqual(readBackView.gradients, { auto: true, colorDark: '#112233', colorLight: '#445566' });

    const invalid = await post('update', { backgroundDark: null });
    assert.equal(invalid.status, 400);
    assert.match(((await invalid.json()) as { message?: string }).message ?? '', /不允许/);

    const PNG = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const FONT = Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00]);
    const importedDark = await post('import', {
      kind: 'background-dark',
      name: 'suite-dark.png',
      base64: PNG.toString('base64'),
    });
    assert.equal(importedDark.status, 200, await importedDark.clone().text());
    assert.equal((await importedDark.json() as AppearanceView).backgroundDark?.name, 'suite-dark.png');
    const importedLight = await post('import', {
      kind: 'background-light',
      name: 'suite-light.png',
      base64: PNG.toString('base64'),
    });
    assert.equal(importedLight.status, 200, await importedLight.clone().text());
    const importedFont = await post('import', {
      kind: 'font',
      name: 'suite.ttf',
      base64: FONT.toString('base64'),
    });
    assert.equal(importedFont.status, 200, await importedFont.clone().text());
    const importedView = await importedFont.json() as AppearanceView;
    assert.equal(importedView.font?.name, 'suite.ttf');

    const service = new AdminPersonalizationService(t.services);
    assert.deepEqual(service.readAssetBinary('background-dark')?.bytes, PNG);
    const removed = await post('remove', { kind: 'background-light' });
    assert.equal(removed.status, 200, await removed.clone().text());
    assert.equal((await removed.json() as AppearanceView).backgroundLight, null);

    const reset = await post('reset');
    assert.equal(reset.status, 200, await reset.clone().text());
    const resetView = await reset.json() as AppearanceView;
    assert.equal(resetView.enabled, true);
    assert.equal(resetView.opacity, 1);
    assert.equal(resetView.maskEnabled, false);
    assert.equal(resetView.backgroundDark, null);
    assert.equal(resetView.font, null);

    const preset = await post('preset');
    assert.equal(preset.status, 200, await preset.clone().text());
    const presetView = await preset.json() as AppearanceView;
    assert.equal(presetView.enabled, true);
    assert.equal(presetView.accentColorDark, '#16a394');
    assert.equal(presetView.accentColorAuto, true);
    assert.equal(presetView.opacitySecondary, 0.96);
    assert.equal(presetView.maskEnabled, true);
    assert.equal(presetView.backgroundDark?.name, '142839288_p4.jpg');
    assert.equal(presetView.backgroundLight?.name, '142839288_p2.jpg');
    assert.equal(presetView.font?.name, '荆南波波黑-Bold.ttf');

    interface EventBody {
      count: number;
      last: { backgroundDark?: { name?: string } | null } | null;
    }
    let eventBody: EventBody = { count: 0, last: null };
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const eventResponse = await t.client.request('/api/plugins/appearance-writer/events');
      if (eventResponse.status !== 200) continue;
      eventBody = await eventResponse.json() as EventBody;
      if (eventBody.count >= 4) break;
    }
    assert.ok(eventBody.count >= 4, `expected appearance.changed events, got ${eventBody.count}`);
    const audit = t.services.audit.list({ limit: 100 });
    const updateAudit = audit.find((entry) => entry.action === 'plugin.personalization.update');
    assert.ok(updateAudit, 'plugin appearance write should be audited');
    assert.equal(updateAudit.actorType, 'system');
    assert.equal(updateAudit.actorId, null);
    assert.match(updateAudit.detail ?? '', /appearance-writer/);
  });

  it('CSS 主题注入和 Web 接管', async () => {
    const webDist = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-web-dist-'));
    stagedRoots.push(webDist);
    const webIndex = path.join(webDist, 'index.html');
    writeFileSync(webIndex, '<!doctype html><html><head></head><body>CloudBox test</body></html>');
    assert.ok(existsSync(webIndex), `web index missing before start: ${webIndex}`);
    t = await createTestServer({ webDist });
    const stagedTheme = stagePlugin('dark-neon-theme');
    const themeFile = path.join(stagedTheme, 'web-theme.css');
    assert.ok(existsSync(themeFile), `theme file missing before import: ${themeFile}`);
    await t.services.plugins.importFolder(stagedTheme);
    await t.services.plugins.setEnabled('dark-neon-theme', true);
    const css = await t.client.request('/api/public/plugin-theme.css');
    if (css.status !== 200) {
      console.error('plugin-theme 404 diagnostics', { projectRoot: PROJECT_ROOT, stagedTheme, themeFile, storageRoot: t.storageRoot, pluginRoot: path.join(t.storageRoot, '.plugins'), plugins: t.services.plugins.list().map((plugin) => ({ name: plugin.name, enabled: plugin.enabled, hasTheme: plugin.hasTheme })) });
    }
    assert.equal(css.status, 200);
    assert.match(await css.text(), /plugin-neon/);

    const html = await t.client.request('/', { headers: { accept: 'text/html' } });
    if (html.status !== 200) console.error('web-root diagnostics', { webDist, webIndex, stagedTheme, storageRoot: t.storageRoot });
    assert.equal(html.status, 200);
    assert.match(await html.text(), /plugin-theme\.css/);

    const overrideDirectory = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-plugin-override-'));
    mkdirSync(path.join(overrideDirectory, 'web-override'), { recursive: true });
    writeFileSync(
      path.join(overrideDirectory, 'manifest.json'),
      JSON.stringify({ name: 'override-demo', version: '1.0.0' }),
    );
    writeFileSync(
      path.join(overrideDirectory, 'index.js'),
      'module.exports = async function activate() {};\n',
    );
    writeFileSync(
      path.join(overrideDirectory, 'web-override', 'index.html'),
      '<!doctype html><html><body>OVERRIDE_BY_PLUGIN</body></html>',
    );
    writeFileSync(
      path.join(overrideDirectory, 'web-override', 'asset.js'),
      'window.__override = true;',
    );

    await t.services.plugins.importFolder(overrideDirectory);
    await t.services.plugins.setEnabled('override-demo', true);
    t.services.plugins.setAllowWebOverride('override-demo', true);
    const page = await t.client.request('/');
    assert.equal(page.status, 200);
    const pageHtml = await page.text();
    assert.match(pageHtml, /<iframe[^>]+sandbox="allow-scripts allow-forms"/);
    assert.match(pageHtml, /plugin-web\/override-demo\/web-override\/index\.html/);
    assert.match(pageHtml, /"opacitySecondary":1/);
    assert.match(pageHtml, /cloudbox:appearance/);
    const framePage = await t.client.request('/plugin-web/override-demo/web-override/index.html');
    assert.match(await framePage.text(), /OVERRIDE_BY_PLUGIN/);

    const asset = await t.client.request('/plugin-web/override-demo/asset.js');
    assert.equal(asset.status, 200, await asset.clone().text());
    assert.match(await asset.text(), /__override/);
  });
});
