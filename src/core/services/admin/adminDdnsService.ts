import type { DdnsConfigInput, DdnsStatus } from '../../../shared/ipcTypes.ts';
import type { SettingsService } from '../settingsService.ts';
import type { DdnsConfigService } from '../ddnsConfigService.ts';
import type { DdnsService } from '../ddnsService.ts';

/** Shared DDNS adapter for Electron IPC and the headless admin HTTP API. */
export class AdminDdnsService {
  private readonly ddns: DdnsService;
  private readonly config: DdnsConfigService;
  private readonly settings: SettingsService;

  constructor(options: {
    ddns: DdnsService;
    config: DdnsConfigService;
    settings: SettingsService;
  }) {
    this.ddns = options.ddns;
    this.config = options.config;
    this.settings = options.settings;
  }

  status(): DdnsStatus {
    return this.ddns.getStatus();
  }

  async saveConfig(input: DdnsConfigInput): Promise<DdnsStatus> {
    this.config.save(input);
    if (this.ddns.getStatus().running) return this.ddns.restart();
    return this.ddns.getStatus();
  }

  async start(): Promise<DdnsStatus> {
    const status = await this.ddns.start();
    this.settings.set('ddns.enabled', true, null);
    return status;
  }

  async stop(): Promise<DdnsStatus> {
    const status = await this.ddns.stop();
    this.settings.set('ddns.enabled', false, null);
    return status;
  }

  async restart(): Promise<DdnsStatus> {
    const status = await this.ddns.restart();
    this.settings.set('ddns.enabled', true, null);
    return status;
  }

  getSync(): { enabled: boolean } {
    return { enabled: this.settings.get('ddns.syncWithServer') };
  }

  setSync(enabled: boolean): { enabled: boolean } {
    this.settings.set('ddns.syncWithServer', enabled, null);
    return { enabled };
  }
}
