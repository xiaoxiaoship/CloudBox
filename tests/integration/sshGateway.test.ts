import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createTestServer, waitFor, type TestServer } from '../helpers/testServer.ts';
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

const TLS_WS_PORT = 65001;

describe('ssh-gateway plugin', () => {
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

  it('管理员目标 CRUD、SecretBox 密文、响应脱敏、越权拒绝与审计', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const pluginStorage = path.join(t.storageRoot, '.plugins', '.storage', 'ssh-gateway');
    const targetFile = path.join(pluginStorage, 'targets.json');

    const created = await adminCall(admin, '/admin/targets', 'POST', {
      name: 'Hyper-V Minecraft',
      host: stub.host,
      port: stub.port,
      username: stub.username,
      authType: 'password',
      password: stub.password,
      tags: ['Hyper-V', 'MC'],
      description: 'integration test target',
      enabled: true,
      execWhitelist: ['echo allowed'],
      allowAnyExec: false,
      maxConcurrent: 0,
    });
    assert.equal(created.status, 201, created.text);
    const target = created.data.target as Record<string, any>;
    assert.equal(target.passwordSet, true);
    assert.equal(target.privateKeySet, false);
    assert.equal('passwordCipher' in target, false);
    assert.equal('privateKeyCipher' in target, false);
    assert.equal('passphraseCipher' in target, false);
    assert.ok(!created.text.includes(stub.password));
    assert.ok(!created.text.includes('enc:v1:'));

    // Private storage contains only the SecretBox ciphertext, never the password.
    assert.ok(existsSync(targetFile));
    const rawState = readFileSync(targetFile, 'utf8');
    assert.match(rawState, /"passwordCipher": "enc:v1:/);
    assert.ok(!rawState.includes(stub.password));
    assert.ok(rawState.includes('integration test target'));
    const cipherBefore = (JSON.parse(rawState) as Array<{ passwordCipher: string }>)[0]!.passwordCipher;

    // Normal users see only safe fields and can use every enabled target.
    const userTargets = await t.client.request('/api/plugins/ssh-gateway/targets');
    assert.equal(userTargets.status, 200);
    const userBody = await userTargets.json() as { targets: Array<Record<string, unknown>> };
    assert.equal(userBody.targets.length, 1);
    assert.deepEqual(
      Object.keys(userBody.targets[0]!).sort(),
      ['description', 'enabled', 'id', 'name', 'status', 'tags'].sort(),
    );
    assert.equal(userBody.targets[0]!.status, 'enabled');
    const userTargetJson = JSON.stringify(userBody);
    assert.ok(!userTargetJson.includes(stub.host));
    assert.ok(!userTargetJson.includes(String(stub.port)));
    assert.ok(!userTargetJson.includes(stub.username));
    assert.ok(!userTargetJson.includes(stub.password));

    // The plugin's admin API is not reachable through the user session route.
    const directAdmin = await t.client.request('/api/plugins/ssh-gateway/admin/targets');
    assert.equal(directAdmin.status, 403);
    assert.equal((await directAdmin.json() as { code: string }).code, 'ADMIN_REQUIRED');

    // The admin proxy requires the admin session and CSRF.
    const noAdminSession = await fetch(`${admin.baseUrl}/api/admin/plugins/ssh-gateway/proxy/admin/targets`);
    assert.equal(noAdminSession.status, 401);
    const noCsrf = await fetch(`${admin.baseUrl}/api/admin/plugins/ssh-gateway/proxy/admin/targets`, {
      method: 'POST',
      headers: { cookie: admin.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'no csrf' }),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json() as { code: string }).code, 'ADMIN_CSRF_INVALID');

    // The local admin UI is served only behind the admin session and can read
    // its own host audit records through the authenticated proxy.
    const adminUiUnauthorized = await fetch(`${admin.baseUrl}/api/admin/plugins/ssh-gateway/admin/index.html`);
    assert.equal(adminUiUnauthorized.status, 401);
    const adminUi = await fetch(`${admin.baseUrl}/api/admin/plugins/ssh-gateway/admin/index.html`, {
      headers: { cookie: admin.cookie },
    });
    assert.equal(adminUi.status, 200, await adminUi.clone().text());
    assert.match(await adminUi.text(), /SSH 网关/);
    const adminApp = await fetch(`${admin.baseUrl}/api/admin/plugins/ssh-gateway/admin/app.js`, {
      headers: { cookie: admin.cookie },
    });
    assert.equal(adminApp.status, 200);
    assert.match(await adminApp.text(), /cloudbox:plugin-admin-request/);
    const publicAdminUi = await fetch(`${admin.baseUrl}/plugin-admin-ui/ssh-gateway/index.html`);
    assert.equal(publicAdminUi.status, 200, await publicAdminUi.clone().text());
    assert.match(publicAdminUi.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
    const publicAdminScript = await fetch(`${admin.baseUrl}/plugin-admin-ui/ssh-gateway/app.js`);
    assert.equal(publicAdminScript.status, 200);
    assert.match(await publicAdminScript.text(), /cloudbox:plugin-admin-request/);
    const auditPage = await adminCall(admin, '/admin/audit?limit=2');
    assert.equal(auditPage.status, 200, auditPage.text);
    assert.ok(Array.isArray(auditPage.data.events));
    assert.ok(auditPage.data.events.length <= 2);
    assert.ok(auditPage.data.events.every((entry: { action: string }) => entry.action.startsWith('plugin.ssh-gateway.')));

    // Updating unrelated fields or submitting an empty password keeps the old ciphertext.
    const renamed = await adminCall(admin, `/admin/targets/${target.id}`, 'PUT', { name: 'Renamed VM' });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.data.target.name, 'Renamed VM');
    assert.equal((JSON.parse(readFileSync(targetFile, 'utf8')) as Array<{ passwordCipher: string }>)[0]!.passwordCipher, cipherBefore);

    const blank = await adminCall(admin, `/admin/targets/${target.id}`, 'PUT', { password: '' });
    assert.equal(blank.status, 200, blank.text);
    assert.equal(blank.data.target.passwordSet, true);
    assert.equal((JSON.parse(readFileSync(targetFile, 'utf8')) as Array<{ passwordCipher: string }>)[0]!.passwordCipher, cipherBefore);

    const changed = await adminCall(admin, `/admin/targets/${target.id}`, 'PUT', { password: 'new-password-value' });
    assert.equal(changed.status, 200, changed.text);
    assert.ok(!changed.text.includes('new-password-value'));
    assert.notEqual((JSON.parse(readFileSync(targetFile, 'utf8')) as Array<{ passwordCipher: string }>)[0]!.passwordCipher, cipherBefore);

    const disabled = await adminCall(admin, `/admin/targets/${target.id}`, 'PUT', { enabled: false });
    assert.equal(disabled.status, 200, disabled.text);
    assert.equal(disabled.data.target.enabled, false);
    const hidden = await t.client.request('/api/plugins/ssh-gateway/targets');
    assert.equal((await hidden.json() as { targets: unknown[] }).targets.length, 0);

    const audit = t.services.audit.list({ limit: 200 });
    const createAudit = audit.find((entry) => entry.action === 'plugin.ssh-gateway.target.create');
    assert.ok(createAudit);
    assert.equal(createAudit.actorType, 'admin');
    assert.equal(createAudit.targetId, target.id);
    assert.ok(audit.some((entry) => entry.action === 'plugin.ssh-gateway.target.update'));
    assert.ok(!JSON.stringify(audit).includes(stub.password));
    assert.ok(!JSON.stringify(audit).includes('new-password-value'));
    assert.ok(!JSON.stringify(audit).includes('enc:v1:'));

    const deleted = await adminCall(admin, `/admin/targets/${target.id}`, 'DELETE');
    assert.equal(deleted.status, 200, deleted.text);
    const empty = await adminCall(admin, '/admin/targets');
    assert.equal(empty.status, 200, empty.text);
    assert.equal(empty.data.targets.length, 0);
    assert.ok(t.services.audit.list({ limit: 200 }).some((entry) => entry.action === 'plugin.ssh-gateway.target.delete'));
  });

  it('拒绝回环、链路本地、未指定、本机网卡、受保护清单与 DNS 解析危险的主机', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const safePortNotOverridden = stub.port === TLS_WS_PORT ? TLS_WS_PORT + 1 : TLS_WS_PORT;
    const create = (host: string, port: number, extra: Record<string, unknown> = {}) => adminCall(admin!, '/admin/targets', 'POST', {
      name: 'Rejected',
      host,
      port,
      username: stub!.username,
      authType: 'password',
      password: stub!.password,
      ...extra,
    });

    const cases: Array<[string, number, string]> = [
      [stub.host, safePortNotOverridden, 'HOST_LOOPBACK'],
      ['localhost', safePortNotOverridden, 'HOST_LOOPBACK'],
      ['::1', safePortNotOverridden, 'HOST_LOOPBACK'],
      ['169.254.10.10', 22, 'HOST_LINK_LOCAL'],
      ['fe80::1', 22, 'HOST_LINK_LOCAL'],
      ['0.0.0.0', 22, 'HOST_UNSPECIFIED'],
      ['::', 22, 'HOST_UNSPECIFIED'],
    ];
    for (const [host, port, code] of cases) {
      const response = await create(host, port);
      assert.equal(response.status, 400, `${host}: ${response.text}`);
      assert.equal(response.data.code, code, `${host}: ${response.text}`);
    }

    // CloudBox host NICs are blocked even when they are RFC1918 / routable.
    const localIpv4 = Object.values(os.networkInterfaces())
      .flat()
      .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
      .map((entry) => entry.address)
      .find((address) => net.isIP(address) === 4 && !entryIsForbidden(address));
    if (localIpv4 !== undefined) {
      const response = await create(localIpv4, stub.port);
      assert.equal(response.status, 400, response.text);
      assert.equal(response.data.code, 'HOST_LOCAL_INTERFACE', response.text);
    }

    // The vetted loopback test exception only permits the exact stub port.
    const allowed = await create(stub.host, stub.port, { name: 'Allowed stub' });
    assert.equal(allowed.status, 201, allowed.text);

    // Protected host list is enforced even for the test-allowlisted loopback pair.
    const protectIp = await adminCall(admin, '/admin/settings', 'PUT', { protectedHosts: [stub.host] });
    assert.equal(protectIp.status, 200, protectIp.text);
    const protectedTarget = await create(stub.host, stub.port);
    assert.equal(protectedTarget.status, 400, protectedTarget.text);
    assert.equal(protectedTarget.data.code, 'HOST_PROTECTED');

    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { protectedHosts: ['127.0.0.0/8'] })).status, 200);
    const protectedCidr = await create(stub.host, stub.port);
    assert.equal(protectedCidr.status, 400, protectedCidr.text);
    assert.equal(protectedCidr.data.code, 'HOST_PROTECTED');

    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { protectedHosts: ['localhost'] })).status, 200);
    const protectedHostname = await create('localhost', stub.port);
    assert.equal(protectedHostname.status, 400, protectedHostname.text);
    assert.equal(protectedHostname.data.code, 'HOST_PROTECTED');
    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { protectedHosts: [] })).status, 200);

    // Unknown fields — including arbitrary connection parameters — are rejected.
    const extraTargetField = await create(stub.host, stub.port, { hostKey: { fingerprint: 'attacker' } });
    assert.equal(extraTargetField.status, 400, extraTargetField.text);
    assert.equal(extraTargetField.data.code, 'UNKNOWN_FIELDS');
    const extraConnectField = await t.client.request('/api/plugins/ssh-gateway/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ configId: allowed.data.target.id, host: '127.0.0.1', port: 22, username: 'root' }),
    });
    assert.equal(extraConnectField.status, 400);
    assert.equal((await extraConnectField.json() as { code: string }).code, 'UNKNOWN_FIELDS');
  });

  it('Bearer /exec 执行真实 ssh2 桩命令：输出、退出码、白名单、任意命令开关、TOFU 与恢复', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const target = await createTargetViaAdmin(admin, stub, {
      name: 'Exec VM',
      execWhitelist: ['echo allowed'],
      allowAnyExec: false,
    });
    const { token, secret } = await createApiTokenViaAdmin(admin, {
      name: 'CI exec',
      configIds: [target.id],
      permissions: { exec: true, connect: false },
      maxConcurrent: 5,
    });

    let response = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo allowed',
    });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.data.stdout, 'allowed\n');
    assert.equal(response.data.stderr, '');
    assert.equal(response.data.exitCode, 0);
    assert.equal(response.data.ok, true);

    const whitelistBypass = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo allowed; id',
    });
    assert.equal(whitelistBypass.status, 403, whitelistBypass.text);
    assert.equal(whitelistBypass.data.code, 'COMMAND_NOT_ALLOWED');

    const unknownField = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo allowed',
      host: '127.0.0.1',
    });
    assert.equal(unknownField.status, 400, unknownField.text);
    assert.equal(unknownField.data.code, 'UNKNOWN_FIELDS');

    const stderrResult = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'stderr',
    });
    assert.equal(stderrResult.status, 403, stderrResult.text);
    assert.equal(stderrResult.data.code, 'COMMAND_NOT_ALLOWED');

    const allowAny = await adminCall(admin, `/admin/targets/${target.id}`, 'PUT', { allowAnyExec: true });
    assert.equal(allowAny.status, 200, allowAny.text);
    const whoami = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'whoami',
    });
    assert.equal(whoami.status, 200, whoami.text);
    assert.equal(whoami.data.stdout, 'tester\n');
    const stderrAllowed = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'stderr',
    });
    assert.equal(stderrAllowed.status, 200, stderrAllowed.text);
    assert.equal(stderrAllowed.data.stderr, 'stub-stderr\n');
    assert.equal(stderrAllowed.data.exitCode, 3);

    const afterConnect = await adminCall(admin, '/admin/targets');
    const hostKeyBefore = afterConnect.data.targets[0].hostKey as { fingerprint: string; pinnedAt: number | null };
    assert.match(hostKeyBefore.fingerprint, /^SHA256:[A-Za-z0-9+/]+$/);
    const auditAfterConnect = t.services.audit.list({ limit: 400 });
    assert.ok(auditAfterConnect.some((entry) => entry.action === 'plugin.ssh-gateway.hostkey.firstTrust' && entry.result === 'success'));
    const execStart = auditAfterConnect.find((entry) => entry.action === 'plugin.ssh-gateway.exec.start');
    assert.ok(execStart);
    assert.equal(execStart.actorType, 'system');
    assert.equal(execStart.actorId, null);
    assert.match(execStart.detail ?? '', new RegExp(token.id));
    const execEnd = auditAfterConnect.find((entry) => entry.action === 'plugin.ssh-gateway.exec.end' && (entry.detail ?? '').includes('"exitCode":0'));
    assert.ok(execEnd);
    assert.match(execEnd.detail ?? '', /"exitCode":0/);
    assert.ok(auditAfterConnect.some((entry) => entry.action === 'plugin.ssh-gateway.exec.denied' && entry.result === 'denied'));
    const auditText = JSON.stringify(auditAfterConnect);
    assert.ok(!auditText.includes(secret));
    assert.ok(!auditText.includes(stub.password));
    const execAuditText = JSON.stringify(auditAfterConnect.filter((entry) => entry.action.startsWith('plugin.ssh-gateway.exec.')));
    assert.ok(!execAuditText.includes('echo allowed'), 'raw command text must not be persisted in exec audit');

    // A changed host key is rejected, even for an already-authorized API Token.
    await stub.restartWithNewHostKey();
    const mismatch = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'whoami',
    });
    assert.equal(mismatch.status, 409, mismatch.text);
    assert.equal(mismatch.data.code, 'HOST_KEY_MISMATCH');
    const mismatchAudit = t.services.audit.list({ limit: 500 });
    assert.ok(mismatchAudit.some((entry) => entry.action === 'plugin.ssh-gateway.hostkey.mismatch' && entry.result === 'denied'));

    const pinned = await adminCall(admin, `/admin/targets/${target.id}/hostkey/pin`, 'POST', {
      fingerprint: hostKeyBefore.fingerprint,
    });
    assert.equal(pinned.status, 200, pinned.text);
    assert.ok(Number.isFinite(pinned.data.target.hostKey.pinnedAt));

    const reset = await adminCall(admin, `/admin/targets/${target.id}/hostkey/reset`, 'POST', {});
    assert.equal(reset.status, 200, reset.text);
    assert.equal(reset.data.target.hostKey, null);

    const reconnected = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'whoami',
    });
    assert.equal(reconnected.status, 200, reconnected.text);
    assert.equal(reconnected.data.stdout, 'tester\n');
    const afterReconnect = await adminCall(admin, '/admin/targets');
    const hostKeyAfter = afterReconnect.data.targets[0].hostKey as { fingerprint: string };
    assert.notEqual(hostKeyAfter.fingerprint, hostKeyBefore.fingerprint);
    const finalAudit = t.services.audit.list({ limit: 500 });
    assert.ok(finalAudit.some((entry) => entry.action === 'plugin.ssh-gateway.hostkey.pin'));
    assert.ok(finalAudit.some((entry) => entry.action === 'plugin.ssh-gateway.hostkey.reset'));
    assert.ok(finalAudit.filter((entry) => entry.action === 'plugin.ssh-gateway.hostkey.firstTrust').length >= 2);
  });

  it('执行超时、目标/Token/全局并发限制与槽位释放', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const target = await createTargetViaAdmin(admin, stub, { name: 'Concurrent VM', allowAnyExec: true });
    const { secret } = await createApiTokenViaAdmin(admin, {
      name: 'Concurrency token',
      configIds: [target.id],
      permissions: { exec: true, connect: false },
      maxConcurrent: 5,
    });

    const timedOut = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'sleep 2000',
      timeoutMs: 100,
    });
    assert.equal(timedOut.status, 504, timedOut.text);
    assert.equal(timedOut.data.code, 'EXEC_TIMEOUT');
    const timeoutAudit = t.services.audit.list({ limit: 200 }).find((entry) => entry.action === 'plugin.ssh-gateway.exec.end' && (entry.detail ?? '').includes('EXEC_TIMEOUT'));
    assert.ok(timeoutAudit);
    assert.equal(timeoutAudit.result, 'error');

    const afterTimeout = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo after-timeout',
    });
    assert.equal(afterTimeout.status, 200, afterTimeout.text);

    // Target-level concurrency slot.
    assert.equal((await adminCall(admin, `/admin/targets/${target.id}`, 'PUT', { maxConcurrent: 1 })).status, 200);
    let before = stub.connections;
    const firstTarget = bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'sleep 700',
    });
    await waitFor(() => stub!.connections > before, 3_000);
    const blockedTarget = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo blocked-target',
    });
    assert.equal(blockedTarget.status, 429, blockedTarget.text);
    assert.equal(blockedTarget.data.code, 'CONCURRENCY_LIMIT');
    assert.equal((await firstTarget).status, 200);
    assert.equal((await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo target-slot-released',
    })).status, 200);

    // Per-token concurrency slot.
    assert.equal((await adminCall(admin, `/admin/targets/${target.id}`, 'PUT', { maxConcurrent: 0 })).status, 200);
    const token2 = await createApiTokenViaAdmin(admin, {
      name: 'Token slot token',
      configIds: [target.id],
      permissions: { exec: true, connect: false },
      maxConcurrent: 1,
    });
    before = stub.connections;
    const firstToken = bearerRequest(t, token2.secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'sleep 700',
    });
    await waitFor(() => stub!.connections > before, 3_000);
    const blockedToken = await bearerRequest(t, token2.secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo blocked-token',
    });
    assert.equal(blockedToken.status, 429, blockedToken.text);
    assert.equal(blockedToken.data.code, 'CONCURRENCY_LIMIT');
    assert.equal((await firstToken).status, 200);
    assert.equal((await bearerRequest(t, token2.secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo token-slot-released',
    })).status, 200);

    // Global concurrency slot.
    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { maxConcurrent: 1 })).status, 200);
    const token3 = await createApiTokenViaAdmin(admin, {
      name: 'Global slot token',
      configIds: [target.id],
      permissions: { exec: true, connect: false },
      maxConcurrent: 5,
    });
    before = stub.connections;
    const firstGlobal = bearerRequest(t, token3.secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'sleep 700',
    });
    await waitFor(() => stub!.connections > before, 3_000);
    const blockedGlobal = await bearerRequest(t, token3.secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo blocked-global',
    });
    assert.equal(blockedGlobal.status, 429, blockedGlobal.text);
    assert.equal(blockedGlobal.data.code, 'CONCURRENCY_LIMIT');
    assert.equal((await firstGlobal).status, 200);
    assert.equal((await adminCall(admin, '/admin/settings', 'PUT', { maxConcurrent: 8 })).status, 200);
    assert.equal((await bearerRequest(t, token3.secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'echo global-slot-released',
    })).status, 200);
    assert.ok(t.services.audit.list({ limit: 400 }).some((entry) => entry.action === 'plugin.ssh-gateway.exec.denied' && (entry.detail ?? '').includes('CONCURRENCY_LIMIT')));
  });

  it('API Token 权限、目标范围、限流、哈希存储、撤销即时生效与有效期', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const targetA = await createTargetViaAdmin(admin, stub, { name: 'VM A', allowAnyExec: true });
    const targetB = await createTargetViaAdmin(admin, stub, { name: 'VM B', allowAnyExec: true });

    const execOnly = await createApiTokenViaAdmin(admin, {
      name: 'Exec only',
      configIds: [targetA.id, targetB.id],
      permissions: { exec: true, connect: false },
    });
    assert.match(execOnly.secret, /^cbssh_/);
    const listed = await adminCall(admin, '/admin/tokens');
    assert.equal(listed.status, 200, listed.text);
    const listedToken = listed.data.tokens.find((token: any) => token.id === execOnly.token.id);
    assert.ok(listedToken);
    assert.equal('hash' in listedToken, false);
    assert.equal('secret' in listedToken, false);
    assert.ok(!listed.text.includes(execOnly.secret));
    const storedTokens = readFileSync(path.join(t.storageRoot, '.plugins', '.storage', 'ssh-gateway', 'tokens.json'), 'utf8');
    assert.match(storedTokens, /"hash": "[0-9a-f]{64}"/);
    assert.ok(!storedTokens.includes(execOnly.secret));

    const execOnlyConnect = await bearerRequest(t, execOnly.secret, '/api/plugins/ssh-gateway/connect', { configId: targetA.id });
    assert.equal(execOnlyConnect.status, 403, execOnlyConnect.text);
    assert.equal(execOnlyConnect.data.code, 'TOKEN_PERMISSION_DENIED');
    assert.equal((await bearerRequest(t, execOnly.secret, '/api/plugins/ssh-gateway/exec', {
      configId: targetA.id, command: 'echo exec-only',
    })).status, 200);

    const connectOnly = await createApiTokenViaAdmin(admin, {
      name: 'Connect only',
      configIds: [targetA.id],
      permissions: { connect: true, exec: false },
    });
    const connectOnlyExec = await bearerRequest(t, connectOnly.secret, '/api/plugins/ssh-gateway/exec', {
      configId: targetA.id, command: 'echo denied',
    });
    assert.equal(connectOnlyExec.status, 403, connectOnlyExec.text);
    assert.equal(connectOnlyExec.data.code, 'TOKEN_PERMISSION_DENIED');
    assert.equal((await bearerRequest(t, connectOnly.secret, '/api/plugins/ssh-gateway/connect', { configId: targetA.id })).status, 200);

    const scopedToB = await createApiTokenViaAdmin(admin, {
      name: 'Scoped B',
      configIds: [targetB.id],
      permissions: { connect: true, exec: true },
    });
    const wrongScope = await bearerRequest(t, scopedToB.secret, '/api/plugins/ssh-gateway/exec', {
      configId: targetA.id, command: 'echo wrong-target',
    });
    assert.equal(wrongScope.status, 403, wrongScope.text);
    assert.equal(wrongScope.data.code, 'TARGET_NOT_ALLOWED');
    assert.equal((await bearerRequest(t, scopedToB.secret, '/api/plugins/ssh-gateway/exec', {
      configId: targetB.id, command: 'echo right-target',
    })).status, 200);

    const rateLimited = await createApiTokenViaAdmin(admin, {
      name: 'Rate limited',
      configIds: [targetA.id],
      permissions: { connect: true, exec: true },
      rateLimit: { maxRequests: 1, windowSeconds: 60 },
    });
    assert.equal((await bearerRequest(t, rateLimited.secret, '/api/plugins/ssh-gateway/exec', {
      configId: targetA.id, command: 'echo first',
    })).status, 200);
    const limited = await bearerRequest(t, rateLimited.secret, '/api/plugins/ssh-gateway/connect', { configId: targetA.id });
    assert.equal(limited.status, 429, limited.text);
    assert.equal(limited.data.code, 'RATE_LIMITED');
    assert.ok(Number(limited.headers?.get('retry-after') ?? 0) >= 1);

    assert.equal((await t.client.request('/api/plugins/ssh-gateway/exec', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ configId: targetA.id, command: 'echo session' }),
    })).status, 401);
    const slot = t.services.plugins.getUiSlots(t.user.id).find((entry) => entry.plugin === 'ssh-gateway');
    assert.ok(slot);
    const slotExec = await fetch(`${t.client.baseUrl}/api/plugins/ssh-gateway/exec`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-token': slot.token },
      body: JSON.stringify({ configId: targetA.id, command: 'echo slot' }),
    });
    assert.equal(slotExec.status, 401, await slotExec.clone().text());
    assert.equal((await slotExec.json() as { code: string }).code, 'API_TOKEN_REQUIRED');

    const revoked = await adminCall(admin, `/admin/tokens/${execOnly.token.id}/revoke`, 'POST', {});
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal(revoked.data.token.status, 'revoked');
    const afterRevoke = await bearerRequest(t, execOnly.secret, '/api/plugins/ssh-gateway/exec', {
      configId: targetA.id, command: 'echo after-revoke',
    });
    assert.equal(afterRevoke.status, 401, afterRevoke.text);
    assert.equal(afterRevoke.data.code, 'TOKEN_REVOKED');

    // Revoking a token also aborts an in-flight /exec operation.
    const activeExecToken = await createApiTokenViaAdmin(admin, {
      name: 'Revoke active exec',
      configIds: [targetA.id],
      permissions: { exec: true, connect: false },
      maxConcurrent: 5,
    });
    const beforeExec = stub.connections;
    const inFlightExec = bearerRequest(t, activeExecToken.secret, '/api/plugins/ssh-gateway/exec', {
      configId: targetA.id, command: 'sleep 5000',
    });
    await waitFor(() => stub!.connections > beforeExec, 3_000);
    assert.equal((await adminCall(admin, `/admin/tokens/${activeExecToken.token.id}/revoke`, 'POST', {})).status, 200);
    const abortedExec = await inFlightExec;
    assert.equal(abortedExec.status, 401, abortedExec.text);
    assert.equal(abortedExec.data.code, 'TOKEN_REVOKED');

    const expiring = await createApiTokenViaAdmin(admin, {
      name: 'Expiring',
      configIds: [targetA.id],
      permissions: { exec: true, connect: false },
      expiresAt: Date.now() + 900,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    const expired = await bearerRequest(t, expiring.secret, '/api/plugins/ssh-gateway/exec', {
      configId: targetA.id, command: 'echo expired',
    });
    assert.equal(expired.status, 401, expired.text);
    assert.equal(expired.data.code, 'TOKEN_EXPIRED');

    const status = await fetch(`${t.client.baseUrl}/api/plugins/ssh-gateway/status`, {
      headers: { authorization: `Bearer ${scopedToB.secret}` },
    });
    const statusText = await status.text();
    assert.equal(status.status, 200, statusText);
    assert.ok(!statusText.includes(scopedToB.secret));
    assert.ok(!statusText.includes(stub.password));
    assert.ok(!statusText.includes(targetA.host + ':' + targetA.port));
    assert.equal((JSON.parse(statusText) as { auth: { tokenId: string } }).auth.tokenId, scopedToB.token.id);

    const finalAudit = t.services.audit.list({ limit: 500 });
    assert.ok(finalAudit.some((entry) => entry.action === 'plugin.ssh-gateway.token.create'));
    assert.ok(finalAudit.some((entry) => entry.action === 'plugin.ssh-gateway.token.revoke'));
    assert.ok(finalAudit.some((entry) => entry.action === 'plugin.ssh-gateway.exec.denied'));
  });

  it('私钥认证、无效私钥拒绝、留空保留私钥与密文存储', async () => {
    await setupFixture();
    assert.ok(t !== null && stub !== null && admin !== null);
    const storageFile = path.join(t.storageRoot, '.plugins', '.storage', 'ssh-gateway', 'targets.json');

    const invalid = await adminCall(admin, '/admin/targets', 'POST', {
      name: 'Bad key',
      host: stub.host,
      port: stub.port,
      username: stub.username,
      authType: 'privateKey',
      privateKey: 'not a private key',
    });
    assert.equal(invalid.status, 400, invalid.text);
    assert.equal(invalid.data.code, 'INVALID_PRIVATE_KEY');
    assert.ok(!invalid.text.includes('not a private key'));

    const target = await createTargetViaAdmin(admin, stub, {
      name: 'Private key VM',
      authType: 'privateKey',
      privateKey: stub.privateKey,
      password: undefined,
      allowAnyExec: true,
    });
    assert.equal(target.privateKeySet, true);
    assert.equal(target.passwordSet, false);
    assert.ok(!JSON.stringify(target).includes('OPENSSH PRIVATE KEY'));
    const rawState = readFileSync(storageFile, 'utf8');
    assert.match(rawState, /"privateKeyCipher": "enc:v1:/);
    assert.ok(!rawState.includes('OPENSSH PRIVATE KEY'));
    const cipherBefore = (JSON.parse(rawState) as Array<{ privateKeyCipher: string }>)[0]!.privateKeyCipher;

    const preserved = await adminCall(admin, `/admin/targets/${target.id}`, 'PUT', { privateKey: '', passphrase: '' });
    assert.equal(preserved.status, 200, preserved.text);
    assert.equal(preserved.data.target.privateKeySet, true);
    assert.equal((JSON.parse(readFileSync(storageFile, 'utf8')) as Array<{ privateKeyCipher: string }>)[0]!.privateKeyCipher, cipherBefore);

    const { secret } = await createApiTokenViaAdmin(admin, {
      name: 'Key auth token',
      configIds: [target.id],
      permissions: { exec: true, connect: false },
      rateLimit: { maxRequests: 100, windowSeconds: 60 },
    });
    const result = await bearerRequest(t, secret, '/api/plugins/ssh-gateway/exec', {
      configId: target.id,
      command: 'whoami',
    });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.data.stdout, 'tester\n');
    assert.ok(!JSON.stringify(t.services.audit.list({ limit: 300 })).includes('OPENSSH PRIVATE KEY'));
  });
});

function entryIsForbidden(address: string): boolean {
  return address.startsWith('127.') || address.startsWith('169.254.') || address.startsWith('0.') || address.includes(':');
}
