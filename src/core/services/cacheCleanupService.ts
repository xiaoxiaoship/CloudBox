import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CoreServices } from '../container.ts';
import { AdminPersonalizationService } from './admin/adminPersonalizationService.ts';
import { normalizeRelativePath, resolveUserPath } from '../security/safePath.ts';

export interface CacheCleanupResult {
  removedFiles: number;
  removedLogs: number;
  removedTrafficRows: number;
}

/**
 * Remove transient upload/cache files and trim audit data to the configured
 * log budget. Shared by the manual button and the automatic scheduler.
 */
function shortTaskId(taskId: string): string {
  return taskId.replace(/-/g, '').slice(0, 12);
}

export async function clearResourceCache(services: CoreServices): Promise<CacheCleanupResult> {
  await services.downloader.cleanupPeerBlocklistCache().catch(() => {});
  let removedFiles = 0;
  removedFiles += await services.plugins.cleanupPreviewCache().catch(() => 0);
  removedFiles += await new AdminPersonalizationService(services).cleanupOrphanAssets().catch(() => 0);
  const cutoff = Date.now() - 60 * 60_000;
  const tempDir = services.files.getTempDir();
  try {
    for (const row of await readdir(tempDir, { withFileTypes: true })) {
      if (!row.isFile() || !row.name.endsWith('.part')) continue;
      const target = path.join(tempDir, row.name);
      try {
        if ((await stat(target)).mtimeMs > cutoff) continue;
        await rm(target, { force: true });
        removedFiles += 1;
      } catch { /* ignore per-file races */ }
    }
  } catch { /* temp dir may not exist */ }

  const updateDir = path.join(path.dirname(services.files.getTempDir()), 'updates');
  try {
    for (const row of await readdir(updateDir, { withFileTypes: true })) {
      if (!row.isFile()) continue;
      const target = path.join(updateDir, row.name);
      try {
        if ((await stat(target)).mtimeMs > cutoff) continue;
        await rm(target, { force: true });
        removedFiles += 1;
      } catch { /* package may be in use */ }
    }
  } catch { /* update dir may not exist */ }

  const residualTasks = services.tasks.listResidual();
  for (const task of residualTasks) {
    const user = services.users.findById(task.userId);
    if (!user) { services.tasks.clearResidual(task.id); continue; }
    for (const raw of task.residualPaths ?? []) {
      try {
        const normalized = raw.replace(/\\/g, '/');
        const fromDownloadTemp = normalized.startsWith('downloads/');
        const root = fromDownloadTemp
          ? services.files.getTempDir()
          : path.join(services.files.getStorageRoot(), user.storageKey);
        const relative = normalizeRelativePath(raw);
        if (relative === '') continue;
        const absolute = resolveUserPath(root, relative).absolutePath;
        await rm(absolute, { recursive: true, force: true });
        removedFiles += 1;
      } catch { /* path outside user root or already gone */ }
    }
    services.tasks.clearResidual(task.id);
  }

  // Orphan download dirs can survive after the task list is cleared. They are
  // hidden under the user's storage root and have no residualPaths to drive the
  // cleanup above, so sweep those not referenced by any live TaskService record.
  const activeStatuses = new Set(['pending', 'queued', 'running', 'paused', 'scanning']);
  const knownTaskIds = new Set(
    services.tasks.listAll(500)
      .filter((task) => activeStatuses.has(task.status))
      .map((task) => task.id),
  );
  // New download temp layout: tempDir/downloads/<shortTaskId>.
  const tempDownloadRoot = path.join(tempDir, 'downloads');
  const knownShortIds = new Set(
    services.tasks.listAll(500)
      .filter((task) => activeStatuses.has(task.status))
      .map((task) => shortTaskId(task.id)),
  );
  for (const entry of await readdir(tempDownloadRoot, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || knownShortIds.has(entry.name)) continue;
    const target = path.join(tempDownloadRoot, entry.name);
    try {
      if ((await stat(target)).mtimeMs > cutoff) continue;
      await rm(target, { recursive: true, force: true });
      removedFiles += 1;
    } catch { /* race or locked file */ }
  }

  const storageRoot = services.files.getStorageRoot();
  const userDirs = await readdir(storageRoot, { withFileTypes: true }).catch(() => []);
  for (const userDir of userDirs) {
    if (!userDir.isDirectory()) continue;
    const downloadRoot = path.join(storageRoot, userDir.name, '.cloudbox-downloads');
    const entries = await readdir(downloadRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || knownTaskIds.has(entry.name)) continue;
      const target = path.join(downloadRoot, entry.name);
      try {
        if ((await stat(target)).mtimeMs > cutoff) continue;
        await rm(target, { recursive: true, force: true });
        removedFiles += 1;
      } catch { /* race or locked file */ }
    }
  }

  const lowLevel = services.settings.getLowLevel();
  const auditRetentionDays = lowLevel.auditRetentionDays;
  if (auditRetentionDays > 0) {
    services.audit.pruneBefore(Date.now() - auditRetentionDays * 24 * 60 * 60_000);
  }
  const trafficRetentionDays = lowLevel.trafficRetentionDays;
  const removedTrafficRows = trafficRetentionDays > 0
    ? services.traffic.pruneBefore(Date.now() - trafficRetentionDays * 24 * 60 * 60_000)
    : 0;
  const removedLogs = services.audit.trimToBytes(
    services.settings.get('maxLogSizeMB') * 1024 * 1024,
  );
  services.audit.record({
    actorType: 'system',
    actorId: null,
    action: 'system.cache.cleanup',
    result: 'success',
    targetType: 'system',
    targetId: null,
    ip: null,
    userAgent: null,
    requestId: null,
    detail: { removedFiles, removedLogs, removedTrafficRows, residualTasks: residualTasks.length },
  });
  return { removedFiles, removedLogs, removedTrafficRows };
}
