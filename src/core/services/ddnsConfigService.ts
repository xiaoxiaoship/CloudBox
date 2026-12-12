import type { DdnsConfigInput, DdnsConfigView, DdnsProvider } from '../../shared/ipcTypes.ts';
import type { SecretBox } from '../security/secretBox.ts';
import { maskSecret } from '../security/secretBox.ts';
import type { SettingsService } from './settingsService.ts';

export const DDNS_PROVIDERS: Array<{ id: DdnsProvider; name: string }> = [
  { id: 'alidns', name: '阿里云' },
  { id: 'tencentcloud', name: '腾讯云' },
  { id: 'cloudflare', name: 'Cloudflare' },
  { id: 'huaweicloud', name: '华为云' },
];

export interface DdnsConfig {
  provider: DdnsProvider;
  secretId: string;
  secretKey: string;
  domain: string;
  ipv4: boolean;
  ipv6: boolean;
  ttl: string;
}

function isProvider(value: unknown): value is DdnsProvider {
  return value === 'alidns' || value === 'tencentcloud' || value === 'cloudflare' || value === 'huaweicloud';
}

export class DdnsConfigService {
  private readonly settings: SettingsService;
  private readonly secrets: SecretBox;

  constructor(options: { settings: SettingsService; secrets: SecretBox }) {
    this.settings = options.settings;
    this.secrets = options.secrets;
  }

  getRaw(): DdnsConfig {
    const provider = this.settings.get('ddns.provider');
    return {
      provider: isProvider(provider) ? provider : 'alidns',
      secretId: this.secrets.decrypt(this.settings.get('ddns.secretId')),
      secretKey: this.secrets.decrypt(this.settings.get('ddns.secretKey')),
      domain: this.settings.get('ddns.domain').trim(),
      ipv4: this.settings.get('ddns.ipv4'),
      ipv6: this.settings.get('ddns.ipv6'),
      ttl: this.settings.get('ddns.ttl').trim() || '600',
    };
  }

  view(): DdnsConfigView {
    const config = this.getRaw();
    return {
      provider: config.provider,
      domain: config.domain,
      ipv4: config.ipv4,
      ipv6: config.ipv6,
      ttl: config.ttl,
      hasSecretId: config.secretId !== '',
      hasSecretKey: config.secretKey !== '',
      secretIdMasked: maskSecret(config.secretId),
      secretKeyMasked: maskSecret(config.secretKey),
    };
  }

  validate(input: DdnsConfigInput): DdnsConfig {
    if (!isProvider(input.provider)) throw new Error('不支持的 DDNS 服务商');
    const domain = input.domain.trim().toLowerCase();
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
      throw new Error('请输入有效的解析域名，例如 pan.example.com');
    }
    if (!input.ipv4 && !input.ipv6) throw new Error('至少开启 IPv4 或 IPv6 更新');
    const ttl = input.ttl.trim() || '600';
    if (!/^\d{1,6}$/.test(ttl) || Number(ttl) < 1 || Number(ttl) > 86400) {
      throw new Error('TTL 必须是 1-86400 之间的秒数');
    }
    const current = this.getRaw();
    const secretId = input.secretId?.trim() ? input.secretId.trim() : current.secretId;
    const secretKey = input.secretKey?.trim() ? input.secretKey.trim() : current.secretKey;
    if (secretId === '') throw new Error(input.provider === 'cloudflare' ? '请填写 Cloudflare API Token' : '请填写 AccessKey / SecretId');
    if (input.provider !== 'cloudflare' && secretKey === '') throw new Error('请填写 AccessKey Secret / SecretKey');
    return { provider: input.provider, secretId, secretKey, domain, ipv4: input.ipv4, ipv6: input.ipv6, ttl };
  }

  save(input: DdnsConfigInput): DdnsConfig {
    const config = this.validate(input);
    this.settings.set('ddns.provider', config.provider, null);
    this.settings.set('ddns.secretId', this.secrets.encrypt(config.secretId), null);
    this.settings.set('ddns.secretKey', this.secrets.encrypt(config.secretKey), null);
    this.settings.set('ddns.domain', config.domain, null);
    this.settings.set('ddns.ipv4', config.ipv4, null);
    this.settings.set('ddns.ipv6', config.ipv6, null);
    this.settings.set('ddns.ttl', config.ttl, null);
    return config;
  }
}
