import { z } from 'zod';
import { DEFAULT_LOW_LEVEL_SECURITY, parseLowLevelSecurity, type LowLevelSecurity } from '../../shared/lowLevelSecurity.ts';
import { randomBytes } from 'node:crypto';
import type { SettingsRepository } from '../db/repositories/settingsRepo.ts';
import type { AuditService } from './auditService.ts';

interface SettingDefinitions {
  'server.online': { schema: z.ZodType<boolean>; fallback: boolean };
  'server.httpsEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'server.mtlsEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'server.port': { schema: z.ZodType<number>; fallback: number };
  'server.bind': { schema: z.ZodType<string>; fallback: string };
  'server.autoStart': { schema: z.ZodType<boolean>; fallback: boolean };
  'adminWeb.intranetOnly': { schema: z.ZodType<boolean>; fallback: boolean };
  'adminPersonalization.accentColor': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.accentColorDark': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.accentColorLight': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.accentColorAuto': { schema: z.ZodType<boolean>; fallback: boolean };
  'adminPersonalization.gradients.auto': { schema: z.ZodType<boolean>; fallback: boolean };
  'adminPersonalization.gradients.colorDark': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.gradients.colorLight': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.enabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'adminPersonalization.opacity': { schema: z.ZodType<number>; fallback: number };
  'adminPersonalization.opacitySecondary': { schema: z.ZodType<number>; fallback: number };
  'adminPersonalization.uiColorDark': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.uiColorLight': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.uiColorAuto': { schema: z.ZodType<boolean>; fallback: boolean };
  'adminPersonalization.maskEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'adminPersonalization.maskOpacity': { schema: z.ZodType<number>; fallback: number };
  'adminPersonalization.maskBlur': { schema: z.ZodType<number>; fallback: number };
  'adminPersonalization.backgroundDark': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.backgroundLight': { schema: z.ZodType<string>; fallback: string };
  'adminPersonalization.font': { schema: z.ZodType<string>; fallback: string };
  'system.updateRepo': { schema: z.ZodType<string>; fallback: string };
  'startup.autoStart': { schema: z.ZodType<boolean>; fallback: boolean };
  'startup.startInTray': { schema: z.ZodType<boolean>; fallback: boolean };
  'server.scheduleEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'server.scheduleStart': { schema: z.ZodType<string>; fallback: string };
  'server.scheduleEnd': { schema: z.ZodType<string>; fallback: string };
  'frp.syncWithServer': { schema: z.ZodType<boolean>; fallback: boolean };
  'security.sessionTtlHours': { schema: z.ZodType<number>; fallback: number };
  'security.adminIdleEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'security.adminIdleMinutes': { schema: z.ZodType<number>; fallback: number };
  'security.lowLevel': { schema: z.ZodType<string>; fallback: string };
  'security.mode': { schema: z.ZodType<'simple' | 'advanced'>; fallback: 'simple' | 'advanced' };
  'security.lockEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'security.maxLoginFailures': { schema: z.ZodType<number>; fallback: number };
  'security.lockBaseMinutes': { schema: z.ZodType<number>; fallback: number };
  'security.lockMaxMinutes': { schema: z.ZodType<number>; fallback: number };
  'security.ipLoginLimit': { schema: z.ZodType<number>; fallback: number };
  'security.ipWindowMinutes': { schema: z.ZodType<number>; fallback: number };
  'security.ipLockMinutes': { schema: z.ZodType<number>; fallback: number };
  'security.simpleRegisterLimit': { schema: z.ZodType<number>; fallback: number };
  'security.renameEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'security.renameLimit': { schema: z.ZodType<number>; fallback: number };
  'security.renameWindowHours': { schema: z.ZodType<number>; fallback: number };
  'security.renameLockHours': { schema: z.ZodType<number>; fallback: number };
  'security.capEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'security.capSecret': { schema: z.ZodType<string>; fallback: string };
  'security.capLoginFailures': { schema: z.ZodType<number>; fallback: number };
  'security.capRegistrationLimit': { schema: z.ZodType<number>; fallback: number };
  'security.capShareLimit': { schema: z.ZodType<number>; fallback: number };
  'security.policy': { schema: z.ZodType<string>; fallback: string };
  'maxConcurrentExtractions': { schema: z.ZodType<number>; fallback: number };
  'maxConcurrentScans': { schema: z.ZodType<number>; fallback: number };
  'maxConcurrentHeavyPreviews': { schema: z.ZodType<number>; fallback: number };
  'maxConcurrentPreviewsPerUser': { schema: z.ZodType<number>; fallback: number };
  'maxLogSizeMB': { schema: z.ZodType<number>; fallback: number };
  'cacheCleanup.autoEnabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'cacheCleanup.intervalHours': { schema: z.ZodType<number>; fallback: number };
  'upload.maxFileBytes': { schema: z.ZodType<number>; fallback: number };
  'frp.enabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'ddns.enabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'ddns.syncWithServer': { schema: z.ZodType<boolean>; fallback: boolean };
  'ddns.provider': { schema: z.ZodType<string>; fallback: string };
  'ddns.secretId': { schema: z.ZodType<string>; fallback: string };
  'ddns.secretKey': { schema: z.ZodType<string>; fallback: string };
  'ddns.domain': { schema: z.ZodType<string>; fallback: string };
  'ddns.ipv4': { schema: z.ZodType<boolean>; fallback: boolean };
  'ddns.ipv6': { schema: z.ZodType<boolean>; fallback: boolean };
  'ddns.ttl': { schema: z.ZodType<string>; fallback: string };
  'frp.serverAddr': { schema: z.ZodType<string>; fallback: string };
  'frp.serverPort': { schema: z.ZodType<number>; fallback: number };
  'frp.remotePort': { schema: z.ZodType<number>; fallback: number };
  'frp.token': { schema: z.ZodType<string>; fallback: string };
  'frp.user': { schema: z.ZodType<string>; fallback: string };
  'frp.proxyName': { schema: z.ZodType<string>; fallback: string };
  'frp.tunnelType': { schema: z.ZodType<'tcp' | 'http' | 'https'>; fallback: 'tcp' };
  'frp.customDomain': { schema: z.ZodType<string>; fallback: string };
  'frp.proxyProtocol': { schema: z.ZodType<boolean>; fallback: boolean };
  'frp.healthCheckMux': { schema: z.ZodType<boolean>; fallback: boolean };
  'ca.installed': { schema: z.ZodType<boolean>; fallback: boolean };
  allow_public_registration: { schema: z.ZodType<boolean>; fallback: boolean };
  'network.trustProxy': { schema: z.ZodType<boolean>; fallback: boolean };
  'network.baseDomain': { schema: z.ZodType<string>; fallback: string };
  allow_user_preview_image: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_preview_video: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_preview_pdf: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_preview_office: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_extract: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_scan: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_compress: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_download: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_bt: { schema: z.ZodType<boolean>; fallback: boolean };
  'download.fileAllocation': { schema: z.ZodType<'none' | 'trunc'>; fallback: 'none' | 'trunc' };
  'download.btLpd': { schema: z.ZodType<boolean>; fallback: boolean };
  'download.antiLeech': { schema: z.ZodType<boolean>; fallback: boolean };
  'download.extraTrackers': { schema: z.ZodType<string>; fallback: string };
  'download.proxyUrl': { schema: z.ZodType<string>; fallback: string };
  allow_user_direct_share: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_archive_preview: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_guest_mode: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_webdav: { schema: z.ZodType<boolean>; fallback: boolean };
  allow_user_certificate: { schema: z.ZodType<boolean>; fallback: boolean };
  'user.defaultQuotaBytes': { schema: z.ZodType<number>; fallback: number };
  'scan.enabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'scan.mode': { schema: z.ZodType<'api' | 'local'>; fallback: 'api' | 'local' };
  'scan.api_key': { schema: z.ZodType<string>; fallback: string };
  'scan.localMaxBytes': { schema: z.ZodType<number>; fallback: number };
  'scan.localTimeoutSeconds': { schema: z.ZodType<number>; fallback: number };
  'scan.local_path': { schema: z.ZodType<string>; fallback: string };
  'ai.enabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'ai.mode': { schema: z.ZodType<'admin' | 'user'>; fallback: 'admin' | 'user' };
  'ai.admin_base_url': { schema: z.ZodType<string>; fallback: string };
  'ai.admin_api_key': { schema: z.ZodType<string>; fallback: string };
  'ai.admin_model': { schema: z.ZodType<string>; fallback: string };
  'ai.user_daily_limit': { schema: z.ZodType<number>; fallback: number };
  'hosting.enabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'hosting.mode': { schema: z.ZodType<'auto' | 'public'>; fallback: 'auto' | 'public' };
  'guest.addressMode': { schema: z.ZodType<'auto' | 'public'>; fallback: 'auto' | 'public' };
  'guest.base_url': { schema: z.ZodType<string>; fallback: string };
  'webdav.addressMode': { schema: z.ZodType<'auto' | 'public'>; fallback: 'auto' | 'public' };
  'webdav.base_url': { schema: z.ZodType<string>; fallback: string };
  'share.addressMode': { schema: z.ZodType<'auto' | 'public'>; fallback: 'auto' | 'public' };
  'share.base_url': { schema: z.ZodType<string>; fallback: string };
  'hosting.base_url': { schema: z.ZodType<string>; fallback: string };
  'mail.enabled': { schema: z.ZodType<boolean>; fallback: boolean };
  'mail.host': { schema: z.ZodType<string>; fallback: string };
  'mail.port': { schema: z.ZodType<number>; fallback: number };
  'mail.secure': { schema: z.ZodType<boolean>; fallback: boolean };
  'mail.user': { schema: z.ZodType<string>; fallback: string };
  'mail.pass': { schema: z.ZodType<string>; fallback: string };
  'mail.from': { schema: z.ZodType<string>; fallback: string };
  'mail.to': { schema: z.ZodType<string>; fallback: string };
  'mail.eventUserRegistered': { schema: z.ZodType<boolean>; fallback: boolean };
  'mail.eventSecurityAlert': { schema: z.ZodType<boolean>; fallback: boolean };
  'mail.eventSecurityLimit': { schema: z.ZodType<boolean>; fallback: boolean };
  'mail.eventResourceAlert': { schema: z.ZodType<boolean>; fallback: boolean };
  'mail.eventSystemError': { schema: z.ZodType<boolean>; fallback: boolean };
}

