import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  parseClamscanFileResults,
  parseClamscanOutput,
  type LocalScanner,
  type VirusTotalClient,
} from '../../src/core/services/scanService.ts';
import { DEFAULT_LOW_LEVEL_SECURITY } from '../../src/shared/lowLevelSecurity.ts';
import { createTestServer, type TestServer } from '../helpers/testServer.ts';
import { makeZip } from '../helpers/zip.ts';

const EICAR =
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const EICAR_HASH = createHash('sha256').update(EICAR).digest('hex');

async function waitForTask(t: TestServer, taskId: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await t.client.request(`/api/tasks/${taskId}`);
    assert.equal(response.status, 200);
    const task = (await response.json()) as {
      status: string;
      error: string | null;
      result: {
        directory?: boolean;
        clean?: number;
        infected?: number;
        skipped?: number;
        failed?: number;
        infectedFiles?: string[];
      } | null;
    };
    if (['clean', 'infected', 'skipped', 'failed'].includes(task.status)) return task;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('scan task timeout');
}

function apiScanner(infectedHashes: Set<string>): VirusTotalClient {
  return {
    async lookup(hash) {
      return { positives: infectedHashes.has(hash) ? 1 : 0, details: {} };
    },
  };
}

const localScanner: LocalScanner = {
  async scan(filePath) {
    const content = readFileSync(filePath).toString('utf8');
    return { infected: content.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') };
  },
};

describe('dual-mode scan + infected enforcement', () => {
  it('本地查杀超过大小上限时返回 skipped，不启动 ClamAV', async () => {
    t = await createTestServer({ scanEnabled: true, scanMode: 'local', localScanner });
    t.services.settings.set('scan.localMaxBytes', 8, null);
    await t.client.upload('too-large.bin', Buffer.alloc(9));
    const scan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'too-large.bin' }),
    });
    assert.equal(scan.status, 202);
    const { taskId } = (await scan.json()) as { taskId: string };
    const task = await waitForTask(t, taskId);
    assert.equal(task.status, 'skipped');
  });
  let t: TestServer | null = null;

  afterEach(async () => {
    await t?.close();
    t = null;
  });

  it('API 模式：EICAR 识别为 infected，下载/分享/解压被拦截', async () => {
    const zip = await makeZip({ 'safe.txt': 'archive content' });
    const zipHash = createHash('sha256').update(zip).digest('hex');
    t = await createTestServer({
      scanEnabled: true,
      scanMode: 'api',
      virusTotalClient: apiScanner(new Set([EICAR_HASH, zipHash])),
    });
    t.services.settings.set('scan.api_key', 'test-api-key', null);

    await t.client.upload('eicar.txt', Buffer.from(EICAR));
    const scan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'eicar.txt' }),
    });
    assert.equal(scan.status, 202);
    const { taskId } = (await scan.json()) as { taskId: string };
    const task = await waitForTask(t, taskId);
    assert.equal(task.status, 'infected');

    const download = await t.client.request('/api/files/download?path=eicar.txt');
    assert.equal(download.status, 403);
    assert.equal((await download.json() as { code: string }).code, 'FILE_INFECTED');

    const share = await t.client.request('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_path: 'eicar.txt', duration_seconds: 300 }),
    });
    assert.equal(share.status, 403);

    await t.client.upload('infected.zip', zip);
    const zipScan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'infected.zip' }),
    });
    const zipTaskId = (await zipScan.json() as { taskId: string }).taskId;
    assert.equal((await waitForTask(t, zipTaskId)).status, 'infected');

    const extract = await t.client.request('/api/files/extract', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_path: 'infected.zip', target_dir: '' }),
    });
    assert.equal(extract.status, 403);
    assert.equal((await extract.json() as { code: string }).code, 'FILE_INFECTED');
  });

  it('本地模式：EICAR 识别为 infected，干净文件为 clean', async () => {
    t = await createTestServer({
      scanEnabled: true,
      scanMode: 'local',
      localScanner,
    });
    t.services.settings.set('scan.local_path', 'C:\\FakeClamAV', null);

    await t.client.upload('eicar.txt', Buffer.from(EICAR));
    await t.client.upload('clean.txt', Buffer.from('clean content'));

    const infectedScan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'eicar.txt' }),
    });
    const infectedTask = await waitForTask(
      t,
      (await infectedScan.json() as { taskId: string }).taskId,
    );
    assert.equal(infectedTask.status, 'infected');
    assert.equal(
      (await t.client.request('/api/files/download?path=eicar.txt')).status,
      403,
    );

    const cleanScan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'clean.txt' }),
    });
    const cleanTask = await waitForTask(
      t,
      (await cleanScan.json() as { taskId: string }).taskId,
    );
    assert.equal(cleanTask.status, 'clean');
    assert.equal(
      (await t.client.request('/api/files/download?path=clean.txt')).status,
      200,
    );
  });

  it('解析 ClamAV 输出中的病毒名称', () => {
    assert.deepEqual(parseClamscanOutput(['C:/files/clean.txt: OK', 'C:/files/eicar.txt: Eicar-Test-Signature FOUND', ''].join('\n')), {
      infected: true,
      viruses: ['Eicar-Test-Signature'],
    });
    assert.deepEqual(parseClamscanOutput('C:/files/clean.txt: OK\n'), { infected: false, viruses: [] });
  });

  it('解析 ClamAV 逐文件结果', () => {
    assert.deepEqual(
      parseClamscanFileResults([
        'C:/batch/clean.txt: OK',
        'C:/batch/eicar.txt: Eicar-Test-Signature FOUND',
        '',
      ].join('\n')),
      [
        { path: 'C:/batch/clean.txt', infected: false, viruses: [] },
        { path: 'C:/batch/eicar.txt', infected: true, viruses: ['Eicar-Test-Signature'] },
      ],
    );
  });

  it('API 模式可递归查杀文件夹并逐文件写入结果', async () => {
    t = await createTestServer({
      scanEnabled: true,
      scanMode: 'api',
      virusTotalClient: apiScanner(new Set([EICAR_HASH])),
    });
    t.services.settings.set('scan.api_key', 'test-api-key', null);
    for (const body of [
      { path: '', name: 'batch' },
      { path: 'batch', name: 'nested' },
    ]) {
      const created = await t.client.request('/api/files/folder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(created.status, 201);
    }
    await t.client.upload('eicar.txt', Buffer.from(EICAR), { path: 'batch' });
    await t.client.upload('clean.txt', Buffer.from('clean content'), { path: 'batch/nested' });
    const scan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'batch' }),
    });
    assert.equal(scan.status, 202);
    const task = await waitForTask(t, (await scan.json() as { taskId: string }).taskId);
    assert.equal(task.status, 'infected');
    assert.equal(task.result?.directory, true);
    assert.equal(task.result?.clean, 1);
    assert.equal(task.result?.infected, 1);
    assert.equal(task.result?.failed, 0);
    assert.equal(task.result?.skipped, 0);
    assert.deepEqual(task.result?.infectedFiles, ['batch/eicar.txt']);
    assert.equal(
      (await t.client.request('/api/files/download?path=batch%2Feicar.txt')).status,
      403,
    );
    assert.equal(
      (await t.client.request('/api/files/download?path=batch%2Fnested%2Fclean.txt')).status,
      200,
    );
  });

  it('本地模式优先单次目录查杀并解析逐文件结果', async () => {
    let directoryCalls = 0;
    let fileCalls = 0;
    const directoryScanner: LocalScanner = {
      async scan() {
        fileCalls += 1;
        throw new Error('不应退化为逐文件扫描');
      },
      async scanDirectory(directoryPath) {
        directoryCalls += 1;
        const files = readdirSync(directoryPath, { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => {
            const absolute = path.join(directoryPath, entry.name);
            const infected = readFileSync(absolute, 'utf8').includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE');
            return {
              path: absolute,
              infected,
              viruses: infected ? ['Eicar-Test-Signature'] : [],
            };
          });
        return { infected: files.some((file) => file.infected), files };
      },
    };
    t = await createTestServer({
      scanEnabled: true,
      scanMode: 'local',
      localScanner: directoryScanner,
    });
    t.services.settings.set('scan.local_path', 'C:\\FakeClamAV', null);
    const created = await t.client.request('/api/files/folder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '', name: 'local-batch' }),
    });
    assert.equal(created.status, 201);
    await t.client.upload('eicar.txt', Buffer.from(EICAR), { path: 'local-batch' });
    await t.client.upload('clean.txt', Buffer.from('clean content'), { path: 'local-batch' });
    const scan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'local-batch' }),
    });
    assert.equal(scan.status, 202);
    const task = await waitForTask(t, (await scan.json() as { taskId: string }).taskId);
    assert.equal(task.status, 'infected');
    assert.equal(directoryCalls, 1);
    assert.equal(fileCalls, 0);
    assert.equal(task.result?.clean, 1);
    assert.equal(task.result?.infected, 1);
    assert.deepEqual(task.result?.infectedFiles, ['local-batch/eicar.txt']);
    assert.equal(
      (await t.client.request('/api/files/download?path=local-batch%2Feicar.txt')).status,
      403,
    );
    assert.equal(
      (await t.client.request('/api/files/download?path=local-batch%2Fclean.txt')).status,
      200,
    );

    const archive = await t.client.request('/api/files/folder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '', name: 'archive' }),
    });
    assert.equal(archive.status, 201);
    const moved = await t.client.request('/api/files/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['local-batch'], destination: 'archive' }),
    });
    assert.equal(moved.status, 200);
    assert.equal(
      (await t.client.request('/api/files/download?path=archive%2Flocal-batch%2Feicar.txt')).status,
      403,
    );
    assert.equal(
      (await t.client.request('/api/files/download?path=archive%2Flocal-batch%2Fclean.txt')).status,
      200,
    );

    const copied = await t.client.request('/api/files/copy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['archive/local-batch'], destination: '' }),
    });
    assert.equal(copied.status, 200);
    const duplicatedInfected = await t.client.request('/api/files/download?path=local-batch%2Feicar.txt');
    assert.equal(duplicatedInfected.status, 403);

    const renamed = await t.client.request('/api/files', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'local-batch', newName: 'renamed-batch' }),
    });
    assert.equal(renamed.status, 200);
    const renamedInfected = await t.client.request('/api/files/download?path=renamed-batch%2Feicar.txt');
    assert.equal(renamedInfected.status, 403);

    const recordsAfterRename = t.services.db
      .prepare('SELECT file_path FROM file_scans ORDER BY file_path')
      .all() as Array<{ file_path: string }>;
    assert.deepEqual(
      recordsAfterRename.map((row) => row.file_path),
      [
        'archive/local-batch/clean.txt',
        'archive/local-batch/eicar.txt',
        'renamed-batch/clean.txt',
        'renamed-batch/eicar.txt',
      ],
    );

    const removed = await t.client.request('/api/files', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['archive', 'renamed-batch'] }),
    });
    assert.equal(removed.status, 200);
    const remaining = t.services.db.prepare('SELECT COUNT(*) AS count FROM file_scans').get() as { count: number };
    assert.equal(remaining.count, 0);
  });

  it('文件夹查杀超过最大文件数时拒绝发起', async () => {
    t = await createTestServer({ scanEnabled: true, scanMode: 'api' });
    t.services.settings.set('scan.api_key', 'test-api-key', null);
    t.services.settings.set(
      'security.lowLevel',
      JSON.stringify({ ...DEFAULT_LOW_LEVEL_SECURITY, maxScanFolderFiles: 1 }),
      null,
    );
    const created = await t.client.request('/api/files/folder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '', name: 'too-many' }),
    });
    assert.equal(created.status, 201);
    await t.client.upload('one.txt', Buffer.from('one'), { path: 'too-many' });
    await t.client.upload('two.txt', Buffer.from('two'), { path: 'too-many' });
    const scan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'too-many' }),
    });
    assert.equal(scan.status, 400);
    assert.equal((await scan.json() as { code: string }).code, 'FILE_TOO_MANY_PATHS');
  });

  it('本地扫描器不支持目录扫描时回退到逐文件查杀', async () => {
    t = await createTestServer({
      scanEnabled: true,
      scanMode: 'local',
      localScanner,
    });
    t.services.settings.set('scan.local_path', 'C:\\FakeClamAV', null);
    const created = await t.client.request('/api/files/folder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '', name: 'fallback' }),
    });
    assert.equal(created.status, 201);
    await t.client.upload('eicar.txt', Buffer.from(EICAR), { path: 'fallback' });
    await t.client.upload('clean.txt', Buffer.from('clean content'), { path: 'fallback' });
    const scan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'fallback' }),
    });
    assert.equal(scan.status, 202);
    const task = await waitForTask(t, (await scan.json() as { taskId: string }).taskId);
    assert.equal(task.status, 'infected');
    assert.equal(task.result?.clean, 1);
    assert.equal(task.result?.infected, 1);
    assert.deepEqual(task.result?.infectedFiles, ['fallback/eicar.txt']);
  });

  it('文件夹内文件全部超过大小上限时标记为 skipped', async () => {
    let called = false;
    const neverCalledScanner: LocalScanner = {
      async scan() {
        called = true;
        throw new Error('不应扫描超大文件');
      },
      async scanDirectory() {
        called = true;
        throw new Error('不应调用目录扫描');
      },
    };
    t = await createTestServer({
      scanEnabled: true,
      scanMode: 'local',
      localScanner: neverCalledScanner,
    });
    t.services.settings.set('scan.local_path', 'C:\\FakeClamAV', null);
    t.services.settings.set('scan.localMaxBytes', 1, null);
    const created = await t.client.request('/api/files/folder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '', name: 'too-big' }),
    });
    assert.equal(created.status, 201);
    await t.client.upload('big.bin', Buffer.from('xx'), { path: 'too-big' });
    const scan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'too-big' }),
    });
    assert.equal(scan.status, 202);
    const task = await waitForTask(t, (await scan.json() as { taskId: string }).taskId);
    assert.equal(task.status, 'skipped');
    assert.equal(task.result?.skipped, 1);
    assert.equal(task.result?.clean, 0);
    assert.equal(called, false);
  });

  it('取消正在运行的本地查杀会中止扫描器并保持 cancelled 状态', async () => {
    let aborted = false;
    const slowScanner: LocalScanner = {
      scan(_filePath, _localPath, options) {
        return new Promise((_resolve, reject) => {
          const signal = options?.signal;
          if (signal === undefined) {
            reject(new Error('missing abort signal'));
            return;
          }
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('scanner aborted'));
          }, { once: true });
        });
      },
    };
    t = await createTestServer({ scanEnabled: true, scanMode: 'local', localScanner: slowScanner });
    t.services.settings.set('scan.local_path', 'C:\\FakeClamAV', null);
    await t.client.upload('slow.bin', Buffer.from('slow'));
    const scan = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'slow.bin' }),
    });
    assert.equal(scan.status, 202);
    const { taskId } = await scan.json() as { taskId: string };
    let status = 'queued';
    for (let attempt = 0; attempt < 100 && status === 'queued'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const task = await (await t.client.request(`/api/tasks/${taskId}`)).json() as { status: string };
      status = task.status;
    }
    assert.equal(status, 'scanning');
    const cancel = await t.client.request(`/api/tasks/${taskId}/cancel`, { method: 'POST' });
    assert.equal(cancel.status, 200);
    assert.equal((await cancel.json() as { status: string }).status, 'cancelled');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(aborted, true);
    const after = await (await t.client.request(`/api/tasks/${taskId}`)).json() as { status: string };
    assert.equal(after.status, 'cancelled');
  });

  it('总开关关闭时拒绝发起查杀', async () => {
    t = await createTestServer({ scanEnabled: false });
    await t.client.upload('clean.txt', Buffer.from('clean'));
    const response = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'clean.txt' }),
    });
    assert.equal(response.status, 403);
  });

  it('API 模式拒绝超过 32MB 的文件，不调用外部 API', async () => {
    let called = false;
    t = await createTestServer({
      scanEnabled: true,
      scanMode: 'api',
      quotaBytes: 64 * 1024 * 1024,
      virusTotalClient: {
        async lookup() {
          called = true;
          return { positives: 0 };
        },
      },
    });
    t.services.settings.set('scan.api_key', 'test-api-key', null);

    await t.client.upload('large.bin', Buffer.alloc(32 * 1024 * 1024 + 1, 1));
    const response = await t.client.request('/api/files/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'large.bin' }),
    });
    assert.equal(response.status, 413);
    assert.equal(called, false);
  });
});
