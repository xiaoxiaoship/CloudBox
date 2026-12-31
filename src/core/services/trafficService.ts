import type {
  DailyTraffic,
  DailyTrafficHour,
  ResourceUsagePoint,
  TrafficCumulative,
  TrafficRatePoint,
} from '../../shared/ipcTypes.ts';
import type { TrafficDelta, TrafficRepository } from '../db/repositories/trafficRepo.ts';
import { getTrafficSnapshot, recordDownloadBytes, recordUploadBytes } from './trafficLive.ts';
import { DiskMetricsSampler } from './diskMetrics.ts';
import { isIP } from 'node:net';
import os from 'node:os';
import type { LowLevelSecurity } from '../../shared/lowLevelSecurity.ts';
import type { EventBus } from './eventBus.ts';
import {
  averageResourceUsage,
  HardwareAlertTracker,
  HARDWARE_ALERT_AVERAGE_WINDOW_MS,
} from './hardwareAlert.ts';
import { getDeviceHardwareInfo } from './hardwareInfo.ts';

export function localHourStart(ms: number): number {
  const date = new Date(ms);
  date.setMinutes(0, 0, 0);
  return date.getTime();
}

function localDateKey(ms: number): string {
  const date = new Date(ms);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Private IPv4, loopback, link-local and IPv6 ULA/link-local are internal. */
export function isInternalAddress(ip: string | null | undefined): boolean {
  if (typeof ip !== 'string') return false;
  let value = ip.trim().toLowerCase();
  const zone = value.indexOf('%');
  if (zone >= 0) value = value.slice(0, zone);
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  if (value.startsWith('::ffff:')) value = value.slice(7);
  const version = isIP(value);
  if (version === 4) {
    const parts = value.split('.').map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    return a === 10
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || a === 127
      || (a === 169 && b === 254)
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 0 && b === 0);
  }
  if (version === 6) {
    const first = value.split(':')[0] ?? '';
    return value === '::1' || value === '::'
      || first.startsWith('fc') || first.startsWith('fd')
      || /^fe[89ab]/.test(first);
  }
  return false;
}

/** Average the per-logical-core MHz values reported by the OS; 0 means unknown. */
export function averageCpuFrequencyMHz(cpus: ReadonlyArray<{ speed?: number }>): number {
  let total = 0;
  let count = 0;
  for (const cpu of cpus) {
    if (typeof cpu.speed === 'number' && Number.isFinite(cpu.speed) && cpu.speed > 0) {
      total += cpu.speed;
      count += 1;
    }
  }
  return count === 0 ? 0 : Math.round((total / count) * 10) / 10;
}

/**
 * Persists application-level traffic counters in hourly SQLite buckets.
 * The in-memory live counters in trafficLive.ts remain the source for the
 * existing 1-second real-time rate panel.
 */
export class TrafficService {
  private readonly repo: TrafficRepository;
  private readonly now: () => number;
  private readonly pending = new Map<number, {
    uploadedBytes: number; downloadedBytes: number;
    internalUploadedBytes: number; internalDownloadedBytes: number;
    shareUploadedBytes: number; shareDownloadedBytes: number;
    frpUploadedBytes: number; frpDownloadedBytes: number;
    pluginUploadedBytes: number; pluginDownloadedBytes: number;
    pluginInternalUploadedBytes: number; pluginInternalDownloadedBytes: number;
  }>();
  private readonly timer: NodeJS.Timeout;
  private readonly sampleTimer: NodeJS.Timeout;
  private readonly diskSampler: DiskMetricsSampler | null;
  private readonly events: EventBus | null;
  private readonly getLowLevel: (() => LowLevelSecurity) | null;
  private readonly hardwareAlertTracker: HardwareAlertTracker | null;
  private trafficHistory: TrafficRatePoint[] = [];
  private resourceHistory: ResourceUsagePoint[] = [];
  private lastTrafficSample: { at: number; uploaded: number; downloaded: number };
  private lastCpuSample: { idle: number; total: number } | null = null;