const DEFINITIONS: SettingDefinitions = {
  'server.online': { schema: z.boolean(), fallback: false },
  'server.httpsEnabled': { schema: z.boolean(), fallback: false },
  'server.mtlsEnabled': { schema: z.boolean(), fallback: false },
  'server.port': { schema: z.number().int().min(1024).max(65_535), fallback: 8686 },
  'server.bind': { schema: z.string().min(1), fallback: '::' },
  'server.autoStart': { schema: z.boolean(), fallback: false },
  'adminWeb.intranetOnly': { schema: z.boolean(), fallback: true },
  'system.updateRepo': { schema: z.string().min(3).max(200), fallback: 'xiaoxiaoship/CloudBox' },
  'startup.autoStart': { schema: z.boolean(), fallback: false },
  'startup.startInTray': { schema: z.boolean(), fallback: false },
  'server.scheduleEnabled': { schema: z.boolean(), fallback: false },
  'server.scheduleStart': { schema: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), fallback: '08:00' },
  'server.scheduleEnd': { schema: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), fallback: '22:00' },
  'frp.syncWithServer': { schema: z.boolean(), fallback: false },
  'security.sessionTtlHours': { schema: z.number().int().min(1).max(8760), fallback: 168 },
  'security.adminIdleEnabled': { schema: z.boolean(), fallback: true },
  'security.adminIdleMinutes': { schema: z.number().int().min(1).max(1440), fallback: 30 },
  'security.lowLevel': { schema: z.string().max(50_000), fallback: JSON.stringify(DEFAULT_LOW_LEVEL_SECURITY) },
  'security.mode': { schema: z.enum(['simple', 'advanced']), fallback: 'advanced' },
  'security.lockEnabled': { schema: z.boolean(), fallback: true },
  'security.maxLoginFailures': { schema: z.number().int().min(3).max(50), fallback: 5 },
  'security.lockBaseMinutes': { schema: z.number().int().min(1).max(1440), fallback: 1 },
  'security.lockMaxMinutes': { schema: z.number().int().min(1).max(10080), fallback: 60 },
  'security.ipLoginLimit': { schema: z.number().int().min(1).max(10000), fallback: 30 },
  'security.ipWindowMinutes': { schema: z.number().int().min(1).max(1440), fallback: 15 },
  'security.ipLockMinutes': { schema: z.number().int().min(1).max(1440), fallback: 15 },
  'security.simpleRegisterLimit': { schema: z.number().int().min(1).max(1000), fallback: 2 },
  'security.renameEnabled': { schema: z.boolean(), fallback: true },
  'security.renameLimit': { schema: z.number().int().min(1).max(100), fallback: 1 },
  'security.renameWindowHours': { schema: z.number().int().min(1).max(8760), fallback: 24 },
  'security.renameLockHours': { schema: z.number().int().min(1).max(8760), fallback: 24 },
  'security.capEnabled': { schema: z.boolean(), fallback: true },
  'security.capSecret': { schema: z.string().min(32), fallback: randomBytes(32).toString('hex') },
  'security.capLoginFailures': { schema: z.number().int().min(1).max(100), fallback: 3 },
  'security.capRegistrationLimit': { schema: z.number().int().min(1).max(100), fallback: 2 },
  'security.capShareLimit': { schema: z.number().int().min(1).max(100), fallback: 10 },
  'security.policy': { schema: z.string().max(50_000), fallback: '' },
  'maxConcurrentExtractions': { schema: z.number().int().min(1).max(1000), fallback: 10 },
  'maxConcurrentScans': { schema: z.number().int().min(1).max(1000), fallback: 10 },
  'maxConcurrentHeavyPreviews': { schema: z.number().int().min(1).max(1000), fallback: 10 },
  'maxConcurrentPreviewsPerUser': { schema: z.number().int().min(1).max(1000), fallback: 10 },
  'maxLogSizeMB': { schema: z.number().int().min(1).max(100000), fallback: 100 },
  'cacheCleanup.autoEnabled': { schema: z.boolean(), fallback: false },
  'cacheCleanup.intervalHours': { schema: z.number().int().min(1).max(720), fallback: 24 },
  'upload.maxFileBytes': { schema: z.number().int().min(1), fallback: 2 * 1024 ** 3 },
  'frp.enabled': { schema: z.boolean(), fallback: false },
  'ddns.enabled': { schema: z.boolean(), fallback: false },
  'ddns.syncWithServer': { schema: z.boolean(), fallback: false },
  'ddns.provider': { schema: z.string().max(32), fallback: 'alidns' },
  'ddns.secretId': { schema: z.string().max(2000), fallback: '' },
  'ddns.secretKey': { schema: z.string().max(2000), fallback: '' },
  'ddns.domain': { schema: z.string().max(253), fallback: '' },
  'ddns.ipv4': { schema: z.boolean(), fallback: true },
  'ddns.ipv6': { schema: z.boolean(), fallback: false },
  'ddns.ttl': { schema: z.string().max(10), fallback: '600' },
  'frp.serverAddr': { schema: z.string().max(255), fallback: '' },
  'frp.serverPort': { schema: z.number().int().min(1).max(65_535), fallback: 7000 },
  'frp.remotePort': { schema: z.number().int().min(0).max(65_535), fallback: 0 },
  'frp.token': { schema: z.string().max(255), fallback: '' },
  'frp.user': { schema: z.string().max(255), fallback: '' },
  'frp.proxyName': { schema: z.string().max(64), fallback: 'cloudbox' },
  'frp.tunnelType': { schema: z.enum(['tcp', 'http', 'https']), fallback: 'tcp' },
  'frp.customDomain': { schema: z.string().max(253), fallback: '' },
  'frp.proxyProtocol': { schema: z.boolean(), fallback: true },
  'frp.healthCheckMux': { schema: z.boolean(), fallback: false },
  'ca.installed': { schema: z.boolean(), fallback: false },
  allow_public_registration: { schema: z.boolean(), fallback: false },
  'network.trustProxy': { schema: z.boolean(), fallback: false },
  'network.baseDomain': { schema: z.string().max(255), fallback: '' },
    'adminPersonalization.accentColor': { schema: z.string().max(16), fallback: '' },
    'adminPersonalization.accentColorDark': { schema: z.string().max(16), fallback: '' },
    'adminPersonalization.accentColorLight': { schema: z.string().max(16), fallback: '' },
    'adminPersonalization.accentColorAuto': { schema: z.boolean(), fallback: false },
    'adminPersonalization.gradients.auto': { schema: z.boolean(), fallback: false },
    'adminPersonalization.gradients.colorDark': { schema: z.string().max(16), fallback: '' },
    'adminPersonalization.gradients.colorLight': { schema: z.string().max(16), fallback: '' },
    'adminPersonalization.enabled': { schema: z.boolean(), fallback: true },
  'adminPersonalization.opacity': { schema: z.number().min(0.4).max(1), fallback: 1 },
  'adminPersonalization.opacitySecondary': { schema: z.number().min(0.4).max(1), fallback: 1 },
  'adminPersonalization.uiColorDark': { schema: z.string().max(16), fallback: '' },
  'adminPersonalization.uiColorLight': { schema: z.string().max(16), fallback: '' },
  'adminPersonalization.uiColorAuto': { schema: z.boolean(), fallback: false },
  'adminPersonalization.maskEnabled': { schema: z.boolean(), fallback: false },
  'adminPersonalization.maskOpacity': { schema: z.number().min(0).max(1), fallback: 0.35 },
  'adminPersonalization.maskBlur': { schema: z.number().min(0).max(40), fallback: 8 },
  'adminPersonalization.backgroundDark': { schema: z.string().max(4000), fallback: '' },
  'adminPersonalization.backgroundLight': { schema: z.string().max(4000), fallback: '' },
  'adminPersonalization.font': { schema: z.string().max(4000), fallback: '' },
  allow_user_preview_image: { schema: z.boolean(), fallback: true },
  allow_user_preview_video: { schema: z.boolean(), fallback: true },
  allow_user_preview_pdf: { schema: z.boolean(), fallback: true },
  allow_user_preview_office: { schema: z.boolean(), fallback: true },
  allow_user_extract: { schema: z.boolean(), fallback: true },
  allow_user_scan: { schema: z.boolean(), fallback: true },
  allow_user_compress: { schema: z.boolean(), fallback: true },
  allow_user_download: { schema: z.boolean(), fallback: true },
  allow_user_bt: { schema: z.boolean(), fallback: false },
  'download.fileAllocation': { schema: z.enum(['none', 'trunc']), fallback: 'none' },
  'download.btLpd': { schema: z.boolean(), fallback: false },
  'download.antiLeech': { schema: z.boolean(), fallback: true },
  'download.extraTrackers': { schema: z.string().max(4000), fallback: '' },
  'download.proxyUrl': { schema: z.string().max(500), fallback: '' },
  allow_user_direct_share: { schema: z.boolean(), fallback: true },
  allow_user_archive_preview: { schema: z.boolean(), fallback: true },
  allow_guest_mode: { schema: z.boolean(), fallback: false },
  allow_user_webdav: { schema: z.boolean(), fallback: false },
  allow_user_certificate: { schema: z.boolean(), fallback: true },
  'user.defaultQuotaBytes': { schema: z.number().int().min(0).max(1024 ** 5), fallback: 5 * 1024 ** 3 },
  'scan.enabled': { schema: z.boolean(), fallback: false },
  'scan.mode': { schema: z.enum(['api', 'local']), fallback: 'local' },
  'scan.api_key': { schema: z.string().max(256), fallback: '' },
  'scan.local_path': { schema: z.string().max(500), fallback: '' },
  'scan.localMaxBytes': { schema: z.number().int().min(1), fallback: 100 * 1024 ** 2 },
  'scan.localTimeoutSeconds': { schema: z.number().int().min(1).max(3600), fallback: 300 },
  'ai.enabled': { schema: z.boolean(), fallback: false },
  'ai.mode': { schema: z.enum(['admin', 'user']), fallback: 'admin' },
  'ai.admin_base_url': { schema: z.string().max(500), fallback: '' },
  'ai.admin_api_key': { schema: z.string().max(2000), fallback: '' },
  'ai.admin_model': { schema: z.string().max(200), fallback: 'gpt-4o-mini' },
  'ai.user_daily_limit': { schema: z.number().int().min(1).max(10_000), fallback: 50 },
  'hosting.enabled': { schema: z.boolean(), fallback: false },
  'hosting.mode': { schema: z.enum(['auto', 'public']), fallback: 'auto' },
  'guest.addressMode': { schema: z.enum(['auto', 'public']), fallback: 'auto' },
  'guest.base_url': { schema: z.string().max(500), fallback: '' },
  'webdav.addressMode': { schema: z.enum(['auto', 'public']), fallback: 'auto' },
  'webdav.base_url': { schema: z.string().max(500), fallback: '' },
  'share.addressMode': { schema: z.enum(['auto', 'public']), fallback: 'auto' },
  'share.base_url': { schema: z.string().max(500), fallback: '' },
  'hosting.base_url': { schema: z.string().max(500), fallback: '' },
  'mail.enabled': { schema: z.boolean(), fallback: false },
  'mail.host': { schema: z.string().max(255), fallback: '' },
  'mail.port': { schema: z.number().int().min(1).max(65_535), fallback: 587 },
  'mail.secure': { schema: z.boolean(), fallback: false },
  'mail.user': { schema: z.string().max(255), fallback: '' },
  'mail.pass': { schema: z.string().max(2000), fallback: '' },
  'mail.from': { schema: z.string().max(255), fallback: '' },
  'mail.to': { schema: z.string().max(500), fallback: '' },
  'mail.eventUserRegistered': { schema: z.boolean(), fallback: true },
  'mail.eventSecurityAlert': { schema: z.boolean(), fallback: true },
  'mail.eventSecurityLimit': { schema: z.boolean(), fallback: true },
  'mail.eventResourceAlert': { schema: z.boolean(), fallback: true },
  'mail.eventSystemError': { schema: z.boolean(), fallback: true },
};

