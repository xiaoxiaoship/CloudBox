import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { createTestServer, TestClient, waitFor, type TestServer } from '../helpers/testServer.ts';
import { startSshStub, type SshStub } from '../helpers/sshStub.ts';
import {
  adminCall,
  bearerRequest,
  createApiTokenViaAdmin,
  createTargetViaAdmin,
  openWs,
  sessionTicket,
  stageSshGatewayPlugin,
  startAdminServer,
  WsRejectedError,
  type AdminFixture,
} from '../helpers/sshGatewayFixture.ts';

function wsUrl(t: TestServer, ticket: string): string {
  return `ws://127.0.0.1:${t.port}/api/plugins/ssh-gateway/ws?ticket=${encodeURIComponent(ticket)}`;
}

describe('ssh-gateway WebSocket terminal', () => {
  let t: TestServer | null = null;
  let stub: SshStub | null = null;
  let admin: AdminFixture | null = null;
  const stagedRoots: string[] = [];

  afterEach(async () => {
    if (admin !== null) await admin.close();
    admin = null;
    if (t !== null) await t.close();
    t = null;
    if (stub !== null) await stub.close();
    stub = null;
    while (stagedRoots.length > 0) {
      const root = stagedRoots.pop();
      if (root) rmSync(root, { recursive: true, force: true });
    }
  });

  async function setupFixture(): Promise<void> {
    stub = await startSshStub();
    t = await createTestServer({
      pluginEnv: { CLOUDBOX_SSH_GATEWAY_TEST_ALLOW_LOOPBACK: `127.0.0.1:${stub.port}` },
    });
    const staged = stageSshGatewayPlugin();
    stagedRoots.push(staged.root);
    await t.services.plugins.importFolder(staged.destination);
    await t.services.plugins.setEnabled('ssh-gateway', true);
    admin = await startAdminServer(t);
  }

  it('Session / slot-token / API-Token 三种一次性 ticket，Origin 绑定、终端输入输出、resize 与审计', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const target = await createTargetViaAdmin(admin, stub, { name: 'Shell VM' });
    const userBase = t.client.baseUrl;

    // The user Web entry is local-only and never uses a CDN.
    const ui = await t.client.request('/plugin-web/ssh-gateway/ui/index.html');
    assert.equal(ui.status, 200, await ui.clone().text());
    const uiText = await ui.text();
    assert.match(uiText, /xterm\.css/);
    assert.match(uiText, /app\.js/);
    const webApp = await t.client.request('/plugin-web/ssh-gateway/ui/app.js');
    assert.equal(webApp.status, 200);
    assert.ok((await webApp.text()).length > 100_000);
    const xtermCss = await t.client.request('/plugin-web/ssh-gateway/ui/xterm.css');
    assert.equal(xtermCss.status, 200);
    assert.match(await xtermCss.text(), /\.xterm/);
    assert.ok(!/cdn\.|unpkg|jsdelivr|cdnjs/i.test(uiText));

    // Session-cookie ticket: expected Origin is the CloudBox Web origin.
    const issued = await sessionTicket(t, target.id);
    const sessionToken = /(?:^|;\s*)cloudbox_session=([^;]+)/.exec(t.client.cookieHeader())?.[1] ?? '';
    assert.ok(sessionToken.length > 0);
    const url = wsUrl(t, issued.ticket);
    assert.ok(!url.includes(sessionToken), 'CloudBox session token must never appear in the WebSocket URL');
    assert.match(url, /\?ticket=/);
    assert.equal(issued.wsPath, '/api/plugins/ssh-gateway/ws');

    // A wrong Origin does not consume the ticket; the proper same-origin connection still works.
    await assert.rejects(
      () => openWs(url, { origin: 'https://evil.example' }),
      (error: unknown) => error instanceof WsRejectedError && error.status === 403 && error.body.includes('WS_ORIGIN_REJECTED'),
    );
    await assert.rejects(
      () => openWs(url),
      (error: unknown) => error instanceof WsRejectedError && error.status === 403 && error.body.includes('WS_ORIGIN_REJECTED'),
    );
    const shell = await openWs(url, { origin: userBase });
    const ready = await shell.waitFor('ready');
    assert.equal(ready.target.id, target.id);
    shell.send({ type: 'input', data: 'hello\r' });
    const echoed = await shell.waitFor((message) => message.type === 'output' && String(message.data).includes('ECHO:hello'));
    assert.match(echoed.data, /ECHO:hello/);
    shell.send({ type: 'resize', cols: 132, rows: 43 });
    await waitFor(() => stub!.resizes.some((entry) => entry.cols === 132 && entry.rows === 43), 2_000);
    shell.send({ type: 'input', data: 'exit\r' });
    const exit = await shell.waitFor('exit');
    assert.equal(exit.exitCode, 0);
    await shell.waitClose();
    await waitFor(() => t!.services.audit.list({ limit: 500 }).some((entry) => entry.action === 'plugin.ssh-gateway.connection.end' && entry.detail?.includes(ready.sessionId)), 2_000);
    const audit = t.services.audit.list({ limit: 500 });
    const started = audit.find((entry) => entry.action === 'plugin.ssh-gateway.connection.start' && (entry.detail ?? '').includes(ready.sessionId));
    assert.ok(started);
    assert.equal(started.actorType, 'user');
    assert.equal(started.actorId, t.user.id);
    assert.match(started.detail ?? '', new RegExp(target.id));
    const ended = audit.find((entry) => entry.action === 'plugin.ssh-gateway.connection.end' && (entry.detail ?? '').includes(ready.sessionId));
    assert.ok(ended);
    assert.match(ended.detail ?? '', /"exitCode":0/);
    assert.match(ended.detail ?? '', /"reason":"remote_exit"/);

    // Tickets are single-use.
    await assert.rejects(
      () => openWs(url, { origin: userBase }),
      (error: unknown) => error instanceof WsRejectedError && error.status === 401 && error.body.includes('WS_TICKET_INVALID'),
    );

    // Slot iframe uses X-Auth-Token and a "null" Origin (sandboxed iframe).
    const slot = t.services.plugins.getUiSlots(t.user.id).find((entry) => entry.plugin === 'ssh-gateway');
    assert.ok(slot);
    const slotConnect = await fetch(`${t.client.baseUrl}/api/plugins/ssh-gateway/connect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-token': slot.token },
      body: JSON.stringify({ configId: target.id }),
    });
    const slotBody = await slotConnect.json() as { ticket: string };
    assert.equal(slotConnect.status, 200, JSON.stringify(slotBody));
    const slotUrl = wsUrl(t, slotBody.ticket);
    assert.ok(!slotUrl.includes(slot.token), 'slot token must never appear in the WebSocket URL');
    await assert.rejects(
      () => openWs(slotUrl, { origin: userBase }),
      (error: unknown) => error instanceof WsRejectedError && error.status === 403 && error.body.includes('WS_ORIGIN_REJECTED'),
    );
    const slotShell = await openWs(slotUrl, { origin: 'null' });
    const slotReady = await slotShell.waitFor('ready');
    assert.equal(slotReady.target.id, target.id);
    slotShell.send({ type: 'input', data: 'exit\r' });
    await slotShell.waitFor('exit');
    await slotShell.waitClose();

    // API token interactive ticket: non-browser clients omit Origin; a browser Origin must match the issued origin.
    const { token, secret } = await createApiTokenViaAdmin(admin, {
      name: 'Terminal token',
      configIds: [target.id],
      permissions: { connect: true, exec: false },
      maxConcurrent: 5,
    });
    const tokenConnect = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/connect', { configId: target.id });
    assert.equal(tokenConnect.status, 200, tokenConnect.text);
    const tokenUrl = wsUrl(t, tokenConnect.data.ticket);
    assert.ok(!tokenUrl.includes(secret));
    const tokenShell = await openWs(tokenUrl);
    const tokenReady = await tokenShell.waitFor('ready');
    assert.equal(tokenReady.target.id, target.id);
    tokenShell.send({ type: 'input', data: 'exit\r' });
    await tokenShell.waitFor('exit');
    await tokenShell.waitClose();
    const tokenWrongOriginConnect = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/connect', { configId: target.id });
    const tokenWrongUrl = wsUrl(t, tokenWrongOriginConnect.data.ticket);
    await assert.rejects(
      () => openWs(tokenWrongUrl, { origin: 'https://evil.example' }),
      (error: unknown) => error instanceof WsRejectedError && error.status === 403,
    );
    const tokenAuditStart = t.services.audit.list({ limit: 500 })
      .find((entry) => entry.action === 'plugin.ssh-gateway.connection.start' && (entry.detail ?? '').includes(tokenReady.sessionId));
    assert.ok(tokenAuditStart);
    assert.equal(tokenAuditStart.actorType, 'system');
    assert.match(tokenAuditStart.detail ?? '', new RegExp(token.id));

    // Short-lived tickets expire before the upgrade.
    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { ticketTtlMs: 1_000 })).status, 200);
    const expiring = await sessionTicket(t, target.id);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await assert.rejects(
      () => openWs(wsUrl(t!, expiring.ticket), { origin: userBase }),
      (error: unknown) => error instanceof WsRejectedError && error.status === 401 && error.body.includes('WS_TICKET_EXPIRED'),
    );
    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { ticketTtlMs: 30_000 })).status, 200);
  });

  it('空闲超时、最大会话时长、客户端断开与撤销 Token 即时终止会话', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const target = await createTargetViaAdmin(admin, stub, { name: 'Timeout VM' });
    const origin = t.client.baseUrl;

    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { idleTimeoutMs: 1_000, maxSessionDurationMs: 60_000 })).status, 200);
    const idleTicket = await sessionTicket(t, target.id);
    const idleShell = await openWs(wsUrl(t, idleTicket.ticket), { origin });
    const idleReady = await idleShell.waitFor('ready');
    const idleError = await idleShell.waitFor('error', 4_000);
    assert.equal(idleError.code, 'IDLE_TIMEOUT');
    await idleShell.waitClose();
    await waitFor(() => t!.services.audit.list({ limit: 500 }).some((entry) => entry.action === 'plugin.ssh-gateway.connection.end' && (entry.detail ?? '').includes(idleReady.sessionId) && (entry.detail ?? '').includes('IDLE_TIMEOUT')), 2_000);

    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { idleTimeoutMs: 60_000, maxSessionDurationMs: 1_000 })).status, 200);
    const maxTicket = await sessionTicket(t, target.id);
    const maxShell = await openWs(wsUrl(t, maxTicket.ticket), { origin });
    const maxReady = await maxShell.waitFor('ready');
    const maxError = await maxShell.waitFor('error', 4_000);
    assert.equal(maxError.code, 'MAX_SESSION_DURATION');
    await maxShell.waitClose();
    await waitFor(() => t!.services.audit.list({ limit: 500 }).some((entry) => entry.action === 'plugin.ssh-gateway.connection.end' && (entry.detail ?? '').includes(maxReady.sessionId) && (entry.detail ?? '').includes('MAX_SESSION_DURATION')), 2_000);

    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { idleTimeoutMs: 60_000, maxSessionDurationMs: 60_000 })).status, 200);
    const dropTicket = await sessionTicket(t, target.id);
    const dropShell = await openWs(wsUrl(t, dropTicket.ticket), { origin });
    const dropReady = await dropShell.waitFor('ready');
    dropShell.close();
    await dropShell.waitClose();
    await waitFor(() => t!.services.audit.list({ limit: 500 }).some((entry) => entry.action === 'plugin.ssh-gateway.connection.end' && (entry.detail ?? '').includes(dropReady.sessionId) && (entry.detail ?? '').includes('client_disconnected')), 2_000);

    const { token, secret } = await createApiTokenViaAdmin(admin, {
      name: 'Revocable terminal token',
      configIds: [target.id],
      permissions: { connect: true, exec: true },
      maxConcurrent: 5,
    });
    const tokenConnect = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/connect', { configId: target.id });
    assert.equal(tokenConnect.status, 200, tokenConnect.text);
    const revokeShell = await openWs(wsUrl(t, tokenConnect.data.ticket));
    const revokeReady = await revokeShell.waitFor('ready');
    const revoke = await adminCall(admin, `/admin/tokens/${token.id}/revoke`, 'POST', {});
    assert.equal(revoke.status, 200, revoke.text);
    const revokeError = await revokeShell.waitFor('error', 4_000);
    assert.equal(revokeError.code, 'TOKEN_REVOKED');
    await revokeShell.waitClose();
    await waitFor(() => t!.services.audit.list({ limit: 500 }).some((entry) => entry.action === 'plugin.ssh-gateway.connection.end' && (entry.detail ?? '').includes(revokeReady.sessionId) && (entry.detail ?? '').includes('TOKEN_REVOKED')), 2_000);
    const afterRevoke = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', { configId: target.id, command: 'echo no' });
    assert.equal(afterRevoke.status, 401, afterRevoke.text);
    assert.equal(afterRevoke.data.code, 'TOKEN_REVOKED');
  });

  it('禁用插件后关闭现有会话/命令，并拒绝 Web 入口、API 与待用 ticket', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const target = await createTargetViaAdmin(admin, stub, { name: 'Disable VM', allowAnyExec: true });
    const origin = t.client.baseUrl;
    const { secret } = await createApiTokenViaAdmin(admin, {
      name: 'Disable test token',
      configIds: [target.id],
      permissions: { connect: true, exec: true },
      maxConcurrent: 5,
    });

    const pendingTicket = await sessionTicket(t, target.id);
    const shellTicket = await sessionTicket(t, target.id);
    const shell = await openWs(wsUrl(t, shellTicket.ticket), { origin });
    const ready = await shell.waitFor('ready');

    const before = stub.connections;
    const inFlight = bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'sleep 5000',
    });
    await waitFor(() => stub!.connections > before, 3_000);

    const disable = await fetch(`${admin.baseUrl}/api/admin/plugins/ssh-gateway/enabled`, {
      method: 'POST',
      headers: { cookie: admin.cookie, 'content-type': 'application/json', 'x-csrf-token': admin.csrf },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disable.status, 200, await disable.clone().text());

    await shell.waitClose(5_000);
    const inFlightResponse = await inFlight;
    assert.equal(inFlightResponse.status, 502, inFlightResponse.text);
    assert.equal(inFlightResponse.data.code, 'PLUGIN_PROXY_FAILED');

    await waitFor(() => t!.services.audit.list({ limit: 500 }).some((entry) => entry.action === 'plugin.ssh-gateway.connection.end' && (entry.detail ?? '').includes(ready.sessionId) && (entry.detail ?? '').includes('PLUGIN_STOPPED')), 3_000);

    const sessionApi = await t.client.request('/api/plugins/ssh-gateway/targets');
    assert.equal(sessionApi.status, 404);
    const externalApi = await new TestClient(t.client.baseUrl)
      .request('/api/plugins/ssh-gateway/targets', { headers: { 'x-auth-token': 'ignored-disabled-slot-token-123456' } });
    assert.equal(externalApi.status, 404);
    const webEntry = await t.client.request('/plugin-web/ssh-gateway/ui/index.html');
    assert.equal(webEntry.status, 404);
    await assert.rejects(
      () => openWs(wsUrl(t!, pendingTicket.ticket), { origin }),
      (error: unknown) => error instanceof WsRejectedError && error.status === 503 && error.body.includes('PLUGIN_NOT_RUNNING'),
    );
  });
});
