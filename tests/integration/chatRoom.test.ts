import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createTestServer, TestClient, type TestServer } from '../helpers/testServer.ts';

interface ChatMessage {
  id: number;
  userId: number;
  username: string;
  text: string;
  time: number;
  file?: { name: string; size: number };
}

describe('chat-room plugin', () => {
  let t: TestServer | null = null;

  afterEach(async () => {
    await t?.close();
    t = null;
  });

  async function mount(options: Parameters<typeof createTestServer>[0] = {}): Promise<TestServer> {
    t = await createTestServer(options);
    await t.services.plugins.importFolder(path.resolve('plugins/chat-room'));
    await t.services.plugins.setEnabled('chat-room', true);
    return t;
  }

  async function tokenFor(server: TestServer): Promise<string> {
    const slots = await (await server.client.request('/api/plugins/slots')).json() as Array<{ plugin: string; token: string; iframeUrl: string }>;
    const slot = slots.find((item) => item.plugin === 'chat-room');
    assert.ok(slot, 'chat-room slot must be registered');
    assert.equal(slot.iframeUrl, '/plugin-web/chat-room/ui/index.html');
    return slot.token;
  }

  it('sends with the session identity, returns the public message shape, and supports since polling', async () => {
    const server = await mount();
    const first = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello', userId: 999, username: 'mallory', sender: 'mallory' }),
    });
    assert.equal(first.status, 200, await first.clone().text());
    const message = await first.json() as ChatMessage;
    assert.equal(message.userId, server.user.id);
    assert.equal(message.username, server.user.username);
    assert.equal(message.text, 'hello');
    assert.equal(typeof message.time, 'number');

    const second = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'world' }),
    });
    const newer = await second.json() as ChatMessage;
    const since = await server.client.request(`/api/plugins/chat-room/messages?since=${message.time}`);
    assert.equal(since.status, 200);
    assert.deepEqual(await since.json(), [newer]);
  });

  it('keeps script markup as plain text and rejects empty, whitespace, control and oversized messages', async () => {
    const server = await mount();
    const script = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '<script>alert(1)</script>' }),
    });
    assert.equal(script.status, 200);
    assert.equal(((await script.json()) as ChatMessage).text, '<script>alert(1)</script>');
    for (const text of ['', '   ', 'line\nbreak', 'x'.repeat(501), 'a\u0000b']) {
      const response = await server.client.request('/api/plugins/chat-room/send', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
      });
      assert.equal(response.status, 400, JSON.stringify(text));
    }
  });

  it('accepts token-auth slot requests and resolves the sender on the server', async () => {
    const server = await mount();
    const token = await tokenFor(server);
    const external = new TestClient(server.client.baseUrl);
    const send = await external.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-auth-token': token },
      body: JSON.stringify({ text: 'from iframe', username: 'spoofed' }),
    });
    assert.equal(send.status, 200, await send.clone().text());
    const message = await send.json() as ChatMessage;
    assert.equal(message.userId, server.user.id);
    assert.equal(message.username, server.user.username);
    const list = await external.request('/api/plugins/chat-room/messages', { headers: { 'x-auth-token': token } });
    assert.equal(list.status, 200);
    assert.equal((await list.json() as ChatMessage[])[0]?.text, 'from iframe');
    const invalid = await external.request('/api/plugins/chat-room/messages', { headers: { 'x-auth-token': 'invalid-token-123456' } });
    assert.equal(invalid.status, 401);
    const preflight = await fetch(`${server.client.baseUrl}/api/plugins/chat-room/messages`, {
      method: 'OPTIONS',
      headers: { origin: 'null', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-auth-token' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  });

  it('persists messages to plugin storage across a plugin restart', async () => {
    const server = await mount();
    const sent = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'survives restart' }),
    });
    assert.equal(sent.status, 200, await sent.clone().text());
    const first = await sent.json() as ChatMessage;

    await server.services.plugins.setEnabled('chat-room', false);
    await server.services.plugins.setEnabled('chat-room', true);

    const list = await (await server.client.request('/api/plugins/chat-room/messages')).json() as ChatMessage[];
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], first);

    const afterRestart = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'after restart' }),
    });
    assert.equal(afterRestart.status, 200);
    const second = await afterRestart.json() as ChatMessage;
    assert.ok(second.id > first.id);
    assert.ok(second.time > first.time);
  });

  it('limits sends to 30 per minute per IP', async () => {
    const server = await mount();
    for (let i = 0; i < 30; i += 1) {
      const response = await server.client.request('/api/plugins/chat-room/send', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `message ${i}` }),
      });
      assert.equal(response.status, 200, `message ${i}`);
    }
    const limited = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'one too many' }),
    });
    assert.equal(limited.status, 429);
  });

  it('retains only the latest 200 messages and removes the entry/API when disabled', async () => {
    const server = await mount({ trustProxy: true });
    for (let i = 0; i < 201; i += 1) {
      const response = await server.client.request('/api/plugins/chat-room/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.${Math.floor(i / 30)}.1` },
        body: JSON.stringify({ text: `ring ${i}` }),
      });
      assert.equal(response.status, 200, `ring ${i}`);
    }
    const list = await (await server.client.request('/api/plugins/chat-room/messages')).json() as ChatMessage[];
    assert.equal(list.length, 200);
    assert.equal(list[0]?.text, 'ring 1');
    assert.equal(list.at(-1)?.text, 'ring 200');

    await server.services.plugins.setEnabled('chat-room', false);
    const slots = await (await server.client.request('/api/plugins/slots')).json() as Array<{ plugin: string }>;
    assert.equal(slots.some((item) => item.plugin === 'chat-room'), false);
    const token = 'disabled-token-1234567890';
    const disabled = await new TestClient(server.client.baseUrl).request('/api/plugins/chat-room/messages', { headers: { 'x-auth-token': token } });
    assert.equal(disabled.status, 404);
    const page = await server.client.request('/plugin-web/chat-room/ui/index.html');
    assert.equal(page.status, 200);
    assert.doesNotMatch(await page.text(), /\.innerHTML\s*=/);
  });

  it('shares a file from own drive and copies it into another user selected directory without leaking the path', async () => {
    const server = await mount();
    const upload = await server.client.upload('report.txt', Buffer.from('hello shared file'));
    assert.equal(upload.status, 201, await upload.clone().text());
    const config = await server.client.request('/api/plugins/chat-room/config');
    assert.equal((await config.json() as { maxAttachmentBytes: number }).maxAttachmentBytes, 104857600);
    const files = await server.client.request('/api/plugins/chat-room/files?path=');
    assert.equal(files.status, 200);
    const listing = await files.json() as { entries: Array<{ name: string; type: string; path: string }> };
    assert.ok(listing.entries.some((entry) => entry.name === 'report.txt' && entry.type === 'file'));

    const sent = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '', filePath: 'report.txt' }),
    });
    assert.equal(sent.status, 200, await sent.clone().text());
    const message = await sent.json() as ChatMessage;
    assert.deepEqual(message.file, { name: 'report.txt', size: 17 });

    await server.services.plugins.setEnabled('chat-room', false);
    await server.services.plugins.setEnabled('chat-room', true);
    const persisted = await (await server.client.request('/api/plugins/chat-room/messages')).json() as ChatMessage[];
    assert.deepEqual(persisted[0]?.file, message.file);

    const bob = await server.addUser('bob');
    const folder = await bob.client.request('/api/files/folder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '', name: 'received' }),
    });
    assert.equal(folder.status, 201, await folder.clone().text());
    const copy = await bob.client.request('/api/plugins/chat-room/copy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: message.id, targetDir: 'received' }),
    });
    assert.equal(copy.status, 200, await copy.clone().text());
    assert.equal((await copy.json() as { entry: { path: string } }).entry.path, 'received/report.txt');
    const download = await bob.client.request('/api/files/download?path=received%2Freport.txt');
    assert.equal(download.status, 200);
    assert.equal(await download.text(), 'hello shared file');

    const duplicate = await bob.client.request('/api/plugins/chat-room/copy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: message.id, targetDir: 'received' }),
    });
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json() as { code: string }).code, 'FILE_EXISTS');
  });

  it('enforces the admin attachment size limit and recipient quota when copying', async () => {
    const server = await mount();
    await server.services.plugins.setConfig('chat-room', { maxAttachmentBytes: 16 });
    const config = await server.client.request('/api/plugins/chat-room/config');
    assert.equal((await config.json() as { maxAttachmentBytes: number }).maxAttachmentBytes, 16);
    await server.client.upload('too-big.txt', Buffer.from('0123456789abcdefX'));
    const rejected = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'too big', filePath: 'too-big.txt' }),
    });
    assert.equal(rejected.status, 413);
    assert.equal((await rejected.json() as { code: string }).code, 'FILE_TOO_LARGE');

    await server.services.plugins.setConfig('chat-room', { maxAttachmentBytes: 1024 });
    await server.client.upload('fits.txt', Buffer.from('1234567890'));
    const sent = await server.client.request('/api/plugins/chat-room/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '', filePath: 'fits.txt' }),
    });
    assert.equal(sent.status, 200, await sent.clone().text());
    const message = await sent.json() as ChatMessage;
    const bob = await server.addUser('poor-bob', 5);
    const copy = await bob.client.request('/api/plugins/chat-room/copy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: message.id, targetDir: '' }),
    });
    assert.equal(copy.status, 413);
    assert.equal((await copy.json() as { code: string }).code, 'QUOTA_EXCEEDED');
    const listing = await bob.client.request('/api/files?path=');
    const entries = (await listing.json() as { entries: Array<{ name: string }> }).entries;
    assert.equal(entries.some((entry) => entry.name === 'fits.txt'), false);
  });
});