  constructor(options: {
    repo: TrafficRepository;
    now?: () => number;
    flushIntervalMs?: number;
    diskMetrics?: boolean;
    events?: EventBus;
    getLowLevel?: () => LowLevelSecurity;
  }) {
    this.repo = options.repo;
    this.now = options.now ?? Date.now;
    this.events = options.events ?? null;
    this.getLowLevel = options.getLowLevel ?? null;
    this.hardwareAlertTracker = this.events !== null && this.getLowLevel !== null
      ? new HardwareAlertTracker()
      : null;
    this.timer = setInterval(() => this.flush(), options.flushIntervalMs ?? 5_000);
    this.timer.unref?.();
    const snapshot = getTrafficSnapshot();
    this.lastTrafficSample = { at: this.now(), uploaded: snapshot.uploadedBytes, downloaded: snapshot.downloadedBytes };
    this.trafficHistory.push({ at: this.now(), uploadedBytesPerSecond: 0, downloadedBytesPerSecond: 0 });
    this.resourceHistory.push(this.readResourceUsage(this.now()));
    this.sampleTimer = setInterval(() => this.sampleRuntime(), 1_000);
    this.sampleTimer.unref?.();
    this.diskSampler = options.diskMetrics === true ? new DiskMetricsSampler() : null;
    this.diskSampler?.start();
  }

  recordUpload(bytes: number, ip?: string | null, tags?: { share?: boolean; frp?: boolean }): void {
    if (!(bytes > 0)) return;
    recordUploadBytes(bytes);
    this.addDelta('uploadedBytes', bytes, {
      internal: isInternalAddress(ip), share: tags?.share === true, frp: tags?.frp === true,
    });
  }

  recordDownload(bytes: number, ip?: string | null, tags?: { share?: boolean; frp?: boolean }): void {
    if (!(bytes > 0)) return;
    recordDownloadBytes(bytes);
    this.addDelta('downloadedBytes', bytes, {
      internal: isInternalAddress(ip), share: tags?.share === true, frp: tags?.frp === true,
    });
  }

  /** Offline downloader deltas: keep the existing live counters and persist them. */
  recordDownloaderDownload(bytes: number): void {
    if (!(bytes > 0)) return;
    recordDownloadBytes(bytes);
    this.addDelta('downloadedBytes', bytes, { internal: false });
  }

  recordDownloaderUpload(bytes: number): void {
    if (!(bytes > 0)) return;
    recordUploadBytes(bytes);
    this.addDelta('uploadedBytes', bytes, { internal: false });
  }

  /**
   * Plugin-reported external traffic. The plugin measures its own HTTP/fetch
   * bytes and reports deltas; the host does not inspect plugin sockets.
   * uploadedBytes = server/plugin -> external; downloadedBytes = external -> server.
   */
  reportPluginTraffic(
    uploadedBytes: number,
    downloadedBytes: number,
    internalUploadedBytes = 0,
    internalDownloadedBytes = 0,
  ): { uploadedBytes: number; downloadedBytes: number } {
    const up = Number.isFinite(uploadedBytes) ? Math.max(0, Math.trunc(uploadedBytes)) : 0;
    const down = Number.isFinite(downloadedBytes) ? Math.max(0, Math.trunc(downloadedBytes)) : 0;
    const internalUp = Math.min(
      up,
      Number.isFinite(internalUploadedBytes) ? Math.max(0, Math.trunc(internalUploadedBytes)) : 0,
    );
    const internalDown = Math.min(
      down,
      Number.isFinite(internalDownloadedBytes) ? Math.max(0, Math.trunc(internalDownloadedBytes)) : 0,
    );
    if (up > 0) {
      recordUploadBytes(up);
      this.addDelta('uploadedBytes', up, {
        internalBytes: internalUp,
        pluginBytes: up,
        pluginInternalBytes: internalUp,
      });
    }
    if (down > 0) {
      recordDownloadBytes(down);
      this.addDelta('downloadedBytes', down, {
        internalBytes: internalDown,
        pluginBytes: down,
        pluginInternalBytes: internalDown,
      });
    }
    return { uploadedBytes: up, downloadedBytes: down };
  }

