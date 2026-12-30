import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createTestServer, type TestServer } from '../helpers/testServer.ts';

function basic(username: string, token: string): string {
  return `Basic ${Buffer.from(`${username}:${token}`, 'utf8').toString('base64')}`;
}

describe('WebDAV server', () => {
  let t: TestServer | null = null;

  afterEach(async () => {
    await t?.close();
    t = null;
  });

  async function prepare(options: Parameters<typeof createTestServer>[0] = {}): Promise<{ server: TestServer; token: string }> {
    t = await createTestServer(options);
    t.services.settings.set('allow_user_webdav', true, null);
    const enabled = await t.client.request('/api/webdav/enable', { method: 'POST' });
    assert.equal(enabled.status, 200, await enabled.clone().text());
    const status = await enabled.json() as { token: string; url: string; username: string };
    assert.ok(status.token);
    assert.ok(status.url.endsWith('/webdav/'));
    return { server: t, token: status.token };
  }

  async function dav(server: TestServer, token: string, method: string, pathname: string, init: RequestInit = {}, username = server.user.username): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('authorization', basic(username, token));
    return fetch(`${server.client.baseUrl}/webdav${pathname}`, { ...init, method, headers });
  }

  it('supports OPTIONS, PROPFIND, MKCOL, PUT, GET Range, MOVE, COPY and DELETE', async () => {
    const { server, token } = await prepare();
    const options = await dav(server, token, 'OPTIONS', '/');
    assert.equal(options.status, 200);
    assert.match(options.headers.get('dav') ?? '', /1/);
    assert.match(options.headers.get('allow') ?? '', /PROPFIND/);

    const mkcol = await dav(server, token, 'MKCOL', '/Documents');
    assert.equal(mkcol.status, 201);
    const put = await dav(server, token, 'PUT', '/Documents/a.txt', { body: 'hello webdav' });
    assert.equal(put.status, 201, await put.clone().text());

    const propfind = await dav(server, token, 'PROPFIND', '/Documents/', { headers: { depth: '1' } });
    assert.equal(propfind.status, 207);
    assert.match(propfind.headers.get('content-type') ?? '', /application\/xml/);
    const xml = await propfind.text();
    assert.match(xml, /<D:multistatus/);
    assert.match(xml, /<D:href>\/webdav\/Documents\/<\/D:href>/);
    assert.match(xml, /<D:href>\/webdav\/Documents\/a\.txt<\/D:href>/);
    assert.match(xml, /<D:getcontentlength>12<\/D:getcontentlength>/);
    assert.match(xml, /<D:quota-used-bytes>12<\/D:quota-used-bytes>/);
    assert.match(xml, /<D:quota-available-bytes>2097140<\/D:quota-available-bytes>/);

    const list = await server.client.request('/api/files?path=Documents');
    assert.equal(list.status, 200);
    assert.match(JSON.stringify(await list.json()), /a\.txt/);

    const get = await dav(server, token, 'GET', '/Documents/a.txt');
    assert.equal(get.status, 200);
    assert.equal(await get.text(), 'hello webdav');
    const range = await dav(server, token, 'GET', '/Documents/a.txt', { headers: { range: 'bytes=0-4' } });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), 'hello');

    const move = await dav(server, token, 'MOVE', '/Documents/a.txt', { headers: { destination: '/webdav/Documents/b.txt' } });
    assert.equal(move.status, 201, await move.clone().text());
    const moved = await dav(server, token, 'GET', '/Documents/b.txt');
    assert.equal(moved.status, 200);
    const copy = await dav(server, token, 'COPY', '/Documents/b.txt', { headers: { destination: '/webdav/Documents/c.txt' } });
    assert.equal(copy.status, 201, await copy.clone().text());
    assert.equal(await (await dav(server, token, 'GET', '/Documents/c.txt')).text(), 'hello webdav');
    const deleted = await dav(server, token, 'DELETE', '/Documents/c.txt');
    assert.equal(deleted.status, 204);
    assert.equal((await dav(server, token, 'GET', '/Documents/c.txt')).status, 404);

    const actions = server.services.audit.list({ limit: 100 }).map((entry) => entry.action);
    for (const action of ['file.mkdir', 'file.upload', 'file.move', 'file.copy', 'file.delete']) {
      assert.ok(actions.includes(action), `missing audit action ${action}`);
    }
  });

  it('rejects traversal, invalid absolute/UNC paths, bad credentials and disabled WebDAV', async () => {
    const { server, token } = await prepare();
    for (const pathname of ['/..%2fsecret', '/C:%5cWindows%5cwin.ini', '//server/share']) {
      const response = await dav(server, token, 'PROPFIND', pathname);
      assert.ok([400, 403].includes(response.status), `${pathname} -> ${response.status}`);
    }
    const denied = server.services.audit.list({ limit: 100 }).find((entry) => entry.action === 'webdav.request' && entry.result === 'denied');
    assert.ok(denied);

    const wrong = await fetch(`${server.client.baseUrl}/webdav/`, { method: 'PROPFIND', headers: { authorization: basic(server.user.username, 'wrong-token') } });
    assert.equal(wrong.status, 401);
    assert.match(wrong.headers.get('www-authenticate') ?? '', /Basic/);
    const missing = await fetch(`${server.client.baseUrl}/webdav/`, { method: 'PROPFIND' });
    assert.equal(missing.status, 401);

    await server.client.request('/api/webdav/disable', { method: 'POST' });
    const disabled = await dav(server, token, 'PROPFIND', '/');
    assert.equal(disabled.status, 403);
  });

  it('isolates users and enforces the existing quota on PUT', async () => {
    const { server, token } = await prepare({ quotaBytes: 100 });
    const putTooLarge = await dav(server, token, 'PUT', '/too-large.bin', { body: Buffer.alloc(101) });
    assert.equal(putTooLarge.status, 413);
    const notCreated = await dav(server, token, 'PROPFIND', '/too-large.bin');
    assert.equal(notCreated.status, 404);

    const bob = await server.addUser('bob', 1024);
    await dav(server, token, 'PUT', '/alice.txt', { body: 'alice' });
    const bobEnable = await bob.client.request('/api/webdav/enable', { method: 'POST' });
    assert.equal(bobEnable.status, 200);
    const bobToken = (await bobEnable.json() as { token: string }).token;
    const bobRoot = await dav(server, bobToken, 'PROPFIND', '/', { headers: { depth: '1' } }, 'bob');
    assert.equal(bobRoot.status, 207);
    assert.doesNotMatch(await bobRoot.text(), /alice\.txt/);

    const bobDelete = await dav(server, bobToken, 'DELETE', '/alice.txt', {}, 'bob');
    assert.equal(bobDelete.status, 404);
    const aliceStill = await dav(server, token, 'GET', '/alice.txt');
    assert.equal(aliceStill.status, 200);
  });

  it('returns 501 for LOCK/UNLOCK and hides management when the global feature is off', async () => {
    const { server, token } = await prepare();
    assert.equal((await dav(server, token, 'LOCK', '/x')).status, 501);
    assert.equal((await dav(server, token, 'UNLOCK', '/x')).status, 501);
    const status = await (await server.client.request('/api/webdav/status')).json() as { available: boolean; enabled: boolean };
    assert.equal(status.available, true);
    assert.equal(status.enabled, true);

    server.services.settings.set('allow_user_webdav', false, null);
    const afterOff = await server.client.request('/api/webdav/status');
    assert.equal(afterOff.status, 200);
    assert.equal(((await afterOff.json()) as { available: boolean }).available, false);
    const authOff = await dav(server, token, 'PROPFIND', '/');
    assert.equal(authOff.status, 403);
  });

  it('omits RFC 4331 quota properties for unlimited users', async () => {
    const { server, token } = await prepare({ quotaBytes: null });
    const propfind = await dav(server, token, 'PROPFIND', '/', { headers: { depth: '0' } });
    assert.equal(propfind.status, 207);
    const xml = await propfind.text();
    assert.doesNotMatch(xml, /quota-used-bytes|quota-available-bytes/);
  });

  it('expires WebDAV tokens after the configured hours and allows unlimited TTL', async () => {
    let now = Date.now();
    t = await createTestServer({ now: () => now });
    t.services.settings.set('allow_user_webdav', true, null);
    t.services.settings.set('security.lowLevel', JSON.stringify({
      ...t.services.settings.getLowLevel(),
      webdavTokenTtlHours: 1,
    }), null);
    const enabled = await t.client.request('/api/webdav/enable', { method: 'POST' });
    const token = (await enabled.json() as { token: string }).token;
    assert.equal((await dav(t, token, 'PROPFIND', '/')).status, 207);
    now += 60 * 60_000 + 1;
    assert.equal((await dav(t, token, 'PROPFIND', '/')).status, 401);
    const expiredStatus = await (await t.client.request('/api/webdav/status')).json() as { enabled: boolean; token: string | null };
    assert.equal(expiredStatus.enabled, false);
    assert.equal(expiredStatus.token, null);

    t.services.settings.set('security.lowLevel', JSON.stringify({
      ...t.services.settings.getLowLevel(),
      webdavTokenTtlHours: 0,
    }), null);
    const reenabled = await (await t.client.request('/api/webdav/enable', { method: 'POST' })).json() as { token: string; expiresAt: number | null };
    assert.ok(reenabled.token);
    assert.equal(reenabled.expiresAt, null);
    now += 10_000 * 60 * 60_000;
    assert.equal((await dav(t, reenabled.token, 'PROPFIND', '/')).status, 207);
  });
});
