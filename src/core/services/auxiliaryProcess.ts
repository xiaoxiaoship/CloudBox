import { execFile } from 'node:child_process';

const AUXILIARY_IMAGES = ['7za.exe', '7z.exe', 'clamscan.exe', 'clamdscan.exe'];

/**
 * Kill auxiliary helpers left behind by a previous CloudBox process. Their
 * parent (and the TaskService record) is gone after a restart, so without this
 * sweep they can keep consuming CPU/disk while the UI shows no live task.
 */
export function killStaleAuxiliaryProcesses(): Promise<void> {
  return Promise.all(
    AUXILIARY_IMAGES.map((image) => new Promise<void>((resolve) => {
      execFile('taskkill.exe', ['/F', '/IM', image], { windowsHide: true }, () => resolve());
    })),
  ).then(() => undefined);
}

/**
 * Auxiliary binaries have no RPC registry, so periodically kill only old
 * helpers whose task type has no live record. The 10-minute floor protects
 * short-lived archive preview/probe calls from being reaped.
 */
export function cleanupIdleAuxiliaryProcesses(activeTypes: Set<string>): Promise<void> {
  const jobs: Array<Promise<void>> = [];
  if (!activeTypes.has('compress') && !activeTypes.has('extract')) {
    jobs.push(killOldImages(['7za.exe', '7z.exe']));
  }
  if (!activeTypes.has('scan')) {
    jobs.push(killOldImages(['clamscan.exe', 'clamdscan.exe']));
  }
  return Promise.all(jobs).then(() => undefined);
}

function killOldImages(images: string[]): Promise<void> {
  const names = images.map((image) => `'${image}'`).join(',');
  const script = `$cut=(Get-Date).AddMinutes(-10); Get-CimInstance Win32_Process | Where-Object { $_.Name -in @(${names}) -and $_.CreationDate -lt $cut } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  return new Promise<void>((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }, () => resolve());
  });
}