  private addDelta(
    kind: 'uploadedBytes' | 'downloadedBytes',
    bytes: number,
    tags: {
      internal?: boolean;
      internalBytes?: number;
      share?: boolean;
      frp?: boolean;
      pluginBytes?: number;
      pluginInternalBytes?: number;
    },
  ): void {
    const hourStart = localHourStart(this.now());
    const current = this.pending.get(hourStart) ?? {
      uploadedBytes: 0, downloadedBytes: 0, internalUploadedBytes: 0, internalDownloadedBytes: 0,
      shareUploadedBytes: 0, shareDownloadedBytes: 0, frpUploadedBytes: 0, frpDownloadedBytes: 0,
      pluginUploadedBytes: 0, pluginDownloadedBytes: 0,
      pluginInternalUploadedBytes: 0, pluginInternalDownloadedBytes: 0,
    };
    current[kind] += bytes;
    const internalBytes = tags.internalBytes ?? (tags.internal === true ? bytes : 0);
    if (internalBytes > 0) current[kind === 'uploadedBytes' ? 'internalUploadedBytes' : 'internalDownloadedBytes'] += internalBytes;
    if (tags.share) current[kind === 'uploadedBytes' ? 'shareUploadedBytes' : 'shareDownloadedBytes'] += bytes;
    if (tags.frp) current[kind === 'uploadedBytes' ? 'frpUploadedBytes' : 'frpDownloadedBytes'] += bytes;
    if (tags.pluginBytes && tags.pluginBytes > 0) {
      current[kind === 'uploadedBytes' ? 'pluginUploadedBytes' : 'pluginDownloadedBytes'] += tags.pluginBytes;
    }
    if (tags.pluginInternalBytes && tags.pluginInternalBytes > 0) {
      current[kind === 'uploadedBytes' ? 'pluginInternalUploadedBytes' : 'pluginInternalDownloadedBytes'] += tags.pluginInternalBytes;
    }
    this.pending.set(hourStart, current);
  }

  /** Flush pending deltas into SQLite. Returns the number of buckets written. */
  flush(): number {
    if (this.pending.size === 0) return 0;
    const rows: TrafficDelta[] = [...this.pending.entries()].map(([hourStart, value]) => ({
      hourStart,
      uploadedBytes: value.uploadedBytes,
      downloadedBytes: value.downloadedBytes,
      internalUploadedBytes: value.internalUploadedBytes,
      internalDownloadedBytes: value.internalDownloadedBytes,
      shareUploadedBytes: value.shareUploadedBytes,
      shareDownloadedBytes: value.shareDownloadedBytes,
      frpUploadedBytes: value.frpUploadedBytes,
      frpDownloadedBytes: value.frpDownloadedBytes,
      pluginUploadedBytes: value.pluginUploadedBytes,
      pluginDownloadedBytes: value.pluginDownloadedBytes,
      pluginInternalUploadedBytes: value.pluginInternalUploadedBytes,
      pluginInternalDownloadedBytes: value.pluginInternalDownloadedBytes,
    }));
    try {
      this.repo.addDeltas(rows, this.now());
      this.pending.clear();
      return rows.length;
    } catch {
      // Keep deltas in memory so the next tick can retry after transient DB errors.
      return 0;
    }
  }

  dispose(): void {
    clearInterval(this.timer);
    clearInterval(this.sampleTimer);
    this.diskSampler?.stop();
    this.flush();
  }

