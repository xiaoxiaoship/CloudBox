import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { MailTransport } from '../../src/core/services/mailService.ts';
import { createTestServer, TestClient, type TestServer } from '../helpers/testServer.ts';

describe('mail alerts', () => {
  let t: TestServer | null = null;

  afterEach(async () => {
    await t?.close();
    t = null;
  });

  it('SMTP 密码加密存储、脱敏展示，5 次同告警只发 1 封', async () => {
    let sent = 0;
    const transport: MailTransport = {
      async send() {
        sent += 1;
      },
    };
    t = await createTestServer({ mailTransport: transport });
    t.services.mail.save({
      enabled: true,
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      user: 'alert@example.com',
      pass: 'smtp-secret-123',
      from: 'CloudBox <alert@example.com>',
      to: 'admin@example.com',
      eventUserRegistered: true,
      eventSecurityAlert: true,
      eventSecurityLimit: true,
      eventResourceAlert: true,
      eventSystemError: true,
    });

    const row = t.services.db
      .prepare("SELECT value FROM settings WHERE key = 'mail.pass'")
      .get() as { value: string };
    assert.match(row.value, /^"enc:v1:/);
    assert.ok(!row.value.includes('smtp-secret-123'));
    const settings = t.services.mail.adminSettings() as { passMasked: string };
    assert.match(settings.passMasked, /^\w{2}\*\*\*\w{3}$/);

    for (let i = 0; i < 5; i += 1) {
      t.services.mail.notify('security.alert', { ip: '1.2.3.4', endpoint: '/api/auth/login' });
    }
    await t.services.mail.drain();
    assert.equal(sent, 1);

    // 不同 IP 独立冷却，允许再次发送
    t.services.mail.notify('security.alert', { ip: '5.6.7.8', endpoint: '/api/auth/login' });
    await t.services.mail.drain();
    assert.equal(sent, 2);

    t.services.mail.notify('security.limit', { scope: 'ip', target: '9.9.9.9', feature: 'apiFlood', featureName: 'API 泛洪拦截', remainingMinutes: 0, message: 'threshold reached' });
    await t.services.mail.drain();
    assert.equal(sent, 3);
  });

  it('账户登录策略封禁会触发安全限制邮件', async () => {
    let sent = 0;
    t = await createTestServer({ mailTransport: { async send() { sent += 1; } } });
    t.services.settings.set('security.mode', 'advanced', null);
    t.services.settings.set('security.capEnabled', false, null);
    t.services.settings.set('security.policy', JSON.stringify({ rules: [{ feature: 'loginFailure', scope: 'account', config: { threshold: 1, mode: 'window', windowMinutes: 15, banMode: 'fixed', fixedMinutes: 5 } }], savedRules: [] }), null);
    t.services.mail.save({ enabled: true, host: 'smtp.example.com', port: 587, secure: false, user: 'u@example.com', pass: 'secret', from: 'u@example.com', to: 'admin@example.com', eventUserRegistered: true, eventSecurityAlert: true, eventSecurityLimit: true, eventResourceAlert: true, eventSystemError: true });
    const attacker = new TestClient(t.client.baseUrl);
    await attacker.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: t.user.username, password: 'WrongPass1' }) });
    await attacker.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: t.user.username, password: 'WrongPass1' }) });
    await t.services.mail.drain();
    assert.ok(sent >= 1);
  });

  it('hardware resource alerts include device identification and keep a stable cooldown', async () => {
    const messages: Array<{ subject: string; text: string }> = [];
    t = await createTestServer({
      mailTransport: {
        async send(message) {
          messages.push({ subject: message.subject, text: message.text });
        },
      },
    });
    t.services.mail.save({
      enabled: true,
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      user: 'u@example.com',
      pass: 'secret',
      from: 'u@example.com',
      to: 'admin@example.com',
      eventUserRegistered: false,
      eventSecurityAlert: false,
      eventSecurityLimit: false,
      eventResourceAlert: true,
      eventSystemError: false,
    });
    const alert = {
      alertType: 'hardware',
      alertKey: 'hardware:cpu',
      resource: 'hardware:cpu',
      hostname: 'TEST-PC',
      os: 'Windows_NT 10.0.26100 (x64)',
      cpuModel: 'Test CPU 9000',
      cpuCores: 8,
      memoryTotalBytes: 16 * 1024 ** 3,
      metricLabel: 'CPU 使用率',
      valuePercent: 97.5,
      thresholdPercent: 90,
      durationSeconds: 300,
      sampleWindowSeconds: 60,
      cpuPercent: 97.5,
      memoryPercent: 55,
      diskActivityPercent: 20,
      message: 'CPU 使用率持续高于阈值',
    };
    t.services.mail.notify('resource.alert', alert);
    t.services.mail.notify('resource.alert', { ...alert, valuePercent: 96.2 });
    await t.services.mail.drain();
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.subject, 'CloudBox：本地资源告警');
    const text = messages[0]?.text ?? '';
    assert.match(text, /设备名称：TEST-PC/);
    assert.match(text, /处理器：Test CPU 9000/);
    assert.match(text, /CPU 核心数：8/);
    assert.match(text, /物理内存：16\.0 GB/);
    assert.match(text, /最近 60 秒平均：97\.5%/);
    assert.match(text, /持续时间：300 秒/);
  });
});
