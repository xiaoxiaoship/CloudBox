import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { closeDatabase, openDatabase, type Db } from '../../src/core/db/connection.ts';
import { migrate } from '../../src/core/db/migrator.ts';
import { TrafficRepository } from '../../src/core/db/repositories/trafficRepo.ts';
import {
  averageCpuFrequencyMHz,
  TrafficService,
  isInternalAddress,
  localHourStart,
} from '../../src/core/services/trafficService.ts';
import { clearResourceCache } from '../../src/core/services/cacheCleanupService.ts';
import { parseTypeperfLine } from '../../src/core/services/diskMetrics.ts';
import { getTrafficSnapshot, resetTraffic } from '../../src/core/services/trafficLive.ts';
import { createTestServer, type TestServer } from '../helpers/testServer.ts';
import { isShareTrafficPath } from '../../src/server/app.ts';

describe('persistent daily traffic', () => {
  let db: Db | null = null;
  let service: TrafficService | null = null;
  let server: TestServer | null = null;

  afterEach(async () => {
    service?.dispose();
    service = null;
    if (db) closeDatabase(db);
    db = null;
    await server?.close();
    server = null;
  });

  it('accumulates upload/download bytes into local hourly buckets and flushes to SQLite', () => {
    db = openDatabase({ file: ':memory:' });
    migrate(db);
    let now = new Date(2026, 11, 17, 10, 15).getTime();
    const repo = new TrafficRepository(db);
    service = new TrafficService({ repo, now: () => now, flushIntervalMs: 60_000 });
    service.recordUpload(100);
    service.recordDownload(250);
    now = new Date(2026, 11, 17, 11, 5).getTime();
    service.recordUpload(50);
    assert.equal(service.flush(), 2);

    const daily = service.getDaily('2026-12-17');
    assert.equal(daily.date, '2026-12-17');
    assert.equal(daily.uploadedBytes, 150);
    assert.equal(daily.downloadedBytes, 250);
    assert.equal(daily.totalBytes, 400);
    assert.equal(daily.hours.length, 24);
    assert.equal(daily.hours[10]?.uploadedBytes, 100);
    assert.equal(daily.hours[10]?.downloadedBytes, 250);
    assert.equal(daily.hours[11]?.uploadedBytes, 50);
    assert.equal(daily.internalBytes, 0);
    assert.equal(daily.publicBytes, 400);

    // A fresh service sees the stored data after a restart.
    service.dispose();
    service = new TrafficService({ repo, now: () => now, flushIntervalMs: 60_000 });
    assert.equal(service.getDaily('2026-12-17').totalBytes, 400);
  });

  it('separates dates and prunes rows older than the log retention window', () => {
    db = openDatabase({ file: ':memory:' });
    migrate(db);
    const now = new Date(2026, 11, 17, 12).getTime();
    const repo = new TrafficRepository(db);
    repo.addDeltas([
      { hourStart: localHourStart(now), uploadedBytes: 10, downloadedBytes: 20, internalUploadedBytes: 0, internalDownloadedBytes: 0, shareUploadedBytes: 0, shareDownloadedBytes: 0, frpUploadedBytes: 0, frpDownloadedBytes: 0, pluginUploadedBytes: 0, pluginDownloadedBytes: 0, pluginInternalUploadedBytes: 0, pluginInternalDownloadedBytes: 0 },
      { hourStart: localHourStart(now) - 31 * 24 * 60 * 60_000, uploadedBytes: 30, downloadedBytes: 40, internalUploadedBytes: 0, internalDownloadedBytes: 0, shareUploadedBytes: 0, shareDownloadedBytes: 0, frpUploadedBytes: 0, frpDownloadedBytes: 0, pluginUploadedBytes: 0, pluginDownloadedBytes: 0, pluginInternalUploadedBytes: 0, pluginInternalDownloadedBytes: 0 },
    ], now);
    service = new TrafficService({ repo, now: () => now, flushIntervalMs: 60_000 });
    const day = service.getDaily('2026-12-17');
    assert.equal(day.totalBytes, 30);
    assert.equal(service.pruneBefore(now - 30 * 24 * 60 * 60_000), 1);
    assert.equal(service.getDaily('2026-12-17').totalBytes, 30);
    assert.throws(() => service!.getDaily('2026-02-30'), /日期不合法/);
    assert.throws(() => service!.getDaily('../../etc'), /日期格式/);
  });

  it('keeps offline downloader deltas in both live counters and persisted daily buckets', () => {
    db = openDatabase({ file: ':memory:' });
    migrate(db);
    resetTraffic();
    const now = new Date(2026, 11, 17, 15).getTime();
    service = new TrafficService({ repo: new TrafficRepository(db), now: () => now, flushIntervalMs: 60_000 });
    service.recordDownloaderDownload(500);
    service.recordDownloaderUpload(120);
    const live = getTrafficSnapshot();
    assert.equal(live.downloadedBytes, 500);
    assert.equal(live.uploadedBytes, 120);
    service.flush();
    const day = service.getDaily('2026-12-17');
    assert.equal(day.downloadedBytes, 500);
    assert.equal(day.uploadedBytes, 120);
    assert.equal(day.internalBytes, 0);
    resetTraffic();
  });

  it('records plugin-reported external traffic in live and daily totals', () => {
    db = openDatabase({ file: ':memory:' });
    migrate(db);
    resetTraffic();
    const now = new Date(2026, 11, 17, 16).getTime();
    service = new TrafficService({ repo: new TrafficRepository(db), now: () => now, flushIntervalMs: 60_000 });
    assert.deepEqual(service.reportPluginTraffic(700, 900), { uploadedBytes: 700, downloadedBytes: 900 });
    assert.deepEqual(getTrafficSnapshot(), { uploadedBytes: 700, downloadedBytes: 900 });
    service.flush();
    assert.equal(service.getDaily('2026-12-17').totalBytes, 1600);
    const day = service.getDaily('2026-12-17');
    assert.equal(day.pluginBytes, 1600);
    assert.equal(day.pluginInternalBytes, 0);
    assert.equal(day.pluginPublicBytes, 1600);
    assert.equal(day.mainPublicBytes, 0);
    assert.equal(day.cumulative.pluginBytes, 1600);
    assert.deepEqual(service.reportPluginTraffic(-1, Number.NaN), { uploadedBytes: 0, downloadedBytes: 0 });
    resetTraffic();
  });

  it('separates plugin/host traffic in private and public network buckets', () => {
    db = openDatabase({ file: ':memory:' });
    migrate(db);
    resetTraffic();
    const now = new Date(2026, 11, 17, 16, 30).getTime();
    service = new TrafficService({ repo: new TrafficRepository(db), now: () => now, flushIntervalMs: 60_000 });
    service.recordUpload(100, '192.168.3.68');
    service.recordDownload(40, '8.8.8.8');
    assert.deepEqual(service.reportPluginTraffic(700, 900, 300, 200), { uploadedBytes: 700, downloadedBytes: 900 });
    service.flush();

    const day = service.getDaily('2026-12-17');
    assert.equal(day.totalBytes, 1740);
    assert.equal(day.internalBytes, 600);
    assert.equal(day.publicBytes, 1140);
    assert.equal(day.pluginUploadedBytes, 700);
    assert.equal(day.pluginDownloadedBytes, 900);
    assert.equal(day.pluginBytes, 1600);
    assert.equal(day.pluginInternalBytes, 500);
    assert.equal(day.pluginPublicBytes, 1100);
    assert.equal(day.mainInternalBytes, 100);
    assert.equal(day.mainPublicBytes, 40);
    assert.equal(day.cumulative.pluginBytes, 1600);
    assert.equal(day.cumulative.pluginInternalBytes, 500);
    assert.equal(day.cumulative.pluginPublicBytes, 1100);
    assert.equal(day.cumulative.mainInternalBytes, 100);
    assert.equal(day.cumulative.mainPublicBytes, 40);
    assert.equal(day.hours[16]?.internalBytes, 600);
    assert.equal(day.hours[16]?.totalBytes, 1740);
    assert.deepEqual(getTrafficSnapshot(), { uploadedBytes: 800, downloadedBytes: 940 });
    resetTraffic();
  });

  it('classifies private IPs and persists internal/public traffic separately', () => {
    for (const ip of ['192.168.3.68', '10.1.2.3', '172.20.1.1', '127.0.0.1', '::1', '::ffff:192.168.3.68', 'fd12::1', 'fe80::1']) {
      assert.equal(isInternalAddress(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', 'invalid']) {
      assert.equal(isInternalAddress(ip), false, ip);
    }
    db = openDatabase({ file: ':memory:' });
    migrate(db);
    resetTraffic();
    const now = new Date(2026, 11, 17, 17).getTime();
    service = new TrafficService({ repo: new TrafficRepository(db), now: () => now, flushIntervalMs: 60_000 });
    service.recordUpload(100, '192.168.3.68');
    service.recordDownload(40, '8.8.8.8');
    const live = getTrafficSnapshot();
    assert.equal(live.uploadedBytes, 100);
    assert.equal(live.downloadedBytes, 40);
    service.flush();
    const day = service.getDaily('2026-12-17');
    assert.equal(day.totalBytes, 140);
    assert.equal(day.internalBytes, 100);
    assert.equal(day.publicBytes, 40);
    assert.equal(day.hours[17]?.internalBytes, 100);
    resetTraffic();
  });

  it('tracks sharing and FRP dimensions independently and returns cumulative totals', () => {
    db = openDatabase({ file: ':memory:' });
    migrate(db);
    resetTraffic();
    const now = new Date(2026, 11, 17, 18).getTime();
    service = new TrafficService({ repo: new TrafficRepository(db), now: () => now, flushIntervalMs: 60_000 });
    service.recordUpload(100, '8.8.8.8', { share: true, frp: true });
    service.recordDownload(40, '192.168.3.68', { share: true });
    service.recordDownload(7, '8.8.8.8', { frp: true });
    service.flush();
    const day = service.getDaily('2026-12-17');
    assert.equal(day.shareBytes, 140);
    assert.equal(day.shareUploadedBytes, 100);
    assert.equal(day.shareDownloadedBytes, 40);
    assert.equal(day.frpBytes, 107);
    assert.equal(day.frpUploadedBytes, 100);
    assert.equal(day.frpDownloadedBytes, 7);
    assert.equal(day.cumulative.totalBytes, 147);
    assert.equal(day.cumulative.internalBytes, 40);
    assert.equal(day.cumulative.publicBytes, 107);
    assert.equal(day.cumulative.shareBytes, 140);
    assert.equal(day.cumulative.frpBytes, 107);
    resetTraffic();
  });

  it('classifies direct shares, guest access, and WebDAV as sharing traffic only', () => {
    for (const pathname of [
      '/api/public/s/token',
      '/api/public/guest/token',
      '/api/public/guest/token/files',
      '/api/public/guest/token/download',
      '/guest/token',
      '/guest/token/',
      '/webdav',
      '/webdav/',
      '/webdav/files/readme.txt',
    ]) {
      assert.equal(isShareTrafficPath(pathname), true, pathname);
    }
    for (const pathname of [
      '/api/public/s',
      '/api/shares',
      '/api/guest',
      '/api/webdav',
      '/guestbook',
      '/webdav-admin',
      '/api/files/download',
      '/assets/app.js',
    ]) {
      assert.equal(isShareTrafficPath(pathname), false, pathname);
    }
  });

  it('keeps bounded in-memory traffic and CPU/RAM histories independent of admin polling', () => {
    db = openDatabase({ file: ':memory:' });
    migrate(db);
    resetTraffic();
    let now = new Date(2026, 11, 17, 16).getTime();
    service = new TrafficService({ repo: new TrafficRepository(db), now: () => now, flushIntervalMs: 60_000 });
    service.recordUpload(100, '192.168.3.68');
    now += 1_000;
    service.sampleRuntime();
    const traffic = service.getTrafficRateHistory();
    assert.equal(traffic.at(-1)?.uploadedBytesPerSecond, 100);
    assert.equal(service.getResourceHistory().length, 2);
    assert.ok(service.getResourceHistory().at(-1)?.memoryTotalBytes);
    assert.equal(typeof service.getResourceHistory().at(-1)?.cpuFrequencyMHz, 'number');
    for (let i = 0; i < 130; i += 1) {
      now += 1_000;
      service.sampleRuntime();
    }
    assert.ok(service.getTrafficRateHistory().length <= 121);
    assert.ok(service.getResourceHistory().length <= 61);
    service.resetTrafficRateHistory();
    assert.equal(service.getTrafficRateHistory().length, 1);
    resetTraffic();
  });

  it('averages valid CPU core speeds and treats unknown values as unavailable', () => {
    assert.equal(averageCpuFrequencyMHz([]), 0);
    assert.equal(averageCpuFrequencyMHz([{ speed: 0 }, { speed: Number.NaN }, { speed: -1 }]), 0);
    assert.equal(averageCpuFrequencyMHz([{ speed: 0 }, { speed: 3400 }, { speed: 3600 }]), 3500);
    assert.equal(averageCpuFrequencyMHz([{ speed: 3401.24 }, { speed: 3600 }]), 3500.6);
  });

  it('parses typeperf disk read/write/activity CSV samples', () => {
    assert.deepEqual(
      parseTypeperfLine('"12/24/2026 22:52:09.082","0.000000","45168.229500","100.195517"'),
      { readBytesPerSecond: 0, writeBytesPerSecond: 45168.2295, activityPercent: 100 },
    );
    assert.equal(parseTypeperfLine('"(PDH-CSV 4.0)","\\host\\counter"'), null);
    assert.equal(parseTypeperfLine('not csv'), null);
  });

  it('keeps daily traffic permanently by default and prunes only when retention days are configured', async () => {
    const test = await createTestServer();
    try {
      const repo = new TrafficRepository(test.services.db);
      const now = Date.now();
      repo.addDeltas([{
        hourStart: localHourStart(now - 2 * 24 * 60 * 60_000),
        uploadedBytes: 10,
        downloadedBytes: 20,
        internalUploadedBytes: 0,
        internalDownloadedBytes: 0,
        shareUploadedBytes: 0,
        shareDownloadedBytes: 0,
        frpUploadedBytes: 0,
        frpDownloadedBytes: 0,
        pluginUploadedBytes: 0,
        pluginDownloadedBytes: 0,
        pluginInternalUploadedBytes: 0,
        pluginInternalDownloadedBytes: 0,
      }], now);
      const defaultCleanup = await clearResourceCache(test.services);
      assert.equal(defaultCleanup.removedTrafficRows, 0);
      test.services.settings.set('security.lowLevel', JSON.stringify({
        ...test.services.settings.getLowLevel(),
        trafficRetentionDays: 1,
      }), null);
      const configuredCleanup = await clearResourceCache(test.services);
      assert.equal(configuredCleanup.removedTrafficRows, 1);
    } finally {
      await test.close();
    }
  });

  it('uses configurable audit retention with a 30-day default and supports permanent retention', async () => {
    const test = await createTestServer();
    try {
      const db = test.services.db;
      const oldId = test.services.audit.record({ actorType: 'system', action: 'test.retention.old', result: 'success' });
      const recentId = test.services.audit.record({ actorType: 'system', action: 'test.retention.recent', result: 'success' });
      db.prepare('UPDATE audit_logs SET ts=? WHERE id=?').run(Date.now() - 31 * 24 * 60 * 60_000, oldId);
      db.prepare('UPDATE audit_logs SET ts=? WHERE id=?').run(Date.now() - 29 * 24 * 60 * 60_000, recentId);
      await clearResourceCache(test.services);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE id=?').get(oldId) as { n: number }).n, 0);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE id=?').get(recentId) as { n: number }).n, 1);

      test.services.settings.set('security.lowLevel', JSON.stringify({
        ...test.services.settings.getLowLevel(),
        auditRetentionDays: 0,
      }), null);
      const keepId = test.services.audit.record({ actorType: 'system', action: 'test.retention.keep', result: 'success' });
      db.prepare('UPDATE audit_logs SET ts=? WHERE id=?').run(Date.now() - 400 * 24 * 60 * 60_000, keepId);
      await clearResourceCache(test.services);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE id=?').get(keepId) as { n: number }).n, 1);
    } finally {
      await test.close();
    }
  });

  it('counts real HTTP response and request body bytes in the daily service', async () => {
    server = await createTestServer();
    const upload = await server.client.upload('traffic.txt', Buffer.from('hello traffic'));
    assert.equal(upload.status, 201);
    server.services.traffic.flush();
    const daily = server.services.traffic.getDaily();
    assert.equal(daily.date, new Date().toLocaleDateString('en-CA'));
    assert.ok(daily.uploadedBytes > 0 || daily.downloadedBytes > 0);
    assert.equal(daily.hours.length, 24);
    assert.equal(daily.uploadedBytes, daily.hours.reduce((sum, hour) => sum + hour.uploadedBytes, 0));
  });

  it('requires traffic.report scope before a plugin can report external traffic', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-traffic-plugin-'));
    writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({
      name: 'traffic-demo', version: '1.0.0', scopes: ['traffic.report'],
    }));
    writeFileSync(path.join(directory, 'index.js'), [
      'module.exports = async function (ctx) {',
      '  const router = ctx.createRouter();',
      '  router.get("/report", async () => ({ status: 200, body: await ctx.traffic.report({ uploadedBytes: 11, downloadedBytes: 22 }) }));',
      '  router.get("/internal", async () => ({ status: 200, body: await ctx.traffic.report({ uploadedBytes: 100, downloadedBytes: 200, internalUploadedBytes: 30, internalDownloadedBytes: 50 }) }));',
      '  router.get("/bad-internal", async () => ({ status: 200, body: await ctx.traffic.report({ uploadedBytes: 10, downloadedBytes: 20, internalUploadedBytes: 11 }) }));',
      '  ctx.registerRouter("", router);',
      '};',
    ].join('\n'));
    try {
      server = await createTestServer();
      await server.services.plugins.importFolder(directory);
      await server.services.plugins.setEnabled('traffic-demo', true);
      const denied = await server.client.request('/api/plugins/traffic-demo/report');
      assert.equal(denied.status, 500);
      server.services.plugins.setGrantedScopes('traffic-demo', ['traffic.report']);
      const allowed = await server.client.request('/api/plugins/traffic-demo/report');
      assert.equal(allowed.status, 200);
      assert.deepEqual(await allowed.json(), { uploadedBytes: 11, downloadedBytes: 22 });
      const internal = await server.client.request('/api/plugins/traffic-demo/internal');
      assert.equal(internal.status, 200);
      assert.deepEqual(await internal.json(), { uploadedBytes: 100, downloadedBytes: 200 });
      const invalid = await server.client.request('/api/plugins/traffic-demo/bad-internal');
      assert.equal(invalid.status, 500);
      server.services.traffic.flush();
      const daily = server.services.traffic.getDaily();
      assert.equal(daily.pluginBytes, 333);
      assert.equal(daily.pluginInternalBytes, 80);
      assert.equal(daily.pluginPublicBytes, 253);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('exposes overview traffic and resource data through ctx.system.getOverview', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'cloudbox-overview-plugin-'));
    writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({
      name: 'overview-demo', version: '1.0.0', scopes: [],
    }));
    writeFileSync(path.join(directory, 'index.js'), [
      'module.exports = async function (ctx) {',
      '  const router = ctx.createRouter();',
      '  router.get("/overview", async (req) => ({ status: 200, body: await ctx.system.getOverview({ date: req.query.date }) }));',
      '  ctx.registerRouter("", router);',
      '};',
    ].join('\n'));
    try {
      server = await createTestServer();
      await server.services.plugins.importFolder(directory);
      await server.services.plugins.setEnabled('overview-demo', true);
      const response = await server.client.request('/api/plugins/overview-demo/overview?date=2026-12-25');
      assert.equal(response.status, 200, await response.clone().text());
      const body = await response.json() as {
        generatedAt: number;
        traffic: { current: Record<string, number>; sinceStart: { uploadedBytes: number; downloadedBytes: number }; history: unknown[] };
        daily: { date: string; pluginBytes: number; cumulative: Record<string, number>; hours: unknown[] };
        resources: { current: Record<string, number> | null; history: Array<Record<string, number>> };
      };
      assert.equal(body.daily.date, '2026-12-25');
      assert.equal(body.daily.hours.length, 24);
      assert.equal(typeof body.daily.pluginBytes, 'number');
      assert.equal(typeof body.daily.cumulative.mainInternalBytes, 'number');
      assert.equal(typeof body.daily.cumulative.uploadedBytes, 'number');
      assert.ok(Array.isArray(body.traffic.history));
      assert.equal(typeof body.traffic.current.uploadedBytesPerSecond, 'number');
      assert.equal(typeof body.traffic.sinceStart.downloadedBytes, 'number');
      assert.ok(body.resources.history.length >= 1);
      assert.equal(typeof body.resources.current?.diskReadBytesPerSecond, 'number');
      assert.ok(body.generatedAt > 0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