  /** Sample the 1-second traffic rate and CPU/RAM windows into bounded memory rings. */
  sampleRuntime(): void {
    const now = this.now();
    const snapshot = getTrafficSnapshot();
    const previous = this.lastTrafficSample;
    const reset = snapshot.uploadedBytes < previous.uploaded || snapshot.downloadedBytes < previous.downloaded;
    const elapsed = now - previous.at;
    if (reset) {
      this.trafficHistory = [];
      this.trafficHistory.push({ at: now, uploadedBytesPerSecond: 0, downloadedBytesPerSecond: 0 });
    } else if (elapsed > 0) {
      this.trafficHistory.push({
        at: now,
        uploadedBytesPerSecond: Math.max(0, (snapshot.uploadedBytes - previous.uploaded) * 1000 / elapsed),
        downloadedBytesPerSecond: Math.max(0, (snapshot.downloadedBytes - previous.downloaded) * 1000 / elapsed),
      });
    }
    this.lastTrafficSample = { at: now, uploaded: snapshot.uploadedBytes, downloaded: snapshot.downloadedBytes };
    this.trimHistory(now);
    this.resourceHistory.push(this.readResourceUsage(now));
    this.trimResourceHistory(now);
    this.emitHardwareAlerts(now);
  }

  /** Clear only the traffic curve (the user-facing server was restarted/reset). */
  resetTrafficRateHistory(): void {
    const now = this.now();
    const snapshot = getTrafficSnapshot();
    this.lastTrafficSample = { at: now, uploaded: snapshot.uploadedBytes, downloaded: snapshot.downloadedBytes };
    this.trafficHistory = [{ at: now, uploadedBytesPerSecond: 0, downloadedBytesPerSecond: 0 }];
  }

  getTrafficRateHistory(): TrafficRatePoint[] {
    this.trimHistory(this.now());
    return this.trafficHistory.map((point) => ({ ...point }));
  }

  getResourceHistory(): ResourceUsagePoint[] {
    this.trimResourceHistory(this.now());
    return this.resourceHistory.map((point) => ({ ...point }));
  }

  private trimHistory(now: number): void {
    const cutoff = now - 120_000;
    if (this.trafficHistory.length > 0 && this.trafficHistory[0]!.at < cutoff) {
      this.trafficHistory = this.trafficHistory.filter((point) => point.at >= cutoff);
    }
  }

  private trimResourceHistory(now: number): void {
    const cutoff = now - 60_000;
    if (this.resourceHistory.length > 0 && this.resourceHistory[0]!.at < cutoff) {
      this.resourceHistory = this.resourceHistory.filter((point) => point.at >= cutoff);
    }
  }

