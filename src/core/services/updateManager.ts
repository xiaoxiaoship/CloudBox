import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { UpdateCheckResult, UpdateService, UpdateMode } from './updateService.ts';


import type { UpdatePhase, UpdateStatus } from '../../shared/ipcTypes.ts';

function packageModeOf(fileName: string): UpdateMode | null {
  if (/^CloudBox-Server-.+-x64\.exe$/i.test(fileName)) return 'server';
  if (/^CloudBox-Setup-.+-x64\.exe$/i.test(fileName)) return 'gui';
  return null;
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function normalizedDigest(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /(?:sha256:)?([0-9a-f]{64})/i.exec(value);
  return match?.[1]?.toLowerCase() ?? null;
}

export interface UpdateManagerOptions {
  update: UpdateService;
  currentVersion: string;
  mode: UpdateMode;
  downloadDir: string;
  install: (filePath: string) => Promise<void> | void;
}

/**
 * Shared update lifecycle for the Electron GUI and the headless admin Web.
 * Downloads happen in the background; the UI polls status().
 */
export class UpdateManager {
  private readonly update: UpdateService;
  private readonly currentVersion: string;
  private readonly mode: UpdateMode;
  private readonly downloadDir: string;
  private readonly installHandler: UpdateManagerOptions['install'];
  private result: UpdateCheckResult | null = null;
  private filePath: string | null = null;
  private phase: UpdatePhase = 'idle';
  private progress = 0;
  private downloadedBytes = 0;
  private totalBytes: number | null = null;
  private error: string | null = null;
  private checkedAt: number | null = null;
  private task: Promise<void> | null = null;
  private verified = false;
  private sha256: string | null = null;
  private source: 'github' | 'manual' | null = null;
  private packageMode: UpdateMode | null = null;

  constructor(options: UpdateManagerOptions) {
    this.update = options.update;
    this.currentVersion = options.currentVersion;
    this.mode = options.mode;
    this.downloadDir = options.downloadDir;
    this.installHandler = options.install;
    mkdirSync(this.downloadDir, { recursive: true });
  }

  getDownloadDir(): string {
    return this.downloadDir;
  }

  status(): UpdateStatus {
    return {
      phase: this.phase,
      progress: this.progress,
      downloadedBytes: this.downloadedBytes,
      totalBytes: this.totalBytes,
      currentVersion: this.currentVersion,
      latestVersion: this.result?.latestVersion ?? null,
      assetName: this.result?.assetName ?? null,
      error: this.error,
      checkedAt: this.checkedAt,
      verified: this.verified,
      sha256: this.sha256,
      source: this.source,
      packageMode: this.packageMode,
    };
  }

  async check(): Promise<UpdateCheckResult> {
    this.phase = 'checking';
    this.error = null;
    try {
      const result = await this.update.check(this.currentVersion, this.mode);
      this.result = result;
      this.checkedAt = Date.now();
      this.phase = result.hasUpdate ? 'available' : 'idle';
      this.packageMode = this.mode;
      this.source = null;
      this.verified = false;
      this.sha256 = null;
      return result;
    } catch (error) {
      this.phase = 'error';
      this.error = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  async download(): Promise<UpdateStatus> {
    if (this.task !== null) return this.status();
    if (this.result === null || !this.result.hasUpdate) throw new Error('没有可下载的更新');
    if (!this.result.assetUrl || !this.result.assetName) {
      throw new Error('当前 Release 没有匹配的安装包资产');
    }
    if (this.filePath !== null) return this.status();

    const destination = path.join(this.downloadDir, this.result.assetName);
    this.phase = 'downloading';
    this.progress = 0;
    this.downloadedBytes = 0;
    this.totalBytes = this.result.assetSize ?? null;
    this.error = null;
    const task = this.update.downloadAsset(
      {
        url: this.result.assetUrl,
        size: this.result.assetSize ?? null,
        digest: this.result.assetDigest ?? null,
      },
      destination,
      (downloaded, total) => {
        this.downloadedBytes = downloaded;
        this.totalBytes = total;
        this.progress = total !== null && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
      },
    ).then(() => {
      this.filePath = destination;
      this.phase = 'downloaded';
      this.progress = 100;
      this.source = 'github';
      this.packageMode = this.mode;
      this.verified = this.result?.assetDigest != null;
    }).catch((error: unknown) => {
      this.phase = 'error';
      this.error = error instanceof Error ? error.message : String(error);
      throw error;
    }).finally(() => {
      this.task = null;
    });
    this.task = task;
    await task;
    return this.status();
  }

  async importPackage(filePath: string, fileName: string): Promise<UpdateStatus> {
    this.phase = 'checking';
    this.error = null;
    try {
      const mode = packageModeOf(fileName);
      if (mode === null) throw new Error('更新包名称不符合 CloudBox-Setup 或 CloudBox-Server 规则');
      if (mode !== this.mode) throw new Error('更新包类型与当前安装模式不匹配');
      const expected = await this.update.check(this.currentVersion, mode);
      if (!expected.hasUpdate) throw new Error('当前没有可安装的更新');
      if (!expected.assetName || expected.assetName.toLowerCase() !== fileName.toLowerCase()) {
        throw new Error('更新包与 GitHub 最新 Release 资产不匹配');
      }
      const hash = await sha256File(filePath);
      const digest = normalizedDigest(expected.assetDigest);
      if (digest === null) throw new Error('GitHub 未提供该更新包的 SHA-256，无法校验');
      if (digest !== hash) throw new Error('更新包 SHA-256 与 GitHub Release 不一致');
      const size = statSync(filePath).size;
      this.result = expected;
      this.filePath = filePath;
      this.phase = 'downloaded';
      this.progress = 100;
      this.downloadedBytes = size;
      this.totalBytes = size;
      this.error = null;
      this.checkedAt = Date.now();
      this.verified = true;
      this.sha256 = hash;
      this.source = 'manual';
      this.packageMode = mode;
      return this.status();
    } catch (error) {
      rmSync(filePath, { force: true });
      this.filePath = null;
      this.phase = 'error';
      this.error = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  async install(): Promise<UpdateStatus> {
    if (this.filePath === null) throw new Error('更新安装包尚未下载完成');
    this.phase = 'installing';
    this.error = null;
    try {
      await this.installHandler(this.filePath);
      this.phase = 'restarting';
      return this.status();
    } catch (error) {
      this.phase = 'error';
      this.error = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }
}
