import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatCpuFrequency } from '../../admin/src/lib/cpuFrequency.ts';

describe('CPU frequency display formatting', () => {
  it('formats GHz and MHz values and falls back for unavailable data', () => {
    assert.equal(formatCpuFrequency(3400), '3.40 GHz');
    assert.equal(formatCpuFrequency(3599.5), '3.60 GHz');
    assert.equal(formatCpuFrequency(1000), '1.00 GHz');
    assert.equal(formatCpuFrequency(800), '800 MHz');
    assert.equal(formatCpuFrequency(0), '-');
    assert.equal(formatCpuFrequency(-1), '-');
    assert.equal(formatCpuFrequency(Number.NaN), '-');
    assert.equal(formatCpuFrequency(null), '-');
    assert.equal(formatCpuFrequency(undefined), '-');
  });
});
