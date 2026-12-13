import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createTestServer, type TestServer } from '../helpers/testServer.ts';

describe('aria2-next download engine', () => {
  let t: TestServer;
  let origin: ReturnType<typeof createServer>;

  beforeEach(async () => {
    t = await createTestServer();
    t.services.settings.set('allow_user_download', true, null);
    t.services.settings.set('allow_user_bt', true, null);
    origin = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '5' });
      res.end('hello');
    });
    origin.listen(0, '127.0.0.1');
    await once(origin, 'listening');
    const downloader = t.services.downloader as unknown as {
      assertPublicHost(host: string): Promise<void>;
    };
    downloader.assertPublicHost = async () => {};
    const address = origin.address();
    if (address === null || typeof address === 'string') throw new Error('origin address');
    t.services.settings.set('download.antiLeech', true, null);
    (t as unknown as { originPort: number }).originPort = address.port;
  });

  afterEach(async () => {
    origin.close();
    await t.services.downloader.shutdown().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 200));
    await t.close();
  });

  it('starts the legacy engine for FTP compatibility', async () => {
    const downloader = t.services.downloader as unknown as {
      ensureEngine(kind: 'legacy' | 'next'): Promise<{ kind: string; port: number; secret: string }>;
      rpc(engine: unknown, method: string, params: unknown[]): Promise<unknown>;
    };
    const engine = await downloader.ensureEngine('legacy');
    assert.equal(engine.kind, 'legacy');
    const version = await downloader.rpc(engine, 'aria2.getVersion', []) as { version: string };
    assert.match(version.version, /1\.37\.0/);
    await t.services.downloader.shutdown();
  });
  it('coalesces concurrent read-only RPC calls', async () => {
    const downloader = t.services.downloader as unknown as {
      ensureEngine(kind: 'legacy' | 'next'): Promise<{ kind: string; port: number; secret: string }>;
      rpc(engine: unknown, method: string, params: unknown[]): Promise<unknown>;
    };
    const engine = await downloader.ensureEngine('next');
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]).includes('/jsonrpc')) calls += 1;
      return original(...args);
    }) as typeof fetch;
    try {
      const [first, second] = await Promise.all([
        downloader.rpc(engine, 'aria2.getGlobalStat', []),
        downloader.rpc(engine, 'aria2.getGlobalStat', []),
      ]);
      assert.ok(first);
      assert.ok(second);
      assert.equal(calls, 1);
    } finally {
      globalThis.fetch = original;
      await t.services.downloader.shutdown();
    }
  });
  it('loads the peer blocklist through the next RPC', async () => {
    const downloader = t.services.downloader as unknown as {
      ensureEngine(kind: 'legacy' | 'next'): Promise<unknown>;
      importPeerBlocklist(text: string): Promise<{ rules: number }>;
      peerBlocklistInfo(): { rules: number; imported: boolean };
    };
    await downloader.ensureEngine('next');
    const result = await downloader.importPeerBlocklist('1.2.3.4\n10.0.0.0/8\n');
    assert.equal(result.rules, 2);
    assert.equal(downloader.peerBlocklistInfo().imported, true);
    await t.services.downloader.shutdown();
  });
  it('downloads HTTP through the next engine', async () => {
    const port = (t as unknown as { originPort: number }).originPort;
    const result = await t.services.downloader.start(
      t.user,
      { url: `http://127.0.0.1:${port}/hello.txt`, targetPath: '', name: 'hello.txt' },
      { ip: '127.0.0.1', userAgent: 'test', requestId: 'next-engine-test' },
    );
    const deadline = Date.now() + 20_000;
    let task = t.services.tasks.getForUser(result.taskId, t.user.id);
    while (task && task.status !== 'completed' && task.status !== 'failed' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      task = t.services.tasks.getForUser(result.taskId, t.user.id);
    }
    assert.ok(task);
    assert.equal(task.status, 'completed', task.error ?? '');
    assert.deepEqual((task.result as { files?: string[] } | undefined)?.files, ['hello.txt']);
  });

  it('reattaches a paused legacy BT task without deleting its temp data', async () => {
    const task = t.services.tasks.create(t.user.id, 'download', 'paused', {
      url: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567',
      targetDir: '离线下载/迁移测试',
      name: 'magnet-MIGRATE',
      kind: 'bt',
      displayName: 'magnet-MIGRATE',
    });
    const shortId = task.id.replace(/-/g, '').slice(0, 12);
    const tempDir = path.join(t.tempDir, 'downloads', shortId);
    mkdirSync(tempDir, { recursive: true });
    t.services.tasks.update(task.id, { residualPaths: [`downloads/${shortId}`] });
    const downloader = t.services.downloader as unknown as {
      recoverLegacyPausedTasks(): Promise<void>;
      controllers: Map<string, unknown>;
    };
    await downloader.recoverLegacyPausedTasks();
    assert.equal(t.services.tasks.getForUser(task.id, t.user.id)?.status, 'paused');
    assert.equal(downloader.controllers.has(task.id), true);
    await t.services.downloader.shutdown();
  });
});