export type SettingKey = keyof SettingDefinitions;
export type SettingValue<K extends SettingKey> = z.infer<SettingDefinitions[K]['schema']>;

/**
 * 设置读写统一入口：每个 key 自带 zod 校验与默认值。
 * 数据库里的值损坏时回退默认值而不是让服务崩溃。
 */
export class SettingsService {
  private readonly repo: SettingsRepository;
  private readonly now: () => number;

  private readonly audit: AuditService | null;

  constructor(repo: SettingsRepository, now: () => number = Date.now, audit: AuditService | null = null) {
    this.repo = repo;
    this.now = now;
    this.audit = audit;
    // Persist the Cap signing secret once; otherwise a restart would invalidate
    // every challenge/token generated with the random fallback.
    if (this.repo.get('security.capSecret') === null) {
      this.set('security.capSecret', randomBytes(32).toString('hex'), null);
    }
  }

  getLowLevel(): LowLevelSecurity {
    return parseLowLevelSecurity(this.get('security.lowLevel'));
  }

  get<K extends SettingKey>(key: K): SettingValue<K> {
    const definition = DEFINITIONS[key];
    const raw = this.repo.get(key);
    if (raw === null) return definition.fallback as SettingValue<K>;

    try {
      const parsed = definition.schema.safeParse(JSON.parse(raw));
      return (parsed.success ? parsed.data : definition.fallback) as SettingValue<K>;
    } catch {
      return definition.fallback as SettingValue<K>;
    }
  }

