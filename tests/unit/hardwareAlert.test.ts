import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  averageResourceUsage,
  HardwareAlertTracker,
  type HardwareAlertConfig,
} from '../../src/core/services/hardwareAlert.ts';

const config: HardwareAlertConfig = {
  cpuPercent: 90,
  memoryPercent: 90,
  diskPercent: 90,
  durationMs: 300_000,
};

describe('hardware overload alerts', () => {
  it('averages the bounded resource history', () => {
    assert.equal(averageResourceUsage([]), null);
    assert.deepEqual(
      averageResourceUsage([
        { at: 1, cpuPercent: 80, cpuFrequencyMHz: 3400, memoryPercent: 40, memoryUsedBytes: 0, memoryTotalBytes: 1, diskReadBytesPerSecond: 0, diskWriteBytesPerSecond: 0, diskActivityPercent: 20 },
        { at: 2, cpuPercent: 100, cpuFrequencyMHz: 3500, memoryPercent: 50, memoryUsedBytes: 0, memoryTotalBytes: 1, diskReadBytesPerSecond: 0, diskWriteBytesPerSecond: 0, diskActivityPercent: 40 },
      ]),
      { cpuPercent: 90, memoryPercent: 45, diskActivityPercent: 30 },
    );
  });

  it('emits one CPU alert only after sustained overload and re-arms after recovery', () => {
    const tracker = new HardwareAlertTracker();
    const high = { cpuPercent: 95, memoryPercent: 10, diskActivityPercent: 10 };
    const low = { cpuPercent: 20, memoryPercent: 10, diskActivityPercent: 10 };
    let at = 1_000_000;
    assert.deepEqual(tracker.sample(high, at, config), []);
    for (let second = 1; second < 300; second += 1) {
      at += 1_000;
      assert.deepEqual(tracker.sample(high, at, config), []);
    }
    at += 1_000;
    assert.deepEqual(tracker.sample(high, at, config), [
      { metric: 'cpu', valuePercent: 95, thresholdPercent: 90, durationMs: 300_000 },
    ]);
    at += 1_000;
    assert.deepEqual(tracker.sample(high, at, config), []);

    tracker.sample(low, at, config);
    at += 1_000;
    tracker.sample(high, at, config);
    for (let second = 1; second < 300; second += 1) {
      at += 1_000;
      assert.deepEqual(tracker.sample(high, at, config), []);
    }
    at += 1_000;
    assert.equal(tracker.sample(high, at, config).length, 1);
  });

  it('reports each independently overloaded resource at the threshold', () => {
    const tracker = new HardwareAlertTracker();
    const shortConfig = { ...config, durationMs: 10_000 };
    const values = { cpuPercent: 90, memoryPercent: 92, diskActivityPercent: 99 };
    tracker.sample(values, 10_000, shortConfig);
    assert.deepEqual(tracker.sample(values, 20_000, shortConfig).map((alert) => alert.metric), [
      'cpu', 'memory', 'disk',
    ]);
  });

  it('does not treat a long sampling gap as continuous load', () => {
    const tracker = new HardwareAlertTracker();
    const high = { cpuPercent: 99, memoryPercent: 10, diskActivityPercent: 10 };
    tracker.sample(high, 10_000, config);
    assert.deepEqual(tracker.sample(high, 40_000, config), []);
    for (let second = 1; second < 300; second += 1) {
      assert.deepEqual(tracker.sample(high, 40_000 + second * 1_000, config), []);
    }
    assert.equal(tracker.sample(high, 340_000, config).length, 1);
  });
});