  private readResourceUsage(at: number): ResourceUsagePoint {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
      const times = cpu.times;
      idle += times.idle;
      total += times.user + times.nice + times.sys + times.idle + times.irq;
    }
    let cpuPercent = 0;
    if (this.lastCpuSample !== null) {
      const totalDelta = total - this.lastCpuSample.total;
      const idleDelta = idle - this.lastCpuSample.idle;
      if (totalDelta > 0) cpuPercent = Math.min(100, Math.max(0, (1 - idleDelta / totalDelta) * 100));
    }
    this.lastCpuSample = { idle, total };
    const cpuFrequencyMHz = averageCpuFrequencyMHz(cpus);
    const memoryTotalBytes = os.totalmem();
    const memoryUsedBytes = Math.max(0, memoryTotalBytes - os.freemem());
    const memoryPercent = memoryTotalBytes > 0 ? (memoryUsedBytes / memoryTotalBytes) * 100 : 0;
    const disk = this.diskSampler?.getLatest() ?? {
      readBytesPerSecond: 0, writeBytesPerSecond: 0, activityPercent: 0,
    };
    return {
      at,
      cpuPercent: Math.round(cpuPercent * 10) / 10,
      cpuFrequencyMHz,
      memoryPercent: Math.round(memoryPercent * 10) / 10,
      memoryUsedBytes,
      memoryTotalBytes,
      diskReadBytesPerSecond: disk.readBytesPerSecond,
      diskWriteBytesPerSecond: disk.writeBytesPerSecond,
      diskActivityPercent: disk.activityPercent,
    };
  }

  private emitHardwareAlerts(at: number): void {
    if (this.hardwareAlertTracker === null || this.events === null || this.getLowLevel === null) return;
    const average = averageResourceUsage(this.resourceHistory);
    if (average === null) return;
    const low = this.getLowLevel();
    const durationMs = low.hardwareAlertDurationSeconds * 1_000;
    const alerts = this.hardwareAlertTracker.sample(average, at, {
      cpuPercent: low.hardwareAlertCpuPercent,
      memoryPercent: low.hardwareAlertMemoryPercent,
      diskPercent: low.hardwareAlertDiskPercent,
      durationMs,
    });
    if (alerts.length === 0) return;

    const hardware = getDeviceHardwareInfo();
    const labels = { cpu: 'CPU 使用率', memory: '内存使用率', disk: '磁盘活动时间' } as const;
    for (const alert of alerts) {
      const label = labels[alert.metric];
      this.events.emit('resource.alert', {
        alertType: 'hardware',
        category: '本地设备硬件',
        resource: `hardware.${alert.metric}`,
        alertKey: `hardware.${alert.metric}`,
        message: `${label}持续高于阈值：最近 60 秒平均 ${alert.valuePercent}%，阈值 ${alert.thresholdPercent}%`,
        metric: alert.metric,
        metricLabel: label,
        valuePercent: alert.valuePercent,
        thresholdPercent: alert.thresholdPercent,
        durationSeconds: Math.round(alert.durationMs / 1_000),
        sampleWindowSeconds: Math.round(HARDWARE_ALERT_AVERAGE_WINDOW_MS / 1_000),
        cpuPercent: average.cpuPercent,
        memoryPercent: average.memoryPercent,
        diskActivityPercent: average.diskActivityPercent,
        hostname: hardware.hostname,
        os: `${hardware.osType} ${hardware.osRelease} (${hardware.arch})`,
        cpuModel: hardware.cpuModel,
        cpuCores: hardware.cpuCores,
        memoryTotalBytes: hardware.memoryTotalBytes,
      });
    }
  }

  pruneBefore(cutoffMs: number): number {
    return this.repo.pruneBefore(cutoffMs);
  }

  getCumulative(): TrafficCumulative {
    const totals = this.repo.getTotals();
    const totalBytes = totals.uploadedBytes + totals.downloadedBytes;
    const internalBytes = totals.internalUploadedBytes + totals.internalDownloadedBytes;
    const publicBytes = Math.max(0, totalBytes - internalBytes);
    const shareBytes = totals.shareUploadedBytes + totals.shareDownloadedBytes;
    const frpBytes = totals.frpUploadedBytes + totals.frpDownloadedBytes;
    const pluginUploadedBytes = totals.pluginUploadedBytes;
    const pluginDownloadedBytes = totals.pluginDownloadedBytes;
    const pluginBytes = pluginUploadedBytes + pluginDownloadedBytes;
    const pluginInternalBytes = totals.pluginInternalUploadedBytes + totals.pluginInternalDownloadedBytes;
    const pluginPublicBytes = Math.max(0, pluginBytes - pluginInternalBytes);
    return {
      uploadedBytes: totals.uploadedBytes,
      downloadedBytes: totals.downloadedBytes,
      totalBytes,
      internalBytes,
      publicBytes,
      shareUploadedBytes: totals.shareUploadedBytes,
      shareDownloadedBytes: totals.shareDownloadedBytes,
      shareBytes,
      frpUploadedBytes: totals.frpUploadedBytes,
      frpDownloadedBytes: totals.frpDownloadedBytes,
      frpBytes,
      pluginUploadedBytes,
      pluginDownloadedBytes,
      pluginBytes,
      pluginInternalBytes,
      pluginPublicBytes,
      mainInternalBytes: Math.max(0, internalBytes - pluginInternalBytes),
      mainPublicBytes: Math.max(0, publicBytes - pluginPublicBytes),
    };
  }

  getDaily(dateInput?: string): DailyTraffic {
    const today = localDateKey(this.now());
    const date = dateInput?.trim() || today;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!match) throw new Error('日期格式应为 YYYY-MM-DD');
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const startDate = new Date(year, month - 1, day);
    if (
      startDate.getFullYear() !== year
      || startDate.getMonth() !== month - 1
      || startDate.getDate() !== day
    ) {
      throw new Error('日期不合法');
    }
    const start = startDate.getTime();
    const end = new Date(year, month - 1, day + 1).getTime();
    const hours: DailyTrafficHour[] = Array.from({ length: 24 }, (_, hour) => ({
      hour, uploadedBytes: 0, downloadedBytes: 0, totalBytes: 0, internalBytes: 0, publicBytes: 0,
    }));
    let shareUploadedBytes = 0;
    let shareDownloadedBytes = 0;
    let frpUploadedBytes = 0;
    let frpDownloadedBytes = 0;
    let pluginUploadedBytes = 0;
    let pluginDownloadedBytes = 0;
    let pluginInternalUploadedBytes = 0;
    let pluginInternalDownloadedBytes = 0;
    for (const row of this.repo.listRange(start, end)) {
      const hour = new Date(row.hourStart).getHours();
      if (hour < 0 || hour > 23) continue;
      const bucket = hours[hour]!;
      bucket.uploadedBytes += row.uploadedBytes;
      bucket.downloadedBytes += row.downloadedBytes;
      bucket.totalBytes = bucket.uploadedBytes + bucket.downloadedBytes;
      bucket.internalBytes += row.internalUploadedBytes + row.internalDownloadedBytes;
      bucket.publicBytes = Math.max(0, bucket.totalBytes - bucket.internalBytes);
      shareUploadedBytes += row.shareUploadedBytes;
      shareDownloadedBytes += row.shareDownloadedBytes;
      frpUploadedBytes += row.frpUploadedBytes;
      frpDownloadedBytes += row.frpDownloadedBytes;
      pluginUploadedBytes += row.pluginUploadedBytes;
      pluginDownloadedBytes += row.pluginDownloadedBytes;
      pluginInternalUploadedBytes += row.pluginInternalUploadedBytes;
      pluginInternalDownloadedBytes += row.pluginInternalDownloadedBytes;
    }
    const uploadedBytes = hours.reduce((sum, item) => sum + item.uploadedBytes, 0);
    const downloadedBytes = hours.reduce((sum, item) => sum + item.downloadedBytes, 0);
    const internalBytes = hours.reduce((sum, item) => sum + item.internalBytes, 0);
    const publicBytes = Math.max(0, uploadedBytes + downloadedBytes - internalBytes);
    const pluginBytes = pluginUploadedBytes + pluginDownloadedBytes;
    const pluginInternalBytes = pluginInternalUploadedBytes + pluginInternalDownloadedBytes;
    const pluginPublicBytes = Math.max(0, pluginBytes - pluginInternalBytes);
    return {
      date,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      uploadedBytes,
      downloadedBytes,
      totalBytes: uploadedBytes + downloadedBytes,
      internalBytes,
      publicBytes,
      shareUploadedBytes,
      shareDownloadedBytes,
      shareBytes: shareUploadedBytes + shareDownloadedBytes,
      frpUploadedBytes,
      frpDownloadedBytes,
      frpBytes: frpUploadedBytes + frpDownloadedBytes,
      pluginUploadedBytes,
      pluginDownloadedBytes,
      pluginBytes,
      pluginInternalBytes,
      pluginPublicBytes,
      mainInternalBytes: Math.max(0, internalBytes - pluginInternalBytes),
      mainPublicBytes: Math.max(0, publicBytes - pluginPublicBytes),
      cumulative: this.getCumulative(),
      hours,
    };
  }
}
