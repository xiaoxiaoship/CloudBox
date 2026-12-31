import assert from 'node:assert/strict';
import os from 'node:os';
import { describe, it } from 'node:test';
import { closeDatabase, openDatabase } from '../../src/core/db/connection.ts';
import { migrate } from '../../src/core/db/migrator.ts';
import { TrafficRepository } from '../../src/core/db/repositories/trafficRepo.ts';
import { EventBus } from '../../src/core/services/eventBus.ts';
import { TrafficService } from '../../src/core/services/trafficService.ts';
import { DEFAULT_LOW_LEVEL_SECURITY } from '../../src/shared/lowLevelSecurity.ts';
import type { ResourceUsagePoint } from '../../src/shared/ipcTypes.ts';

describe('hardware overload event wiring', () => {
  it('publishes a resource.alert with device hardware details after sustained load', () => {
    const db = openDatabase({ file: ':memory:' });
    migrate(db);
    const events = new EventBus();
    const alerts: Array<Record<string, unknown>> = [];
    events.on('resource.alert', (payload) => alerts.push(payload));
    let now = new Date(2026, 11, 31, 20, 0).getTime();
    const service = new TrafficService({
      repo: new TrafficRepository(db),
      now: () => now,
      flushIntervalMs: 60_000,
      events,
      getLowLevel: () => ({
        ...DEFAULT_LOW_LEVEL_SECURITY,
        hardwareAlertCpuPercent: 1,
        hardwareAlertMemoryPercent: 100,
        hardwareAlertDiskPercent: 100,
        hardwareAlertDurationSeconds: 10,
      }),
    });
    try {
      // Replace only the OS sampling source so sustained load can be tested deterministically.
      (service as unknown as {
        readResourceUsage: (at: number) => ResourceUsagePoint;
      }).readResourceUsage = (at) => ({
        at,
        cpuPercent: 99,
        cpuFrequencyMHz: 3400,
        memoryPercent: 10,
        memoryUsedBytes: 1,
        memoryTotalBytes: 2,
        diskReadBytesPerSecond: 0,
        diskWriteBytesPerSecond: 0,
        diskActivityPercent: 0,
      });
      for (let second = 0; second < 11; second += 1) {
        now += 1_000;
        service.sampleRuntime();
      }
    } finally {
      service.dispose();
      closeDatabase(db);
    }
    assert.equal(alerts.length, 1);
    const alert = alerts[0]!;
    assert.equal(alert.alertType, 'hardware');
    assert.equal(alert.resource, 'hardware.cpu');
    assert.equal(alert.metric, 'cpu');
    assert.equal(alert.thresholdPercent, 1);
    assert.equal(alert.durationSeconds, 10);
    assert.equal(alert.hostname, os.hostname());
    assert.equal(alert.cpuCores, os.cpus().length);
    assert.equal(alert.memoryTotalBytes, os.totalmem());
    assert.equal(typeof alert.cpuModel, 'string');
    assert.match(String(alert.os), /\(.+\)/);
  });
});
