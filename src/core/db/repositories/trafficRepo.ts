import type { Db } from '../connection.ts';

export interface TrafficDelta {
  hourStart: number;
  uploadedBytes: number;
  downloadedBytes: number;
  internalUploadedBytes: number;
  internalDownloadedBytes: number;
  shareUploadedBytes: number;
  shareDownloadedBytes: number;
  frpUploadedBytes: number;
  frpDownloadedBytes: number;
  pluginUploadedBytes: number;
  pluginDownloadedBytes: number;
  pluginInternalUploadedBytes: number;
  pluginInternalDownloadedBytes: number;
}

export interface TrafficHourRow {
  hourStart: number;
  uploadedBytes: number;
  downloadedBytes: number;
  internalUploadedBytes: number;
  internalDownloadedBytes: number;
  shareUploadedBytes: number;
  shareDownloadedBytes: number;
  frpUploadedBytes: number;
  frpDownloadedBytes: number;
  pluginUploadedBytes: number;
  pluginDownloadedBytes: number;
  pluginInternalUploadedBytes: number;
  pluginInternalDownloadedBytes: number;
}

export class TrafficRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  addDeltas(rows: TrafficDelta[], updatedAt: number): void {
    if (rows.length === 0) return;
    const statement = this.db.prepare(
      `INSERT INTO traffic_hourly (hour_start, uploaded_bytes, downloaded_bytes, internal_uploaded_bytes, internal_downloaded_bytes, share_uploaded_bytes, share_downloaded_bytes, frp_uploaded_bytes, frp_downloaded_bytes, plugin_uploaded_bytes, plugin_downloaded_bytes, plugin_internal_uploaded_bytes, plugin_internal_downloaded_bytes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(hour_start) DO UPDATE SET
         uploaded_bytes = uploaded_bytes + excluded.uploaded_bytes,
         downloaded_bytes = downloaded_bytes + excluded.downloaded_bytes,
         internal_uploaded_bytes = internal_uploaded_bytes + excluded.internal_uploaded_bytes,
         internal_downloaded_bytes = internal_downloaded_bytes + excluded.internal_downloaded_bytes,
         share_uploaded_bytes = share_uploaded_bytes + excluded.share_uploaded_bytes,
         share_downloaded_bytes = share_downloaded_bytes + excluded.share_downloaded_bytes,
         frp_uploaded_bytes = frp_uploaded_bytes + excluded.frp_uploaded_bytes,
         frp_downloaded_bytes = frp_downloaded_bytes + excluded.frp_downloaded_bytes,
         plugin_uploaded_bytes = plugin_uploaded_bytes + excluded.plugin_uploaded_bytes,
         plugin_downloaded_bytes = plugin_downloaded_bytes + excluded.plugin_downloaded_bytes,
         plugin_internal_uploaded_bytes = plugin_internal_uploaded_bytes + excluded.plugin_internal_uploaded_bytes,
         plugin_internal_downloaded_bytes = plugin_internal_downloaded_bytes + excluded.plugin_internal_downloaded_bytes,
         updated_at = excluded.updated_at`,
    );
    this.db.transaction(() => {
      for (const row of rows) {
        if (row.uploadedBytes <= 0 && row.downloadedBytes <= 0) continue;
        statement.run(
          row.hourStart,
          Math.max(0, Math.trunc(row.uploadedBytes)),
          Math.max(0, Math.trunc(row.downloadedBytes)),
          Math.max(0, Math.trunc(row.internalUploadedBytes)),
          Math.max(0, Math.trunc(row.internalDownloadedBytes)),
          Math.max(0, Math.trunc(row.shareUploadedBytes)),
          Math.max(0, Math.trunc(row.shareDownloadedBytes)),
          Math.max(0, Math.trunc(row.frpUploadedBytes)),
          Math.max(0, Math.trunc(row.frpDownloadedBytes)),
          Math.max(0, Math.trunc(row.pluginUploadedBytes)),
          Math.max(0, Math.trunc(row.pluginDownloadedBytes)),
          Math.max(0, Math.trunc(row.pluginInternalUploadedBytes)),
          Math.max(0, Math.trunc(row.pluginInternalDownloadedBytes)),
          updatedAt,
        );
      }
    })();
  }

  listRange(startMs: number, endMs: number): TrafficHourRow[] {
    return this.db.prepare(
      `SELECT hour_start AS hourStart, uploaded_bytes AS uploadedBytes, downloaded_bytes AS downloadedBytes,
              internal_uploaded_bytes AS internalUploadedBytes, internal_downloaded_bytes AS internalDownloadedBytes,
              share_uploaded_bytes AS shareUploadedBytes, share_downloaded_bytes AS shareDownloadedBytes,
              frp_uploaded_bytes AS frpUploadedBytes, frp_downloaded_bytes AS frpDownloadedBytes,
              plugin_uploaded_bytes AS pluginUploadedBytes, plugin_downloaded_bytes AS pluginDownloadedBytes,
              plugin_internal_uploaded_bytes AS pluginInternalUploadedBytes,
              plugin_internal_downloaded_bytes AS pluginInternalDownloadedBytes
       FROM traffic_hourly
       WHERE hour_start >= ? AND hour_start < ?
       ORDER BY hour_start ASC`,
    ).all(startMs, endMs) as TrafficHourRow[];
  }

  pruneBefore(cutoffMs: number): number {
    return this.db.prepare('DELETE FROM traffic_hourly WHERE hour_start < ?').run(cutoffMs).changes;
  }

  getTotals(): Omit<TrafficHourRow, 'hourStart'> {
    return this.db.prepare(
      `SELECT COALESCE(SUM(uploaded_bytes), 0) AS uploadedBytes,
              COALESCE(SUM(downloaded_bytes), 0) AS downloadedBytes,
              COALESCE(SUM(internal_uploaded_bytes), 0) AS internalUploadedBytes,
              COALESCE(SUM(internal_downloaded_bytes), 0) AS internalDownloadedBytes,
              COALESCE(SUM(share_uploaded_bytes), 0) AS shareUploadedBytes,
              COALESCE(SUM(share_downloaded_bytes), 0) AS shareDownloadedBytes,
              COALESCE(SUM(frp_uploaded_bytes), 0) AS frpUploadedBytes,
              COALESCE(SUM(frp_downloaded_bytes), 0) AS frpDownloadedBytes,
              COALESCE(SUM(plugin_uploaded_bytes), 0) AS pluginUploadedBytes,
              COALESCE(SUM(plugin_downloaded_bytes), 0) AS pluginDownloadedBytes,
              COALESCE(SUM(plugin_internal_uploaded_bytes), 0) AS pluginInternalUploadedBytes,
              COALESCE(SUM(plugin_internal_downloaded_bytes), 0) AS pluginInternalDownloadedBytes
       FROM traffic_hourly`,
    ).get() as Omit<TrafficHourRow, 'hourStart'>;
  }
}
