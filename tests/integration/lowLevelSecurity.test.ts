import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_LOW_LEVEL_SECURITY,
  clampLowLevelSecurity,
  parseLowLevelSecurity,
} from '../../src/shared/lowLevelSecurity.ts';

describe('low-level security defaults', () => {
  it('merges partial stored values with safe defaults', () => {
    const parsed = parseLowLevelSecurity(JSON.stringify({ apiRateLimit: 42, tlsMinVersion: 'TLSv1.3' }));
    assert.equal(parsed.apiRateLimit, 42);
    assert.equal(parsed.uploadRateLimit, DEFAULT_LOW_LEVEL_SECURITY.uploadRateLimit);
    assert.equal(parsed.maxTransferPaths, 500);
    assert.equal(parsed.tlsMinVersion, 'TLSv1.3');
  });

  it('ignores malformed stored JSON', () => {
    assert.deepEqual(parseLowLevelSecurity('{not-json'), DEFAULT_LOW_LEVEL_SECURITY);
  });

  it('clamps invalid numeric values in IPC input', () => {
    const clamped = clampLowLevelSecurity({ apiRateLimit: -1, uploadRateLimit: Number.NaN, maxListEntries: 321 });
    assert.equal(clamped.apiRateLimit, DEFAULT_LOW_LEVEL_SECURITY.apiRateLimit);
    assert.equal(clamped.uploadRateLimit, DEFAULT_LOW_LEVEL_SECURITY.uploadRateLimit);
    assert.equal(clamped.maxListEntries, 321);
    assert.equal(clampLowLevelSecurity({ guestLinkTtlHours: 0 }).guestLinkTtlHours, 0);
  });

  it('provides defaults for avatar, plugin, extraction and admin lifetime settings', () => {
    const parsed = parseLowLevelSecurity(null);
    assert.equal(parsed.maxBatchPaths, 100);
    assert.equal(parsed.maxTransferPaths, 500);
    assert.equal(parsed.maxAvatarBytes, 900_000);
    assert.equal(parsed.maxAdminBackgroundBytes, 5 * 1024 * 1024);
    assert.equal(parsed.maxAdminFontBytes, 10 * 1024 * 1024);
    assert.equal(parsed.pluginPackageBytes, 20 * 1024 * 1024);
    assert.equal(parsed.pluginPackageEntries, 2_000);
    assert.equal(parsed.pluginUncompressedBytes, 64 * 1024 * 1024);
    assert.equal(parsed.pluginEntryBytes, 16 * 1024 * 1024);
    assert.equal(parsed.pluginCompressionRatio, 100);
    assert.equal(parsed.extractMaxFiles, 10_000);
    assert.equal(parsed.extractTotalBytes, 50 * 1024 ** 3);
    assert.equal(parsed.extractTimeoutSeconds, 300);
    assert.equal(parsed.adminSessionTtlHours, 4);
    assert.equal(parsed.adminInitTokenTtlHours, 24);
    assert.equal(parsed.taskRetentionHours, 48);
    assert.equal(parsed.webdavTokenTtlHours, 24);
    assert.equal(parsed.trafficRetentionDays, 0);
    assert.equal(parsed.auditRetentionDays, 30);
    assert.equal(parsed.maxScanFolderFiles, 5_000);
    assert.equal(parsed.hardwareAlertCpuPercent, 90);
    assert.equal(parsed.hardwareAlertMemoryPercent, 90);
    assert.equal(parsed.hardwareAlertDiskPercent, 90);
    assert.equal(parsed.hardwareAlertDurationSeconds, 300);
  });

  it('bounds admin lifetimes and resource limits', () => {
    const clamped = clampLowLevelSecurity({
      maxAvatarBytes: 10,
      maxAdminBackgroundBytes: 10,
      maxAdminFontBytes: 999 * 1024 * 1024,
      pluginPackageBytes: 200 * 1024 * 1024,
      pluginPackageEntries: 0,
      extractTimeoutSeconds: 1,
      adminSessionTtlHours: 999,
      adminInitTokenTtlHours: 999,
    });
    assert.equal(clamped.maxAvatarBytes, 1_024);
    assert.equal(clamped.maxAdminBackgroundBytes, 64 * 1024);
    assert.equal(clamped.maxAdminFontBytes, 30 * 1024 * 1024);
    assert.equal(clamped.pluginPackageBytes, 100 * 1024 * 1024);
    assert.equal(clamped.pluginPackageEntries, DEFAULT_LOW_LEVEL_SECURITY.pluginPackageEntries);
    assert.equal(clamped.extractTimeoutSeconds, 10);
    assert.equal(clamped.adminSessionTtlHours, 168);
    assert.equal(clamped.adminInitTokenTtlHours, 168);
  });

  it('bounds folder scan and hardware alert thresholds', () => {
    assert.equal(clampLowLevelSecurity({ maxScanFolderFiles: 0 }).maxScanFolderFiles, 5_000);
    assert.equal(clampLowLevelSecurity({ maxScanFolderFiles: 1_000_000 }).maxScanFolderFiles, 100_000);
    assert.equal(clampLowLevelSecurity({ hardwareAlertCpuPercent: 1000 }).hardwareAlertCpuPercent, 100);
    assert.equal(clampLowLevelSecurity({ hardwareAlertMemoryPercent: 0 }).hardwareAlertMemoryPercent, 90);
    assert.equal(clampLowLevelSecurity({ hardwareAlertDiskPercent: 101 }).hardwareAlertDiskPercent, 100);
    assert.equal(clampLowLevelSecurity({ hardwareAlertDurationSeconds: 1 }).hardwareAlertDurationSeconds, 10);
    assert.equal(clampLowLevelSecurity({ hardwareAlertDurationSeconds: 999_999 }).hardwareAlertDurationSeconds, 86_400);
  });

  it('clamps the task queue retention window', () => {
    assert.equal(clampLowLevelSecurity({ taskRetentionHours: 0 }).taskRetentionHours, 48);
    assert.equal(clampLowLevelSecurity({ taskRetentionHours: 72 }).taskRetentionHours, 72);
    assert.equal(clampLowLevelSecurity({ taskRetentionHours: 9999 }).taskRetentionHours, 720);
    assert.equal(clampLowLevelSecurity({ webdavTokenTtlHours: 0 }).webdavTokenTtlHours, 0);
    assert.equal(clampLowLevelSecurity({ webdavTokenTtlHours: 999 }).webdavTokenTtlHours, 168);
    assert.equal(clampLowLevelSecurity({ trafficRetentionDays: 0 }).trafficRetentionDays, 0);
    assert.equal(clampLowLevelSecurity({ trafficRetentionDays: 999999 }).trafficRetentionDays, 36500);
    assert.equal(clampLowLevelSecurity({ auditRetentionDays: 0 }).auditRetentionDays, 0);
    assert.equal(clampLowLevelSecurity({ auditRetentionDays: 999999 }).auditRetentionDays, 36500);
  });

  it('keeps the move/copy batch limit configurable within safe bounds', () => {
    assert.equal(clampLowLevelSecurity({ maxTransferPaths: 2 }).maxTransferPaths, 2);
    assert.equal(clampLowLevelSecurity({ maxTransferPaths: 1_500 }).maxTransferPaths, 1_500);
    assert.equal(clampLowLevelSecurity({ maxTransferPaths: 100_000 }).maxTransferPaths, 10_000);
    assert.equal(clampLowLevelSecurity({ maxTransferPaths: 0 }).maxTransferPaths, 500);
  });

  it('keeps the delete batch limit configurable within safe bounds', () => {
    assert.equal(clampLowLevelSecurity({ maxBatchPaths: 2 }).maxBatchPaths, 2);
    assert.equal(clampLowLevelSecurity({ maxBatchPaths: 2_000 }).maxBatchPaths, 2_000);
    assert.equal(clampLowLevelSecurity({ maxBatchPaths: 100_000 }).maxBatchPaths, 10_000);
    assert.equal(clampLowLevelSecurity({ maxBatchPaths: 0 }).maxBatchPaths, 100);
  });
});
