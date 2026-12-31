import type { ResourceUsagePoint } from '../../shared/ipcTypes.ts';

export type HardwareAlertMetric = 'cpu' | 'memory' | 'disk';

export interface HardwareAlertValues {
  cpuPercent: number;
  memoryPercent: number;
  diskActivityPercent: number;
}

export interface HardwareAlertConfig {
  cpuPercent: number;
  memoryPercent: number;
  diskPercent: number;
  durationMs: number;
}

export interface HardwareAlert {
  metric: HardwareAlertMetric;
  valuePercent: number;
  thresholdPercent: number;
  durationMs: number;
}

interface AlertState {
  since: number;
  alerted: boolean;
}

export const HARDWARE_ALERT_AVERAGE_WINDOW_MS = 60_000;
export const HARDWARE_ALERT_MAX_SAMPLE_GAP_MS = 10_000;

/** Average the bounded resource history used to avoid reacting to a single spike. */
export function averageResourceUsage(points: readonly ResourceUsagePoint[]): HardwareAlertValues | null {
  if (points.length === 0) return null;
  let cpu = 0;
  let memory = 0;
  let disk = 0;
  for (const point of points) {
    cpu += point.cpuPercent;
    memory += point.memoryPercent;
    disk += point.diskActivityPercent;
  }
  const count = points.length;
  return {
    cpuPercent: Math.round((cpu / count) * 10) / 10,
    memoryPercent: Math.round((memory / count) * 10) / 10,
    diskActivityPercent: Math.round((disk / count) * 10) / 10,
  };
}

/**
 * Tracks continuous high-usage episodes. One alert is emitted per episode and
 * the tracker only re-arms after the metric falls below its threshold.
 */
export class HardwareAlertTracker {
  private readonly states = new Map<HardwareAlertMetric, AlertState>();
  private lastSampleAt: number | null = null;

  sample(values: HardwareAlertValues, at: number, config: HardwareAlertConfig): HardwareAlert[] {
    if (
      this.lastSampleAt !== null
      && at - this.lastSampleAt > HARDWARE_ALERT_MAX_SAMPLE_GAP_MS
    ) {
      this.reset();
    }
    this.lastSampleAt = at;

    const entries: Array<[HardwareAlertMetric, number, number]> = [
      ['cpu', values.cpuPercent, config.cpuPercent],
      ['memory', values.memoryPercent, config.memoryPercent],
      ['disk', values.diskActivityPercent, config.diskPercent],
    ];
    const alerts: HardwareAlert[] = [];
    for (const [metric, valuePercent, thresholdPercent] of entries) {
      if (!Number.isFinite(valuePercent) || valuePercent < thresholdPercent) {
        this.states.delete(metric);
        continue;
      }
      const state = this.states.get(metric);
      if (state === undefined) {
        this.states.set(metric, { since: at, alerted: false });
        continue;
      }
      if (!state.alerted && at - state.since >= config.durationMs) {
        state.alerted = true;
        alerts.push({
          metric,
          valuePercent,
          thresholdPercent,
          durationMs: config.durationMs,
        });
      }
    }
    return alerts;
  }

  reset(): void {
    this.states.clear();
    this.lastSampleAt = null;
  }
}
