import nodemailer from 'nodemailer';
import type { EventBus } from './eventBus.ts';
import type { SettingsService } from './settingsService.ts';
import { maskSecret, type SecretBox } from '../security/secretBox.ts';
import { logger } from '../../shared/logger.ts';

export interface MailMessage {
  to: string;
  from: string;
  subject: string;
  text: string;
}

export interface MailTransport {
  send(message: MailMessage): Promise<void>;
}

export interface MailSettingsInput {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass?: string;
  from: string;
  to: string;
  eventUserRegistered: boolean;
  eventSecurityAlert: boolean;
  eventSecurityLimit: boolean;
  eventResourceAlert: boolean;
  eventSystemError: boolean;
}

const SUBJECTS: Record<string, string> = {
  'user.registered': 'CloudBox：新用户注册',
  'security.alert': 'CloudBox：安全告警',
  'security.limit': 'CloudBox：安全限制已触发',
  'resource.alert': 'CloudBox：本地资源告警',
  'system.error': 'CloudBox：系统严重错误',
};

function formatBytesForMail(value: unknown): string {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let current = bytes / 1024;
  let index = 0;
  while (current >= 1024 && index < units.length - 1) {
    current /= 1024;
    index += 1;
  }
  return `${current.toFixed(current >= 100 ? 0 : 1)} ${units[index] ?? 'TB'}`;
}

export class MailService {
  private readonly settings: SettingsService;
  private readonly secrets: SecretBox;
  private readonly events: EventBus;
  private readonly transport: MailTransport | null;
  private readonly cooldowns = new Map<string, number>();
  private readonly queue = new Set<Promise<void>>();
  private readonly now: () => number;

  constructor(options: {
    settings: SettingsService;
    secrets: SecretBox;
    events: EventBus;
    transport?: MailTransport;
    now?: () => number;
  }) {
    this.settings = options.settings;
    this.secrets = options.secrets;
    this.events = options.events;
    this.transport = options.transport ?? null;
    this.now = options.now ?? Date.now;

    this.events.on('user.registered', (payload) => this.notify('user.registered', payload));
    this.events.on('security.alert', (payload) => this.notify('security.alert', payload));
    this.events.on('security.limit', (payload) => this.notify('security.limit', payload));
    this.events.on('resource.alert', (payload) => this.notify('resource.alert', payload));
    this.events.on('system.error', (payload) => this.notify('system.error', payload));
  }

