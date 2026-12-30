import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { UserRepository } from '../db/repositories/userRepo.ts';
import type { SessionUser } from '../types/models.ts';
import { toSessionUser } from '../types/models.ts';
import type { SettingsService } from './settingsService.ts';

export interface WebdavRecord {
  userId: number;
  token: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /** 0 means unlimited. */
  expiresAt: number;
}

export interface WebdavStatus {
  available: boolean;
  enabled: boolean;
  username: string;
  token: string | null;
  expiresAt: number | null;
  url?: string;
}

export type WebdavAuthResult =
  | { ok: true; user: SessionUser; record: WebdavRecord }
  | { ok: false; code: 'invalid' | 'disabled' };

export class WebdavError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = 'WebdavError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * Per-user WebDAV credentials. Like guest links this is a small server-side
 * JSON store, not a core database table, so no core user data is modified.
 */
export class WebdavService {
  private readonly users: UserRepository;
  private readonly settings: SettingsService;
  private readonly now: () => number;
  private readonly storeFile: string;
  private readonly records = new Map<number, WebdavRecord>();

  constructor(options: { users: UserRepository; settings: SettingsService; storageRoot: string; now?: () => number }) {
    this.users = options.users;
    this.settings = options.settings;
    this.now = options.now ?? Date.now;
    this.storeFile = path.join(options.storageRoot, '.webdav-tokens.json');
    this.load();
  }

  isAvailable(): boolean {
    return this.settings.get('allow_user_webdav') === true;
  }

  status(user: SessionUser): WebdavStatus {
    const record = this.records.get(user.id);
    const active = this.isAvailable() && record?.enabled === true
      && !(record.expiresAt > 0 && this.now() > record.expiresAt);
    return {
      available: this.isAvailable(),
      enabled: active,
      username: user.username,
      token: active ? record!.token : null,
      expiresAt: active && record!.expiresAt > 0 ? record!.expiresAt : null,
    };
  }

  enable(user: SessionUser): WebdavStatus {
    this.requireAvailable();
    const now = this.now();
    const existing = this.records.get(user.id);
    const ttlHours = this.settings.getLowLevel().webdavTokenTtlHours;
    const expired = existing !== undefined && existing.expiresAt > 0 && now > existing.expiresAt;
    const record: WebdavRecord = existing === undefined
      ? { userId: user.id, token: this.newToken(), enabled: true, createdAt: now, updatedAt: now, expiresAt: this.expiry(now, ttlHours) }
      : expired
        ? { ...existing, token: this.newToken(), enabled: true, updatedAt: now, expiresAt: this.expiry(now, ttlHours) }
        : { ...existing, enabled: true, updatedAt: now, expiresAt: this.expiry(now, ttlHours) };
    this.records.set(user.id, record);
    this.save();
    return this.status(user);
  }

  disable(user: SessionUser): WebdavStatus {
    const existing = this.records.get(user.id);
    if (existing !== undefined) {
      this.records.set(user.id, { ...existing, enabled: false, updatedAt: this.now() });
      this.save();
    }
    return this.status(user);
  }

  resetToken(user: SessionUser): WebdavStatus {
    this.requireAvailable();
    const now = this.now();
    const existing = this.records.get(user.id);
    const record: WebdavRecord = {
      userId: user.id,
      token: this.newToken(),
      enabled: true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: this.expiry(now, this.settings.getLowLevel().webdavTokenTtlHours),
    };
    this.records.set(user.id, record);
    this.save();
    return this.status(user);
  }

  remove(user: SessionUser): boolean {
    const removed = this.records.delete(user.id);
    if (removed) this.save();
    return removed;
  }

  /** HTTP Basic Auth uses username + the dedicated WebDAV token, never login password. */
  authenticate(username: string, token: string): WebdavAuthResult {
    if (!this.isAvailable()) return { ok: false, code: 'disabled' };
    if (typeof username !== 'string' || typeof token !== 'string' || token.length > 512) return { ok: false, code: 'invalid' };
    const recordUser = this.users.findByUsername(username);
    if (recordUser === null || recordUser.status !== 'active') return { ok: false, code: 'invalid' };
    const record = this.records.get(recordUser.id);
    if (record === undefined || !this.safeTokenEqual(record.token, token)) return { ok: false, code: 'invalid' };
    if (record.expiresAt > 0 && this.now() > record.expiresAt) return { ok: false, code: 'invalid' };
    if (!record.enabled) return { ok: false, code: 'disabled' };
    return { ok: true, user: toSessionUser(recordUser), record };
  }

  private requireAvailable(): void {
    if (!this.isAvailable()) throw new WebdavError('WEBDAV_DISABLED', '管理员已关闭 WebDAV 功能', 403);
  }

  private newToken(): string {
    return randomBytes(32).toString('hex');
  }

  private expiry(now: number, ttlHours: number): number {
    return ttlHours > 0 ? now + ttlHours * 3_600_000 : 0;
  }

  private safeTokenEqual(expected: string, actual: string): boolean {
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(actual, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private load(): void {
    if (!existsSync(this.storeFile)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.storeFile, 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const value of parsed) {
        if (typeof value !== 'object' || value === null) continue;
        const row = value as Partial<WebdavRecord>;
        if (!Number.isSafeInteger(row.userId) || (row.userId ?? 0) <= 0) continue;
        if (typeof row.token !== 'string' || !/^[a-f0-9]{64}$/.test(row.token)) continue;
        this.records.set(row.userId as number, {
          userId: row.userId as number,
          token: row.token,
          enabled: row.enabled === true,
          createdAt: typeof row.createdAt === 'number' ? Math.trunc(row.createdAt) : this.now(),
          updatedAt: typeof row.updatedAt === 'number' ? Math.trunc(row.updatedAt) : this.now(),
          expiresAt: typeof row.expiresAt === 'number' ? Math.trunc(row.expiresAt) : 0,
        });
      }
    } catch {
      // A corrupt token store simply means no WebDAV credentials.
    }
  }

  private save(): void {
    writeFileSync(this.storeFile, JSON.stringify([...this.records.values()], null, 2), { encoding: 'utf8', mode: 0o600 });
  }
}
