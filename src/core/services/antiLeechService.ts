import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import geoip from 'geoip-lite';
import type { LowLevelSecurity } from '../../shared/lowLevelSecurity.ts';

export interface RawPeer {
  ip?: string;
  port?: string | number;
  peerId?: string;
  downloadSpeed?: string | number;
  uploadSpeed?: string | number;
  seeder?: string | boolean;
  progress?: string | number;
  peerClientName?: string;
}

export interface GuardedPeer {
  ip: string;
  port: number;
  peerId: string;
  downloadSpeed: number;
  uploadSpeed: number;
  seeder: boolean;
  progress: number;
  client: string;
  country: string;
  countryCode: string;
  blocked: boolean;
  blockReason: string | null;
}

export interface PeerBan {
  ip: string;
  reason: string;
  client: string;
  taskId: string;
}

interface PeerState {
  firstSeen: number;
  zeroDownloadSince: number;
  highUploadSince: number;
}

interface IpRange {
  start: number;
  end: number;
  label: string;
}

const THUNDER_PREFIX = /^-XL\d{4}-/i;
const KNOWN_PREFIXES: Array<[RegExp, string]> = [
  [/^-qB/i, 'qBittorrent'],
  [/^-TR/i, 'Transmission'],
  [/^-DE/i, 'Deluge'],
  [/^-UT/i, 'µTorrent'],
  [/^-BT/i, 'BitTorrent'],
  [/^-AZ/i, 'Vuze'],
  [/^-TX/i, 'Tixati'],
  [/^-LT/i, 'libtorrent'],
  [/^-SD/i, 'Thunder'],
  [THUNDER_PREFIX, '迅雷'],
  [/^-QQ/i, 'QQ旋风'],
  [/^A2-/i, 'aria2'],
];

function ipv4ToInt(value: string): number | null {
  const parts = value.trim().split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    result = (result * 256) + octet;
  }
  return result >>> 0;
}

function intToIpv4(value: number): string {
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.');
}