  set<K extends SettingKey>(key: K, value: SettingValue<K>, updatedBy: number | null = null): void {
    const parsed = DEFINITIONS[key].schema.safeParse(value);
    if (!parsed.success) {
      throw new Error(`设置项 ${key} 的值非法：${parsed.error.issues[0]?.message ?? '未知错误'}`);
    }
    this.repo.set(key, JSON.stringify(parsed.data), updatedBy, this.now());
    if (updatedBy !== null && this.audit !== null) {
      this.audit.record({
        actorType: 'admin',
        actorId: updatedBy,
        action: 'settings.update',
        result: 'success',
        targetType: 'setting',
        targetId: key,
      });
    }
  }

  /** 供管理端展示全部设置（原始值） */
  resetUserConfig(updatedBy: number | null = null): string[] {
    const prefixes = ['security.', 'scan.', 'ai.', 'mail.', 'hosting.', 'allow_', 'maxConcurrent', 'maxLog'];
    const changed: string[] = [];
    for (const key of Object.keys(DEFINITIONS) as SettingKey[]) {
      if (key === 'security.capSecret') continue;
      if (!prefixes.some((prefix) => key.startsWith(prefix))) continue;
      this.set(key, DEFINITIONS[key].fallback as SettingValue<SettingKey>, updatedBy);
      changed.push(key);
    }
    return changed;
  }

  list(): Array<{ key: string; value: unknown; updatedAt: number; updatedBy: number | null }> {
    return this.repo.getAll().map((entry) => {
      let value: unknown = entry.value;
      try {
        value = JSON.parse(entry.value);
      } catch {
        // 保留原始字符串，管理端可看到损坏值
      }
      return { key: entry.key, value, updatedAt: entry.updatedAt, updatedBy: entry.updatedBy };
    });
  }
}
