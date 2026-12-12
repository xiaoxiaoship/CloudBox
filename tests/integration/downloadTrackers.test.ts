import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createTestServer, type TestServer } from '../helpers/testServer.ts';

describe('download tracker fallback', () => {
  let t: TestServer;

  beforeEach(async () => {
    t = await createTestServer();
    t.services.settings.set('allow_user_bt', true, null);
  });

  afterEach(async () => {
    await t.close();
  });

  function inspect(url: string): Promise<{ url: string }> {
    const downloader = t.services.downloader as unknown as {
      inspectSource(value: string): Promise<{ url: string }>;
    };
    return downloader.inspectSource(url);
  }

  it('磁力链接没有 tracker 时追加管理员配置的公共 tracker', async () => {
    t.services.settings.set(
      'download.extraTrackers',
      'http://1.1.1.1:8080/announce\nhttp://192.168.1.1:80/announce',
      null,
    );

    const source = await inspect('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test');
    const trackers = new URL(source.url).searchParams.getAll('tr');

    assert.ok(trackers.includes('http://1.1.1.1:8080/announce'));
    assert.equal(trackers.some((tracker) => tracker.includes('192.168.1.1')), false);
  });

  it('Tracker 上限可由底层安全设置调整', async () => {
    const current = t.services.settings.getLowLevel();
    t.services.settings.set('security.lowLevel', JSON.stringify({ ...current, downloadTrackerLimit: 5 }), null);
    const trackers = Array.from({ length: 12 }, (_, index) => `http://1.1.1.${index + 1}:80/announce`);
    const magnet = `magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&${trackers.map((tracker) => `tr=${encodeURIComponent(tracker)}`).join('&')}`;
    const source = await inspect(magnet);
    assert.equal(new URL(source.url).searchParams.getAll('tr').length, 5);
  });

  it('URL 上限可由底层安全设置收紧', async () => {
    const current = t.services.settings.getLowLevel();
    t.services.settings.set('security.lowLevel', JSON.stringify({ ...current, downloadUrlMaxLength: 2_000 }), null);
    await assert.rejects(() => inspect(`https://example.com/${'a'.repeat(3_000)}`));
  });

  it('磁力链接最多保留 30 个 tracker', async () => {
    const trackers = Array.from({ length: 35 }, (_, index) =>
      `http://1.1.1.${index + 1}:80/announce`,
    );
    const magnet = `magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&${trackers
      .map((tracker) => `tr=${encodeURIComponent(tracker)}`)
      .join('&')}`;

    const source = await inspect(magnet);
    assert.equal(new URL(source.url).searchParams.getAll('tr').length, 30);
  });

  it('磁力链接已有 tracker 时不覆盖原 tracker', async () => {
    t.services.settings.set('download.extraTrackers', 'http://1.1.1.1:8080/announce', null);

    const source = await inspect(
      'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&tr=http%3A%2F%2F1.0.0.1%3A80%2Fannounce',
    );
    const trackers = new URL(source.url).searchParams.getAll('tr');

    assert.deepEqual(trackers, ['http://1.0.0.1:80/announce']);
  });
});
