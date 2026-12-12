import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { DdnsStatus } from '../../shared/ipcTypes.ts';
import type { DdnsConfig, DdnsConfigService } from './ddnsConfigService.ts';

export const DDNS_ERROR = {
  MISSING_BINARY: 'DDNS_MISSING_BINARY',
  INVALID_CONFIG: 'DDNS_INVALID_CONFIG',
  START_FAILED: 'DDNS_START_FAILED',
} as const;

export class DdnsError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DdnsError';
    this.code = code;
  }
}

const MAX_LOG_LINES = 300;
const MAX_RESTARTS = 5;

const PROVIDER_NAMES: Record<DdnsConfig['provider'], string> = {
  alidns: 'alidns',
  tencentcloud: 'tencentcloud',
  cloudflare: 'cloudflare',
  huaweicloud: 'huaweicloud',
};

export function resolveDdnsBinary(): string | null {
  const candidates = [
    path.join(process.resourcesPath ?? process.cwd(), 'bin', 'ddns-go.exe'),
    path.join(process.cwd(), 'resources', 'bin', 'ddns-go.exe'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function quote(value: string): string {
  return JSON.stringify(value);
}

async function findLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (typeof address === 'string' || address === null) {
        server.close();
        reject(new Error('无法分配 DDNS 本地端口'));
        return;
      }
      const port = address.port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function buildYaml(config: DdnsConfig): string {
  const domains = [config.domain].filter((value) => value !== '');
  const lines = [
    'dnsconf:',
    '  - name: ""',
    '    ipv4:',
    `      enable: ${config.ipv4 ? 'true' : 'false'}`,
    '      gettype: url',
    `      url: ${quote('https://myip4.ipip.net,https://ddns.oray.com/checkip,https://www.3322.org/dyndns/getip')}`,
    '      netinterface: ""',
    '      cmd: ""',
    '      domains:',
    ...domains.map((domain) => `        - ${quote(domain)}`),
    '    ipv6:',
    `      enable: ${config.ipv6 ? 'true' : 'false'}`,
    '      gettype: url',
    `      url: ${quote('https://myip6.ipip.net,https://ddns.oray.com/checkip')}`,
    '      netinterface: ""',
    '      cmd: ""',
    '      ipv6reg: ""',
    '      domains:',
    ...domains.map((domain) => `        - ${quote(domain)}`),
    '    dns:',
    `      name: ${quote(PROVIDER_NAMES[config.provider])}`,
    `      id: ${quote(config.provider === 'cloudflare' ? '' : config.secretId)}`,
    `      secret: ${quote(config.provider === 'cloudflare' ? config.secretId : config.secretKey)}`,
    '      extparam: ""',
    `    ttl: ${quote(config.ttl)}`,
    '    httpinterface: ""',
    'notallowwanaccess: true',
    'lang: zh',
    '',
  ];
  return lines.join('\n');
}

/**
 * ddns-go process manager.
 * WebUI is always bound to a random loopback port; the admin API proxies it.
 */
export class DdnsService {
  private readonly dataDir: string;
  private readonly configService: DdnsConfigService;
  private readonly binaryPath: string | null;
  private readonly configPath: string;
  private child: ChildProcess | null = null;
  private port: number | null = null;
  private logs: string[] = [];
  private error: string | null = null;
  private stopping = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartAttempts = 0;

  constructor(options: { dataDir: string; configService: DdnsConfigService; binaryPath?: string | null }) {
    this.dataDir = options.dataDir;
    this.configService = options.configService;
    this.binaryPath = options.binaryPath === undefined ? resolveDdnsBinary() : options.binaryPath;
    const configDir = path.join(options.dataDir, 'config');
    mkdirSync(configDir, { recursive: true });
    this.configPath = path.join(configDir, 'ddns-go.yaml');
  }

  getStatus(): DdnsStatus {
    return {
      available: this.binaryPath !== null,
      binaryPath: this.binaryPath,
      running: this.child !== null,
      pid: this.child?.pid ?? null,
      port: this.port,
      configPath: this.configPath,
      logs: [...this.logs],
      error: this.error,
      config: this.configService.view(),
    };
  }

  private writeConfig(): DdnsConfig {
    const raw = this.configService.getRaw();
    const config = this.configService.validate({
      provider: raw.provider,
      secretId: raw.secretId,
      secretKey: raw.secretKey,
      domain: raw.domain,
      ipv4: raw.ipv4,
      ipv6: raw.ipv6,
      ttl: raw.ttl,
    });
    const temporary = `${this.configPath}.tmp`;
    writeFileSync(temporary, buildYaml(config), { encoding: 'utf8', mode: 0o600 });
    try { chmodSync(temporary, 0o600); } catch { /* Windows */ }
    renameSync(temporary, this.configPath);
    try { chmodSync(this.configPath, 0o600); } catch { /* Windows */ }
    return config;
  }

  async start(auto = false): Promise<DdnsStatus> {
    if (this.child !== null) return this.getStatus();
    if (this.binaryPath === null) {
      throw new DdnsError(DDNS_ERROR.MISSING_BINARY, '未找到 ddns-go.exe。请将 ddns-go.exe 放入 resources/bin/ 后重启。');
    }
    if (this.stopping) throw new DdnsError(DDNS_ERROR.START_FAILED, 'DDNS 正在停止，请稍后再试');

    this.error = null;
    let config: DdnsConfig;
    try {
      config = this.writeConfig();
    } catch (error) {
      throw new DdnsError(DDNS_ERROR.INVALID_CONFIG, error instanceof Error ? error.message : String(error));
    }

    const port = await findLoopbackPort();
    this.port = port;
    this.appendLog(`[cloudbox] 启动 ddns-go：127.0.0.1:${port}`);
    const child = spawn(this.binaryPath, [
      '-l', `127.0.0.1:${port}`,
      '-f', '300',
      '-c', this.configPath,
    ], {
      cwd: this.dataDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    child.stdout?.on('data', (data: Buffer) => this.appendLog(data.toString('utf8')));
    child.stderr?.on('data', (data: Buffer) => this.appendLog(data.toString('utf8')));
    child.on('error', (error) => {
      this.error = error.message;
      this.appendLog(`[cloudbox] ddns-go 启动失败：${error.message}`);
      this.child = null;
      if (!this.stopping) this.scheduleRestart();
    });
    child.on('exit', (code, signal) => {
      const expected = this.stopping;
      this.child = null;
      this.port = null;
      this.appendLog(`[cloudbox] ddns-go 已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`);
      if (!expected) {
        this.error = `ddns-go 异常退出（code=${code ?? 'unknown'}）`;
        this.scheduleRestart();
      }
    });

    await new Promise((resolve) => setTimeout(resolve, 700));
    if (this.child === null) {
      throw new DdnsError(DDNS_ERROR.START_FAILED, this.error ?? 'ddns-go 未能保持运行，请查看日志与配置');
    }
    // Explicit starts reset the restart budget; auto-restarts keep counting.
    if (!auto) this.restartAttempts = 0;
    this.appendLog(`[cloudbox] ddns-go 服务商：${config.provider}，域名：${config.domain}`);
    return this.getStatus();
  }

  async stop(): Promise<DdnsStatus> {
    this.stopping = true;
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    if (child === null) {
      this.stopping = false;
      this.port = null;
      return this.getStatus();
    }
    this.appendLog('[cloudbox] 正在停止 ddns-go…');
    child.kill();
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once('exit', finish);
      const timer = setTimeout(() => {
        if (this.child !== null && child.pid !== undefined) {
          const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
          killer.on('exit', () => finish());
        }
        finish();
      }, 3_000);
      timer.unref?.();
    });
    this.child = null;
    this.port = null;
    this.stopping = false;
    this.restartAttempts = 0;
    return this.getStatus();
  }

  async restart(): Promise<DdnsStatus> {
    await this.stop();
    return this.start();
  }

  private scheduleRestart(): void {
    if (this.stopping || this.restartTimer !== null) return;
    if (this.restartAttempts >= MAX_RESTARTS) {
      this.appendLog('[cloudbox] ddns-go 连续异常退出次数过多，已停止自动重启');
      return;
    }
    const delay = Math.min(30_000, 1_000 * 2 ** this.restartAttempts);
    this.restartAttempts += 1;
    this.appendLog(`[cloudbox] ${delay}ms 后自动重启 ddns-go（第 ${this.restartAttempts} 次）`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.start(true).catch((error: unknown) => {
        this.error = error instanceof Error ? error.message : String(error);
        this.appendLog(`[cloudbox] 自动重启失败：${this.error}`);
        this.scheduleRestart();
      });
    }, delay);
    this.restartTimer.unref?.();
  }

  private appendLog(chunk: string): void {
    const lines = chunk
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);
    this.logs.push(...lines);
    if (this.logs.length > MAX_LOG_LINES) this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
  }
}
