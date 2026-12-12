import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { createTestServer, type TestServer } from '../helpers/testServer.ts';

describe('DDNS engine', () => {
  let t: TestServer | null = null;

  afterEach(async () => {
    if (t !== null) {
      await t.services.ddns.stop().catch(() => {});
      await t.close();
    }
    t = null;
  });

  it('写入 ddns-go YAML、仅监听 loopback、可启动停止', async () => {
    t = await createTestServer();
    t.services.ddnsConfig.save({
      provider: 'alidns',
      secretId: 'test-access-key',
      secretKey: 'test-access-secret',
      domain: 'ddns.example.com',
      ipv4: true,
      ipv6: false,
      ttl: '600',
    });

    const started = await t.services.ddns.start();
    assert.equal(started.running, true);
    assert.notEqual(started.port, null);
    assert.equal(started.config.domain, 'ddns.example.com');
    assert.equal(started.config.hasSecretId, true);
    assert.equal(started.config.hasSecretKey, true);

    const yaml = readFileSync(started.configPath, 'utf8');
    assert.match(yaml, /notallowwanaccess: true/);
    assert.match(yaml, /name: "alidns"/);
    assert.match(yaml, /ddns\.example\.com/);
    // The encrypted value lives in settings; the ddns-go runtime config is plaintext.
    assert.match(yaml, /secret: "test-access-secret"/);

    const response = await fetch(`http://127.0.0.1:${started.port}/`);
    assert.equal(response.status, 200);

    const stopped = await t.services.ddns.stop();
    assert.equal(stopped.running, false);
    assert.equal(stopped.port, null);
  });

  it('异常退出后自动重启', async () => {
    t = await createTestServer();
    t.services.ddnsConfig.save({
      provider: 'cloudflare',
      secretId: 'test-token',
      secretKey: '',
      domain: 'ddns.example.com',
      ipv4: true,
      ipv6: false,
      ttl: '300',
    });
    const started = await t.services.ddns.start();
    assert.equal(started.running, true);
    assert.notEqual(started.pid, null);

    process.kill(started.pid!, 'SIGKILL');
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const restarted = t.services.ddns.getStatus();
    assert.equal(restarted.running, true);
    assert.notEqual(restarted.port, null);
  });
});
