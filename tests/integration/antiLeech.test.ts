import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AntiLeechService,
  isPeerIdBlacklisted,
  parseIpFilter,
  parsePeerClient,
} from '../../src/core/services/antiLeechService.ts';

describe('anti-leech peer inspection', () => {
  it('parses common client peer IDs', () => {
    assert.equal(parsePeerClient('-qB4600-abcdefghijkl'), 'qBittorrent 4600');
    assert.equal(parsePeerClient('-TR3000-abcdefghijkl'), 'Transmission 3000');
    assert.equal(parsePeerClient('A2-1-37-0-abcdefgh'), 'aria2 1.37.0');
    assert.equal(parsePeerClient('unknown'), '未知客户端');
  });

  it('matches Thunder and QQ peer IDs without blocking normal clients', () => {
    assert.equal(isPeerIdBlacklisted('-XL0012-abcdefghijkl'), true);
    assert.equal(isPeerIdBlacklisted('-QQ0012-abcdefghijkl'), true);
    assert.equal(isPeerIdBlacklisted('-qB4600-abcdefghijkl'), false);
    assert.equal(isPeerIdBlacklisted('-TR3000-abcdefghijkl'), false);
  });

  it('parses ipfilter.dat ranges/CIDRs and checks addresses', async () => {
    const ranges = parseIpFilter([
      '# comment',
      '1.2.3.4 - 1.2.3.10 , 000 , sample',
      '10.0.0.0/8',
      '192.168.1.1',
    ].join('\n'));
    assert.equal(ranges.length, 3);
    const service = new AntiLeechService({ dataDir: mkdtempSync(path.join(os.tmpdir(), 'cloudbox-al-')) });
    assert.equal(service.isBlocked('1.2.3.7'), false);
    await service.importIpFilter('1.2.3.4 - 1.2.3.10 , 000 , sample');
    assert.equal(service.isBlocked('1.2.3.7'), true);
  });

  it('bans a sustained zero-download high-upload peer', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-al-'));
    const service = new AntiLeechService({ dataDir: root });
    await service.loadImported();
    const low = { downloadPeerBanUploadLimit: 64 * 1024, downloadPeerBanSeconds: 2 };
    const first = service.inspect('task-1', [{
      ip: '8.8.8.8', port: 6881, peerId: '-qB4600-abcdefghijkl',
      downloadSpeed: 0, uploadSpeed: 100 * 1024, seeder: false,
    }], { low, now: 1_000 });
    assert.equal(first.bans.length, 0);
    assert.equal(first.peers[0]?.blocked, false);
    const second = service.inspect('task-1', [{
      ip: '8.8.8.8', port: 6881, peerId: '-qB4600-abcdefghijkl',
      downloadSpeed: 0, uploadSpeed: 100 * 1024, seeder: false,
    }], { low, now: 4_000 });
    assert.equal(second.bans.length, 1);
    assert.equal(second.peers[0]?.blocked, true);
    assert.ok(service.getBlocklistRules().includes('8.8.8.8'));
    rmSync(root, { recursive: true, force: true });
  });

  it('does not ban a peer that is making progress', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-al-'));
    const service = new AntiLeechService({ dataDir: root });
    const low = { downloadPeerBanUploadLimit: 1, downloadPeerBanSeconds: 1 };
    const result = service.inspect('task-3', [{
      ip: '8.8.8.8', port: 1, progress: 0.42, downloadSpeed: 0, uploadSpeed: 999999, seeder: false,
    }], { low, now: 10_000 });
    assert.equal(result.bans.length, 0);
    rmSync(root, { recursive: true, force: true });
  });
  it('does not ban when anti-leech is disabled', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-al-'));
    const service = new AntiLeechService({ dataDir: root });
    const low = { downloadPeerBanUploadLimit: 1, downloadPeerBanSeconds: 1 };
    service.inspect('task-2', [{ ip: '8.8.8.8', port: 1, uploadSpeed: 999999 }], { low, enabled: false, now: 1_000 });
    const result = service.inspect('task-2', [{ ip: '8.8.8.8', port: 1, uploadSpeed: 999999 }], { low, enabled: false, now: 10_000 });
    assert.equal(result.bans.length, 0);
    rmSync(root, { recursive: true, force: true });
  });

  it('imports and replaces the ipfilter file atomically enough for startup', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-al-'));
    const service = new AntiLeechService({ dataDir: root });
    mkdirSync(path.join(root, 'downloads'), { recursive: true });
    writeFileSync(path.join(root, 'downloads', 'ipfilter-old.dat'), 'old');
    const info = await service.importIpFilter('192.0.2.0/24\n203.0.113.7\n');
    assert.equal(info.rules, 2);
    assert.equal(service.isBlocked('192.0.2.9'), true);
    assert.match(readFileSync(service.blocklistPath, 'utf8'), /192\.0\.2\.0\/24/);
    assert.equal(existsSync(path.join(root, 'downloads', 'ipfilter-old.dat')), false);
    rmSync(root, { recursive: true, force: true });
  });
});
