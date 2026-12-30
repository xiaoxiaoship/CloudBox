import { spawn, type ChildProcess } from 'node:child_process';

export interface DiskMetricsSnapshot {
  readBytesPerSecond: number;
  writeBytesPerSecond: number;
  activityPercent: number;
}

const EMPTY: DiskMetricsSnapshot = {
  readBytesPerSecond: 0,
  writeBytesPerSecond: 0,
  activityPercent: 0,
};

const COUNTERS = [
  '\\PhysicalDisk(_Total)\\Disk Read Bytes/sec',
  '\\PhysicalDisk(_Total)\\Disk Write Bytes/sec',
  '\\PhysicalDisk(_Total)\\% Disk Time',
];

/** Parse one quoted CSV data row emitted by typeperf. */
export function parseTypeperfLine(line: string): DiskMetricsSnapshot | null {
  const text = line.trim();
  if (!text.startsWith('"') || !text.endsWith('"')) return null;
  const fields = text.slice(1, -1).split('","');
  if (fields.length < 4) return null;
  const read = Number(fields[1]);
  const write = Number(fields[2]);
  const activity = Number(fields[3]);
  if (!Number.isFinite(read) || !Number.isFinite(write) || !Number.isFinite(activity)) return null;
  return {
    readBytesPerSecond: Math.max(0, read),
    writeBytesPerSecond: Math.max(0, write),
    activityPercent: Math.min(100, Math.max(0, activity)),
  };
}

/**
 * One long-lived typeperf process supplies the 1-second disk samples. It is
 * started only by the production service container, never by unit tests.
 */
export class DiskMetricsSampler {
  private child: ChildProcess | null = null;
  private stopped = true;
  private buffer = '';
  private restartTimer: NodeJS.Timeout | null = null;
  private latest: DiskMetricsSnapshot = { ...EMPTY };

  start(): void {
    if (this.stopped) {
      this.stopped = false;
      this.spawnProcess();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child !== null) {
      this.child.kill();
      this.child = null;
    }
    this.buffer = '';
  }

  getLatest(): DiskMetricsSnapshot {
    return { ...this.latest };
  }

  private spawnProcess(): void {
    if (this.stopped || process.platform !== 'win32') return;
    try {
      this.child = spawn('typeperf.exe', [...COUNTERS, '-si', '1', '-sc', '999999999'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      this.child = null;
      this.scheduleRestart();
      return;
    }
    this.buffer = '';
    const child = this.child;
    child.stdout?.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      let newline = this.buffer.indexOf('\n');
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).replace(/\r$/, '');
        this.buffer = this.buffer.slice(newline + 1);
        const sample = parseTypeperfLine(line);
        if (sample !== null) this.latest = sample;
        newline = this.buffer.indexOf('\n');
      }
    });
    child.once('error', () => {
      if (this.child === child) this.child = null;
      this.scheduleRestart();
    });
    child.once('exit', () => {
      if (this.child === child) this.child = null;
      this.scheduleRestart();
    });
  }

  private scheduleRestart(): void {
    if (this.stopped || this.restartTimer !== null) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.spawnProcess();
    }, 5_000);
    this.restartTimer.unref?.();
  }
}
