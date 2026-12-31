#!/usr/bin/env node
/**
 * Optional browser smoke for the ssh-gateway plugin (Playwright Core + local Edge).
 * Run after `npm run build:web` and `npm run build:admin`.
 * It starts a temporary CloudBox test server, a local ssh2 stub, and the headless admin server.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createTestServer, TEST_PASSWORD } from '../tests/helpers/testServer.ts';
import { startSshStub } from '../tests/helpers/sshStub.ts';
import {
  createTargetViaAdmin,
  stageSshGatewayPlugin,
  startAdminServer,
} from '../tests/helpers/sshGatewayFixture.ts';

const EDGE = process.env.EDGE_PATH
  ?? ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe']
    .find((candidate) => existsSync(candidate));
if (EDGE === undefined) {
  console.log('SSH_GATEWAY_E2E_SKIPPED: Microsoft Edge was not found (set EDGE_PATH to run).');
  process.exit(0);
}
if (!existsSync(path.resolve('dist/web/index.html')) || !existsSync(path.resolve('dist/admin/index.html'))) {
  throw new Error('Run npm run build:web and npm run build:admin before scripts/e2e-ssh-gateway.ts');
}
mkdirSync('artifacts', { recursive: true });

const stub = await startSshStub();
const t = await createTestServer({
  webDist: path.resolve('dist/web'),
  pluginEnv: { CLOUDBOX_SSH_GATEWAY_TEST_ALLOW_LOOPBACK: `127.0.0.1:${stub.port}` },
});
let admin: Awaited<ReturnType<typeof startAdminServer>> | null = null;
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let staged: ReturnType<typeof stageSshGatewayPlugin> | null = null;
try {
  staged = stageSshGatewayPlugin();
  await t.services.plugins.importFolder(staged.destination);
  await t.services.plugins.setEnabled('ssh-gateway', true);
  admin = await startAdminServer(t, { adminDist: path.resolve('dist/admin') });
  const target = await createTargetViaAdmin(admin, stub, { name: 'Playwright VM', allowAnyExec: true });

  browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log('[web pageerror]', error.message));
  page.on('console', (message) => { if (message.type() === 'error') console.log('[web console]', message.text()); });
  page.on('requestfailed', (request) => console.log('[web requestfailed]', request.url(), request.failure()?.errorText));

  await page.goto(t.client.baseUrl, { waitUntil: 'networkidle' });
  await page.getByLabel('用户名', { exact: true }).fill(t.user.username);
  await page.getByLabel('密码', { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: 'SSH 网关', exact: true }).waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: 'SSH 网关', exact: true }).click();

  const frame = page.frameLocator('iframe[title="SSH 网关"]');
  await frame.locator('#target-select').waitFor({ timeout: 15_000 });
  await frame.locator(`#target-select option[value="${target.id}"]`).waitFor({ state: 'attached', timeout: 15_000 });
  await frame.getByRole('button', { name: '连接', exact: true }).click();
  await frame.locator('#status-text').filter({ hasText: '已连接' }).waitFor({ timeout: 20_000 });
  assert.equal(await frame.locator('#connect-button').isDisabled(), true);
  assert.equal(await frame.locator('#disconnect-button').isEnabled(), true);
  await frame.locator('#terminal').click();
  await page.keyboard.type('hello');
  await page.keyboard.press('Enter');
  await frame.locator('.xterm-rows').filter({ hasText: 'ECHO:hello' }).waitFor({ timeout: 10_000 });
  await page.screenshot({ path: 'artifacts/ssh-gateway-web-terminal.png' });
  await frame.getByRole('button', { name: '断开', exact: true }).click();
  await frame.locator('#status-text').filter({ hasText: '连接已断开' }).waitFor({ timeout: 10_000 });

  // Mobile: the iframe layout must not overflow horizontally and both buttons stay usable.
  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.goto(t.client.baseUrl, { waitUntil: 'networkidle' });
  await mobile.getByRole('button', { name: 'SSH 网关', exact: true }).waitFor({ timeout: 20_000 });
  await mobile.getByRole('button', { name: 'SSH 网关', exact: true }).click();
  const mobileFrame = mobile.frameLocator('iframe[title="SSH 网关"]');
  await mobileFrame.locator('#target-select').waitFor({ timeout: 15_000 });
  const metrics = await mobileFrame.locator('html').evaluate((element) => {
    const globals = globalThis as unknown as {
      innerWidth: number;
      document: { getElementById: (id: string) => { getBoundingClientRect: () => { width: number; height: number } } | null };
    };
    const document = globals.document;
    return {
      viewport: globals.innerWidth,
      scrollWidth: element.scrollWidth,
      selectVisible: (document.getElementById('target-select')?.getBoundingClientRect().width ?? 0) > 100,
      connectVisible: (document.getElementById('connect-button')?.getBoundingClientRect().height ?? 0) >= 38,
      disconnectVisible: (document.getElementById('disconnect-button')?.getBoundingClientRect().height ?? 0) >= 38,
    };
  });
  assert.ok(metrics.selectVisible && metrics.connectVisible && metrics.disconnectVisible, JSON.stringify(metrics));
  assert.ok(metrics.scrollWidth <= metrics.viewport + 1, JSON.stringify(metrics));
  await mobile.screenshot({ path: 'artifacts/ssh-gateway-web-terminal-mobile.png' });
  await mobile.close();
  await context.close();

  // Admin Web: log in with the configured admin, open Plugins, open the local admin iframe,
  // and verify the parent postMessage bridge loaded targets and audit from the plugin.
  const adminContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const authStatus = await adminContext.request.get(`${admin.baseUrl}/api/admin/auth/status`);
  const csrf = /admin_csrf=([^;,\s]+)/.exec(authStatus.headers()['set-cookie'] ?? '')?.[1] ?? '';
  assert.ok(csrf !== '', 'admin csrf cookie missing');
  const login = await adminContext.request.post(`${admin.baseUrl}/api/admin/auth/login`, {
    headers: { 'x-csrf-token': decodeURIComponent(csrf) },
    data: { username: 'webadmin', password: 'Passw0rd!' },
  });
  assert.equal(login.status(), 200, await login.text());
  const adminPage = await adminContext.newPage();
  adminPage.on('pageerror', (error) => console.log('[admin pageerror]', error.message));
  adminPage.on('console', (message) => { if (message.type() === 'error') console.log('[admin console]', message.text()); });
  adminPage.on('requestfailed', (request) => console.log('[admin requestfailed]', request.url(), request.failure()?.errorText));
  await adminPage.goto(admin.baseUrl, { waitUntil: 'networkidle' });
  await adminPage.getByRole('button', { name: '插件', exact: true }).click();
  await adminPage.getByText('ssh-gateway', { exact: true }).waitFor({ timeout: 15_000 });
  await adminPage.getByRole('button', { name: '配置界面' }).first().click();
  const adminFrame = adminPage.frameLocator('iframe[title="ssh-gateway 插件配置"]');
  await adminFrame.locator('h2').filter({ hasText: 'SSH 目标' }).waitFor({ timeout: 20_000 });
  await adminFrame.getByText('Playwright VM').first().waitFor({ timeout: 15_000 });
  await adminFrame.getByRole('button', { name: '审计记录', exact: true }).click();
  await adminFrame.locator('.audit-row').first().waitFor({ timeout: 15_000 });
  await adminPage.screenshot({ path: 'artifacts/ssh-gateway-admin.png' });
  await adminContext.close();

  console.log('SSH_GATEWAY_WEB_E2E_OK');
} finally {
  if (browser !== null) await browser.close();
  if (admin !== null) await admin.close();
  await t.close();
  await stub.close();
  if (staged !== null) rmSync(staged.root, { recursive: true, force: true });
}
