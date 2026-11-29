import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'node:test';
import { createTestServer, TestClient, type TestServer } from '../helpers/testServer.ts';
import { makeZip } from '../helpers/zip.ts';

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

    const denied = await t.client.request('/api/plugins/astrbot-bridge/settings', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'security.mode', value: 'simple' }),
    });
    assert.equal(denied.status, 400);
    assert.match(await denied.text(), /不允许修改/);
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
    const framePage = await t.client.request('/plugin-web/override-demo/web-override/index.html');
    assert.match(await framePage.text(), /OVERRIDE_BY_PLUGIN/);

    const asset = await t.client.request('/plugin-web/override-demo/asset.js');
    assert.equal(asset.status, 200, await asset.clone().text());
    assert.match(await asset.text(), /__override/);
  });
});