/** Parse the common eMule/P2P ipfilter.dat forms: range, CIDR, single address. */
export function parseIpFilter(text: string): IpRange[] {
  const ranges: IpRange[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').replace(/\/\/.*$/, '').trim();
    if (line === '') continue;
    let start: number | null = null;
    let end: number | null = null;
    let label = '';
    const cidr = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})(?:\s*,\s*(.*))?$/.exec(line);
    if (cidr) {
      start = ipv4ToInt(cidr[1]!);
      const bits = Number(cidr[2]);
      if (start === null || bits < 0 || bits > 32) continue;
      const size = bits === 0 ? 2 ** 32 : 2 ** (32 - bits);
      end = Math.min(0xffffffff, start + size - 1);
      label = (cidr[3] ?? '').trim();
    } else {
      const range = /^(\d{1,3}(?:\.\d{1,3}){3})\s*-\s*(\d{1,3}(?:\.\d{1,3}){3})(?:\s*,\s*(.*))?$/.exec(line);
      if (range) {
        start = ipv4ToInt(range[1]!);
        end = ipv4ToInt(range[2]!);
        label = (range[3] ?? '').trim();
      } else {
        const single = /^(\d{1,3}(?:\.\d{1,3}){3})(?:\s*,\s*(.*))?$/.exec(line);
        if (!single) continue;
        start = ipv4ToInt(single[1]!);
        end = start;
        label = (single[2] ?? '').trim();
      }
    }
    if (start === null || end === null || end < start) continue;
    const key = `${start}-${end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranges.push({ start, end, label: label.slice(0, 120) });
    if (ranges.length >= 200_000) break;
  }
  return ranges;
}

function parseNativeRules(text: string): string[] {
  const output: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').replace(/\/\/.*$/, '').trim();
    if (line === '') continue;
    const rule = line.split(',')[0]!.trim();
    const range = /^([0-9a-f:.]+)\s*-\s*([0-9a-f:.]+)$/i.exec(rule);
    if (range) {
      output.push(`${range[1]}-${range[2]}`);
    } else if (/^[0-9a-f:.]+(?:\/\d+)?$/i.test(rule)) {
      output.push(rule);
    }
    if (output.length >= 20_000) break;
  }
  return output;
}

export function parsePeerClient(peerId: string): string {
  const value = peerId.trim();
  if (value === '') return '未知客户端';
  const aria2 = /^A2-(\d+)-(\d+)-(\d+)/i.exec(value);
  if (aria2) return `aria2 ${aria2[1]}.${aria2[2]}.${aria2[3]}`;
  for (const [pattern, name] of KNOWN_PREFIXES) {
    if (!pattern.test(value)) continue;
    const version = value.replace(pattern, '').replace(/^-+/, '').match(/^\d+(?:\.\d+)*/)?.[0];
    return version ? `${name} ${version}` : name;
  }
  return '未知客户端';
}

export function isPeerIdBlacklisted(peerId: string): boolean {
  let value = peerId.trim();
  try { value = decodeURIComponent(value); } catch { /* keep raw */ }
  return THUNDER_PREFIX.test(value) || /^-QQ/i.test(value);
}

function rangeToCidrs(range: IpRange): string[] {
  const result: string[] = [];
  let start = range.start;
  let end = range.end;
  while (start <= end && result.length < 256) {
    let block = 32;
    while (block > 0) {
      const size = 2 ** (32 - (block - 1));
      if (start % size !== 0 || start + size - 1 > end) break;
      block -= 1;
    }
    result.push(`${intToIpv4(start)}/${block}`);
    start += 2 ** (32 - block);
  }
  return result;
}

export class AntiLeechService {
  private readonly dataDir: string;
  private readonly blocklistFile: string;
  private readonly states = new Map<string, PeerState>();
  private readonly dynamicRules = new Map<string, string>();
  private importedRanges: IpRange[] = [];
  private importedNativeRules: string[] = [];
  private importedText = '';
  private importedBytes = 0;

  constructor(options: { dataDir: string }) {
    this.dataDir = options.dataDir;
    this.blocklistFile = path.join(this.dataDir, 'downloads', 'ipfilter.dat');
  }

  get blocklistPath(): string {
    return this.blocklistFile;
  }

  async loadImported(): Promise<void> {
    try {
      this.importedText = await readFile(this.blocklistFile, 'utf8');
      this.importedBytes = Buffer.byteLength(this.importedText, 'utf8');
      this.importedRanges = parseIpFilter(this.importedText);
      this.importedNativeRules = parseNativeRules(this.importedText);
      await this.cleanupOldVersions();
    } catch {
      this.importedText = '';
      this.importedBytes = 0;
      this.importedRanges = [];
      this.importedNativeRules = [];
    }
  }

  hasImported(): boolean {
    return this.importedText.trim() !== '';
  }

  importedSize(): number {
    return this.importedBytes;
  }

  async importIpFilter(text: string): Promise<{ rules: number; bytes: number }> {
    const ranges = parseIpFilter(text);
    const nativeRules = parseNativeRules(text);
    const content = nativeRules.length === 0 ? '' : `${nativeRules.join('\n')}\n`;
    await mkdir(path.dirname(this.blocklistFile), { recursive: true });
    await writeFile(this.blocklistFile, content, 'utf8');
    this.importedText = content;
    this.importedBytes = Buffer.byteLength(content, 'utf8');
    this.importedRanges = ranges;
    this.importedNativeRules = nativeRules;
    await this.cleanupOldVersions();
    return { rules: Math.max(ranges.length, nativeRules.length), bytes: Buffer.byteLength(content) };
  }

  async cleanupOldVersions(): Promise<void> {
    const root = path.dirname(this.blocklistFile);
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile()) continue;
      if (entry.name === 'ipfilter.dat') continue;
      if (!/^ipfilter[.-].*\.dat$/i.test(entry.name)) continue;
      await rm(path.join(root, entry.name), { force: true }).catch(() => {});
    }
  }

  clearImported(): void {
    this.importedText = '';
    this.importedRanges = [];
    this.importedNativeRules = [];
  }

  isBlocked(ip: string): boolean {
    if (this.dynamicRules.has(ip)) return true;
    const value = ipv4ToInt(ip);
    if (value === null) return false;
    return this.importedRanges.some((range) => value >= range.start && value <= range.end);
  }

  private addDynamic(ip: string, reason: string): boolean {
    const normalized = ip.trim();
    if (normalized === '' || this.dynamicRules.has(normalized)) return false;
    if (this.dynamicRules.size >= 20_000) return false;
    this.dynamicRules.set(normalized, reason);
    return true;
  }

  getBlocklistRules(): string[] {
    const result: string[] = [];
    for (const ip of this.dynamicRules.keys()) result.push(ip);
    for (const rule of this.importedNativeRules) {
      result.push(rule);
      if (result.length >= 20_000) break;
    }
    return [...new Set(result)].slice(0, 20_000);
  }

  inspect(
    taskId: string,
    rows: RawPeer[],
    options: {
      low: Pick<LowLevelSecurity, 'downloadPeerBanUploadLimit' | 'downloadPeerBanSeconds'>;
      enabled?: boolean;
      now?: number;
    },
  ): { peers: GuardedPeer[]; bans: PeerBan[] } {
    const now = options.now ?? Date.now();
    const result: GuardedPeer[] = [];
    const bans: PeerBan[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const ip = String(row.ip ?? '').trim();
      if (ip === '') continue;
      const port = Number(row.port ?? 0);
      const peerId = String(row.peerId ?? '');
      const key = `${taskId}:${ip}:${port}`;
      const decodedPeerId = (() => { try { return decodeURIComponent(peerId); } catch { return peerId; } })();
      const client = String(row.peerClientName ?? '').trim() || parsePeerClient(decodedPeerId);
      const country = geoip.lookup(ip);
      const countryCode = country?.country ?? '';
      let countryName = countryCode;
      if (countryCode !== '') {
        try {
          countryName = new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(countryCode) ?? countryCode;
        } catch { /* keep code */ }
      }
      const downloadSpeed = Math.max(0, Number(row.downloadSpeed ?? 0));
      const uploadSpeed = Math.max(0, Number(row.uploadSpeed ?? 0));
      const seeder = row.seeder === true || row.seeder === 'true';
      const progressRaw = Number(row.progress ?? 0);
      const progress = Number.isFinite(progressRaw) ? Math.max(0, Math.min(1, progressRaw)) : 0;
      const enabled = options.enabled !== false;
      const clientBlacklisted = /迅雷|Thunder|QQ旋风/i.test(client);
      const blacklisted = enabled && (isPeerIdBlacklisted(peerId) || clientBlacklisted || this.dynamicRules.has(ip));
      let state = this.states.get(key);
      if (!state) {
        state = { firstSeen: now, zeroDownloadSince: 0, highUploadSince: 0 };
        this.states.set(key, state);
      }
      const zeroDownload = downloadSpeed === 0 && !seeder && progress <= 0.01;
      if (zeroDownload && uploadSpeed >= options.low.downloadPeerBanUploadLimit) {
        if (state.zeroDownloadSince === 0) state.zeroDownloadSince = now;
        if (state.highUploadSince === 0) state.highUploadSince = now;
      } else {
        state.zeroDownloadSince = 0;
        state.highUploadSince = 0;
      }
      const sustained = state.highUploadSince > 0
        && now - state.highUploadSince >= options.low.downloadPeerBanSeconds * 1_000;
      const behaviorBan = enabled && !blacklisted && sustained;
      const blockReason = blacklisted
        ? (isPeerIdBlacklisted(peerId) || clientBlacklisted ? 'Peer ID 黑名单' : 'IP 黑名单')
        : behaviorBan
          ? '持续零下载高上传'
          : null;
      if (blockReason !== null && this.addDynamic(ip, blockReason)) {
        bans.push({ ip, reason: blockReason, client, taskId });
      }
      if (blockReason !== null) {
        seen.add(ip);
        result.push({
          ip, port, peerId, downloadSpeed, uploadSpeed, seeder, progress, client,
          country: countryName || '未知',
          countryCode,
          blocked: true,
          blockReason,
        });
      } else {
        result.push({
          ip, port, peerId, downloadSpeed, uploadSpeed, seeder, progress, client,
          country: countryName || '未知',
          countryCode,
          blocked: false,
          blockReason: null,
        });
      }
    }
    for (const [key, state] of this.states) {
      if (!key.startsWith(`${taskId}:`)) continue;
      if (now - Math.max(state.firstSeen, state.highUploadSince) > 10 * 60_000) this.states.delete(key);
    }
    return { peers: result, bans };
  }

  async writeBlocklist(): Promise<void> {
    if (!existsSync(this.blocklistFile) && this.importedRanges.length === 0) return;
    await mkdir(path.dirname(this.blocklistFile), { recursive: true });
    const lines = this.getBlocklistRules();
    await writeFile(this.blocklistFile, `${lines.join('\n')}\n`, 'utf8');
  }

  /** Remove a dynamic ban list on shutdown; imported rules remain on disk. */
  resetDynamic(): void {
    this.dynamicRules.clear();
    this.states.clear();
  }

  revision(): string {
    return createHash('sha256').update(this.getBlocklistRules().join('\n')).digest('hex').slice(0, 12);
  }
}