  private transportForConfig(): MailTransport {
    if (this.transport !== null) return this.transport;
    const pass = this.secrets.decrypt(this.settings.get('mail.pass'));
    const user = this.settings.get('mail.user');
    if (user && !pass) throw new Error('SMTP 密码未配置或无法解密，请在“功能控制 → 邮件通知”中重新填写授权码');
    const transport = nodemailer.createTransport({
      host: this.settings.get('mail.host'),
      port: this.settings.get('mail.port'),
      secure: this.settings.get('mail.secure'),
      ...(user ? { auth: { user, pass } } : {}),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    return {
      async send(message) {
        await transport.sendMail(message);
      },
    };
  }

  adminSettings(): Record<string, unknown> {
    const pass = this.secrets.decrypt(this.settings.get('mail.pass'));
    return {
      enabled: this.settings.get('mail.enabled'),
      host: this.settings.get('mail.host'),
      port: this.settings.get('mail.port'),
      secure: this.settings.get('mail.secure'),
      user: this.settings.get('mail.user'),
      from: this.settings.get('mail.from'),
      to: this.settings.get('mail.to'),
      hasPass: pass !== '',
      passMasked: maskSecret(pass),
      events: {
        userRegistered: this.settings.get('mail.eventUserRegistered'),
        securityAlert: this.settings.get('mail.eventSecurityAlert'),
        securityLimit: this.settings.get('mail.eventSecurityLimit'),
        resourceAlert: this.settings.get('mail.eventResourceAlert'),
        systemError: this.settings.get('mail.eventSystemError'),
      },
    };
  }

  save(input: MailSettingsInput): Record<string, unknown> {
    this.settings.set('mail.enabled', input.enabled, null);
    this.settings.set('mail.host', input.host.trim(), null);
    this.settings.set('mail.port', input.port, null);
    this.settings.set('mail.secure', input.secure, null);
    this.settings.set('mail.user', input.user.trim(), null);
    if (input.pass && !input.pass.includes('***')) {
      this.settings.set('mail.pass', this.secrets.encrypt(input.pass.trim()), null);
    }
    this.settings.set('mail.from', input.from.trim(), null);
    this.settings.set('mail.to', input.to.trim(), null);
    this.settings.set('mail.eventUserRegistered', input.eventUserRegistered, null);
    this.settings.set('mail.eventSecurityAlert', input.eventSecurityAlert, null);
    this.settings.set('mail.eventSecurityLimit', input.eventSecurityLimit, null);
    this.settings.set('mail.eventResourceAlert', input.eventResourceAlert, null);
    this.settings.set('mail.eventSystemError', input.eventSystemError, null);
    return this.adminSettings();
  }

  private enabledFor(event: string): boolean {
    if (!this.settings.get('mail.enabled')) return false;
    if (event === 'user.registered') return this.settings.get('mail.eventUserRegistered');
    if (event === 'security.alert') return this.settings.get('mail.eventSecurityAlert');
    if (event === 'security.limit') return this.settings.get('mail.eventSecurityLimit');
    if (event === 'resource.alert') return this.settings.get('mail.eventResourceAlert');
    if (event === 'system.error') return this.settings.get('mail.eventSystemError');
    return false;
  }

  private cooldownKey(event: string, payload: Record<string, unknown>): string {
    if (event === 'security.alert' || event === 'security.limit') {
      return `${event}:${String(payload.scope ?? '')}:${String(payload.target ?? payload.ip ?? '')}:${String(payload.feature ?? payload.endpoint ?? '')}`;
    }
    if (event === 'resource.alert') {
      const identity = payload.alertKey ?? payload.resource;
      return typeof identity === 'string' && identity !== ''
        ? `${event}:${identity}`
        : `${event}:${String(payload.message ?? '')}`;
    }
    if (event === 'user.registered') return `${event}:${String(payload.username ?? '')}`;
    return `${event}:${String(payload.message ?? '')}`;
  }

  notify(event: string, payload: Record<string, unknown>): void {
    if (!this.enabledFor(event)) return;
    const key = this.cooldownKey(event, payload);
    const now = this.now();
    const last = this.cooldowns.get(key) ?? 0;
    if (now - last < 60_000) return;
    this.cooldowns.set(key, now);

    const promise = this.deliver(event, payload).catch((error: unknown) => {
      logger.warn('邮件发送失败（已降级）', {
        event,
        message: error instanceof Error ? error.message : String(error),
      });
    });
    this.queue.add(promise);
    void promise.finally(() => this.queue.delete(promise));
  }

  private async deliver(event: string, payload: Record<string, unknown>): Promise<void> {
    const to = this.settings.get('mail.to').trim();
    if (!to) return;
    const from = this.settings.get('mail.from').trim() || this.settings.get('mail.user').trim();
    if (!from) return;
    let detail: string;
    if (event === 'security.limit' || event === 'security.alert') {
      detail = [
          `事件：${event}`,
          `时间：${new Date(this.now()).toISOString()}`,
          `类型：${String(payload.category ?? '安全事件')}`,
          `作用域：${String(payload.scope ?? 'IP / 账户')}`,
          `目标：${String(payload.target ?? payload.ip ?? '未知')}`,
          `功能：${String(payload.featureName ?? payload.feature ?? '未知')}`,
          `剩余：${String(payload.remainingMinutes ?? '未知')} 分钟`,
          `详情：${String(payload.message ?? payload.ruleName ?? '')}`,
        ].join('\n');
    } else if (event === 'resource.alert' && payload.alertType === 'hardware') {
      detail = [
        '事件：本地资源告警',
        `时间：${new Date(this.now()).toISOString()}`,
        `设备名称：${String(payload.hostname ?? payload.device ?? '未知')}`,
        `操作系统：${String(payload.os ?? '未知')}`,
        `处理器：${String(payload.cpuModel ?? '未知')}`,
        `CPU 核心数：${String(payload.cpuCores ?? '未知')}`,
        `物理内存：${formatBytesForMail(payload.memoryTotalBytes)}`,
        `告警项目：${String(payload.metricLabel ?? payload.metric ?? '未知')}`,
        `最近 ${String(payload.sampleWindowSeconds ?? 60)} 秒平均：${String(payload.valuePercent ?? '未知')}%`,
        `触发阈值：${String(payload.thresholdPercent ?? '未知')}%`,
        `持续时间：${String(payload.durationSeconds ?? '未知')} 秒`,
        `当前占用：CPU ${String(payload.cpuPercent ?? '未知')}% / 内存 ${String(payload.memoryPercent ?? '未知')}% / 磁盘活动 ${String(payload.diskActivityPercent ?? '未知')}%`,
        `说明：${String(payload.message ?? '')}`,
      ].join('\n');
    } else {
      detail = [
          `事件：${event}`,
          `时间：${new Date(this.now()).toISOString()}`,
          ...Object.entries(payload).map(([key, value]) => `${key}: ${String(value)}`),
        ].join('\n');
    }
    const text = detail;
    await this.transportForConfig().send({
      to,
      from,
      subject: SUBJECTS[event] ?? 'CloudBox 通知',
      text,
    });
    logger.info('系统邮件已发送', { event });
  }

  async sendTest(): Promise<{ ok: boolean; message: string }> {
    try {
      const to = this.settings.get('mail.to').trim();
      const from = this.settings.get('mail.from').trim() || this.settings.get('mail.user').trim();
      if (!to || !from) return { ok: false, message: '请先填写发件人与收件人' };
      await this.transportForConfig().send({
        to,
        from,
        subject: 'CloudBox SMTP 测试',
        text: `CloudBox SMTP 测试成功。\n时间：${new Date(this.now()).toISOString()}`,
      });
      return { ok: true, message: '测试邮件已发送' };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  async drain(): Promise<void> {
    await Promise.all([...this.queue]);
  }
}
