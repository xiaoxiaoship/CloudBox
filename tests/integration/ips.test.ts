import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTestServer } from '../helpers/testServer.ts';

const ipsPolicy = JSON.stringify({
  rules: [{ feature: 'ips', scope: 'ip', config: { recordValue: 2 } }],
  savedRules: [],
  ipBan: { threshold: 5, minutes: 30 },
  accountBan: { threshold: 5, minutes: 30 },
});

describe('IPS middleware', () => {
  it('拦截 SQL 注入并写入安全封禁与审计', async () => {
    const server = await createTestServer();
    try {
      server.services.settings.set('security.mode', 'advanced', null);
      server.services.settings.set('security.policy', ipsPolicy, null);
      const response = await server.client.request("/?id=1'%20UNION%20SELECT%201,2,3%20--", { method: 'GET' });
      assert.equal(response.status, 403);
      assert.equal(((await response.json()) as { message?: string }).message, '⚠️ 检测到恶意攻击请求，本次请求已被拦截');
      assert.equal(server.services.securityPolicy.listActive().length, 0);
      assert.equal(server.services.securityPolicy.listCounts().find((entry) => entry.feature === 'ips')?.count, 2);
      const audit = server.services.audit.list({ limit: 20 }).find((entry) => entry.action === 'security.ips.block');
      assert.ok(audit);
      assert.equal(audit.result, 'denied');
      assert.equal(audit.ip, '127.0.0.1');
    } finally {
      await server.close();
    }
  });

  it('IP 计数达到 ipBan 阈值后真正写入 IP 全局封禁', async () => {
    const server = await createTestServer();
    try {
      server.services.settings.set('security.mode', 'advanced', null);
      server.services.settings.set('security.policy', ipsPolicy, null);
      for (let i = 0; i < 3; i += 1) {
        const response = await server.client.request("/?id=1'%20OR%20'1'='1", { method: 'GET' });
        assert.equal(response.status, 403);
      }
      const active = server.services.securityPolicy.listActive();
      assert.equal(active.length, 1);
      assert.equal(active[0]?.scope, 'ip');
      assert.equal(active[0]?.feature, 'global');
      assert.ok((server.services.securityPolicy.listCounts().find((entry) => entry.feature === 'ips')?.count ?? 0) >= 5);
      const after = await server.client.request('/api/auth/me');
      assert.equal(after.status, 403);
      assert.equal(((await after.json()) as { action?: string }).action, 'security_banned');
    } finally {
      await server.close();
    }
  });

  it('IPS 放到 global scope 也会生效，但不会写 IP 封禁', async () => {
    const server = await createTestServer();
    try {
      server.services.settings.set('security.mode', 'advanced', null);
      server.services.settings.set('security.policy', JSON.stringify({
        rules: [{ feature: 'ips', scope: 'global', config: { recordValue: 2 } }],
        ipBan: { threshold: 5, minutes: 30 },
        accountBan: { threshold: 5, minutes: 30 },
      }), null);
      const response = await server.client.request("/?id=1'%20OR%20'1'='1", { method: 'GET' });
      assert.equal(response.status, 403);
      assert.equal(server.services.securityPolicy.listActive().length, 0);
      const count = server.services.securityPolicy.listCounts().find((entry) => entry.feature === 'ips');
      assert.equal(count?.scope, 'global');
      assert.equal(count?.target, 'server');
      assert.equal(count?.count, 2);
    } finally {
      await server.close();
    }
  });

  it('IPS 封禁后重置计数基线，旧计数不会立即再次触发', async () => {
    const server = await createTestServer();
    try {
      server.services.settings.set('security.mode', 'advanced', null);
      server.services.settings.set('security.policy', ipsPolicy, null);
      const policy = server.services.securityPolicy;
      policy.addCount('ip', '1.2.3.4', 'ips', 5);
      assert.equal(policy.countSince('ip', '1.2.3.4', 'ips'), 5);
      policy.blockIp('1.2.3.4', 'ips', 1);
      assert.equal(policy.countSince('ip', '1.2.3.4', 'ips'), 0);
      policy.addCount('ip', '1.2.3.4', 'ips', 4);
      assert.equal(policy.countSince('ip', '1.2.3.4', 'ips'), 4);
    } finally {
      await server.close();
    }
  });

  it('补全编码路径穿越、引号 SQLi 与命令链特征', async () => {
    const server = await createTestServer();
    try {
      server.services.settings.set('security.mode', 'advanced', null);
      server.services.settings.set('security.policy', ipsPolicy, null);
      for (const path of [
        '/..%2F..%2Fetc/passwd',
        "/?id=1'%20OR%20'1'='1",
        '/?q=;whoami',
        '/?q=%7Cid',
      ]) {
        const response = await server.client.request(path, { method: 'GET' });
        assert.equal(response.status, 403, path);
      }
    } finally {
      await server.close();
    }
  });

  it('拦截 XSS', async () => {
    const server = await createTestServer();
    try {
      server.services.settings.set('security.mode', 'advanced', null);
      server.services.settings.set('security.policy', ipsPolicy, null);
      const response = await server.client.request('/?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E', { method: 'GET' });
      assert.equal(response.status, 403);
    } finally {
      await server.close();
    }
  });

  it('正常上传和普通文本搜索不触发 IPS', async () => {
    const server = await createTestServer();
    try {
      server.services.settings.set('security.mode', 'advanced', null);
      server.services.settings.set('security.policy', ipsPolicy, null);
      const upload = await server.client.upload('contains-script.txt', Buffer.from('<script>alert(1)</script>'));
      assert.equal(upload.status, 201);
      const search = await server.client.request('/api/files?path=hello', { method: 'GET' });
      assert.notEqual(search.status, 403);
      assert.equal(server.services.securityPolicy.listActive().length, 0);
    } finally {
      await server.close();
    }
  });

  it('不把 AI 对话中的 Markdown 分隔线当成 SQL 注释注入', async () => {
    const server = await createTestServer();
    try {
      server.services.settings.set('security.mode', 'advanced', null);
      server.services.settings.set('security.policy', ipsPolicy, null);
      const response = await server.client.request('/api/ai/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          messages: [{
            role: 'assistant',
            content: '说明：\n\n---\n\n这是一段正常的 Markdown 内容。',
          }],
        }),
      });
      const body = await response.json() as { code?: string };
      assert.notEqual(body.code, 'SECURITY_BLOCKED');
      assert.equal(server.services.audit.list({ limit: 20 }).some((entry) => entry.action === 'security.ips.block'), false);
    } finally {
      await server.close();
    }
  });
});
