import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createTestServer, type TestServer } from '../helpers/testServer.ts';

const fixtures = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-mkv-fixtures-'));

function makeFixture(filename: string, videoCodec: 'libx264' | 'libx265'): Buffer {
  const target = path.join(fixtures, filename);
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=44100',
    '-t', '1', '-c:v', videoCodec, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', target,
  ];
  if (videoCodec === 'libx265') args.splice(args.length - 1, 0, '-x265-params', 'log-level=error');
  const result = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message || 'ffmpeg failed');
  return readFileSync(target);
}

describe('mkv-preview plugin', () => {
  let t: TestServer | null = null;
  const pluginRoot = path.join(os.tmpdir(), `cloudbox-plugin-mkv-${process.pid}-${Date.now()}`);

  afterEach(async () => {
    await t?.close();
    t = null;
    rmSync(pluginRoot, { recursive: true, force: true });
  });

  async function mount(server: TestServer): Promise<void> {
    await server.services.plugins.importFolder(path.resolve('plugins/mkv-preview'));
    server.services.plugins.setGrantedScopes('mkv-preview', ['file.preview']);
    await server.services.plugins.setEnabled('mkv-preview', true);
  }

  async function waitForPreview(server: TestServer, filePath: string): Promise<{ status?: string; ok?: boolean; code?: string; message?: string; transcoded?: boolean; streamUrl?: string }> {
    const prepare = await server.client.request(`/api/plugins/mkv-preview/prepare?path=${encodeURIComponent(filePath)}`);
    assert.equal(prepare.status, 202);
    const job = await prepare.json() as { jobId: string };
    assert.ok(job.jobId);
    for (let i = 0; i < 200; i += 1) {
      const status = await server.client.request(`/api/plugins/mkv-preview/status?jobId=${encodeURIComponent(job.jobId)}`);
      assert.equal(status.status, 200);
      const body = await status.json() as { status: string; ok?: boolean; code?: string; message?: string; transcoded?: boolean; streamUrl?: string };
      if (body.status === 'done' || body.status === 'error') return body;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('MKV preview job did not finish');
  }

  it('H.264/AAC MKV 生成可拖动 Range 的 MP4，并拒绝路径穿越', async () => {
    t = await createTestServer({ pluginRoot });
    await mount(t);
    const mapping = await (await t.client.request('/api/plugins/previewers')).json() as Record<string, string>;
    assert.equal(mapping['.mkv'], 'mkv-preview');
    const upload = await t.client.upload('sample.mkv', makeFixture('h264.mkv', 'libx264'));
    assert.equal(upload.status, 201);

    const preview = await t.client.request('/api/plugins/mkv-preview/preview?path=sample.mkv');
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await preview.text(), /MKV/);

    const body = await waitForPreview(t, 'sample.mkv');
    assert.equal(body.ok, true);
    assert.equal(body.transcoded, false);
    const streamUrl = body.streamUrl ?? '';
    assert.equal(streamUrl.startsWith('/api/plugins/mkv-preview/stream?token='), true);

    const full = await t.client.request(streamUrl);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.ok((await full.arrayBuffer()).byteLength > 0);

    const range = await t.client.request(streamUrl, { headers: { range: 'bytes=0-99' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range')?.startsWith('bytes 0-99/'), true);
    assert.equal((await range.arrayBuffer()).byteLength, 100);

    const traversal = await waitForPreview(t, '../sample.mkv');
    assert.equal(traversal.ok, false);
    assert.equal(traversal.code, 'PREPARE_FAILED');
  });

  it('默认开启转码后，H.265 MKV 可转成 H.264/AAC MP4', async () => {
    t = await createTestServer({ pluginRoot });
    await mount(t);
    const upload = await t.client.upload('hevc.mkv', makeFixture('h265.mkv', 'libx265'));
    assert.equal(upload.status, 201);
    const body = await waitForPreview(t, 'hevc.mkv');
    assert.equal(body.ok, true);
    assert.equal(body.transcoded, true);
    assert.equal((body.streamUrl ?? '').startsWith('/api/plugins/mkv-preview/stream?token='), true);
  });

  it('关闭转码时，H.265 MKV 明确提示浏览器不支持且不卡死', async () => {
    t = await createTestServer({ pluginRoot });
    await mount(t);
    writeFileSync(path.join(pluginRoot, '.storage', 'mkv-preview', 'config.json'), JSON.stringify({ allowTranscode: false }), 'utf8');
    const upload = await t.client.upload('hevc-no-transcode.mkv', makeFixture('h265-no-transcode.mkv', 'libx265'));
    assert.equal(upload.status, 201);
    const body = await waitForPreview(t, 'hevc-no-transcode.mkv');
    assert.equal(body.ok, false);
    assert.equal(body.code, 'UNSUPPORTED_CODEC');
    assert.match(body.message ?? '', /不支持/);
  });
});
