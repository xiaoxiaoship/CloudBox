import { useEffect, useRef, useState } from 'react';
import { useAdminApi } from '../api/AdminApiContext.tsx';
import { call, errorMessage } from '../api/ipc.ts';
import type { DdnsConfigInput, DdnsProvider, DdnsStatus } from '../../../src/shared/ipcTypes.ts';
import { CollapsibleSection } from './CollapsibleSection.tsx';
import { Spinner, WifiIcon } from './Icons.tsx';

const PROVIDERS: Array<{ value: DdnsProvider; label: string }> = [
  { value: 'alidns', label: '阿里云' },
  { value: 'tencentcloud', label: '腾讯云' },
  { value: 'cloudflare', label: 'Cloudflare' },
  { value: 'huaweicloud', label: '华为云' },
];

const EMPTY_CONFIG: DdnsConfigInput = {
  provider: 'alidns',
  secretId: '',
  secretKey: '',
  domain: '',
  ipv4: true,
  ipv6: false,
  ttl: '600',
};

export function DdnsCard({
  notify,
}: {
  notify: (kind: 'success' | 'error', message: string) => void;
}) {
  const api = useAdminApi();
  const [status, setStatus] = useState<DdnsStatus | null>(null);
  const [config, setConfig] = useState<DdnsConfigInput>(EMPTY_CONFIG);
  const [sync, setSync] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const loaded = useRef(false);

  const refresh = async (): Promise<void> => {
    try {
      const next = await call(api.ddns.status());
      setStatus(next);
      if (!loaded.current) {
        loaded.current = true;
        setConfig({
          provider: next.config.provider,
          secretId: '',
          secretKey: '',
          domain: next.config.domain,
          ipv4: next.config.ipv4,
          ipv6: next.config.ipv6,
          ttl: next.config.ttl,
        });
      }
    } catch {
      // Status polling is non-fatal.
    }
  };

  useEffect(() => {
    void refresh();
    void call(api.ddns.getSync()).then((value) => setSync(value.enabled)).catch(() => {});
    const timer = window.setInterval(() => void refresh(), 2_000);
    return () => window.clearInterval(timer);
  }, []);

  const save = async (): Promise<void> => {
    setPending('save');
    try {
      const next = await call(api.ddns.saveConfig(config));
      setStatus(next);
      notify('success', 'DDNS 配置已保存');
    } catch (cause) {
      notify('error', errorMessage(cause));
    } finally {
      setPending(null);
    }
  };

  const control = async (kind: 'start' | 'stop' | 'restart'): Promise<void> => {
    setPending(kind);
    try {
      const next = await call(api.ddns[kind]());
      setStatus(next);
      notify('success', kind === 'start' ? 'DDNS 已启动' : kind === 'stop' ? 'DDNS 已停止' : 'DDNS 已重启');
    } catch (cause) {
      notify('error', errorMessage(cause));
    } finally {
      setPending(null);
    }
  };

  const toggleSync = async (): Promise<void> => {
    setPending('sync');
    try {
      const next = await call(api.ddns.setSync({ enabled: !sync }));
      setSync(next.enabled);
      if (next.enabled && !running) {
        const server = await call(api.server.status());
        if (server.running) {
          const started = await call(api.ddns.start());
          setStatus(started);
        }
      }
      notify('success', next.enabled ? 'DDNS 将随 Web 在线模式自动启停' : 'DDNS 自动启停已关闭');
    } catch (cause) {
      notify('error', errorMessage(cause));
    } finally {
      setPending(null);
    }
  };

  const running = status?.running === true;
  const cloudflare = config.provider === 'cloudflare';

  return (
    <CollapsibleSection>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <WifiIcon className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-semibold text-slate-100">动态域名解析 (DDNS)</h2>
          <span className={`rounded-full px-2 py-0.5 text-[10px] ${running ? 'bg-emerald-500/15 text-emerald-300' : 'bg-neutral-800 text-slate-400'}`}>
            {running ? '运行中' : status?.available ? '已停止' : '引擎缺失'}
          </span>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => void control('start')} disabled={!status?.available || running || pending !== null} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-neutral-800 disabled:opacity-50">
            {pending === 'start' ? <Spinner className="h-3.5 w-3.5" /> : null}
            启动
          </button>
          <button type="button" onClick={() => void control('stop')} disabled={!running || pending !== null} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-neutral-800 disabled:opacity-50">
            {pending === 'stop' ? <Spinner className="h-3.5 w-3.5" /> : null}
            停止
          </button>
          <button type="button" onClick={() => void control('restart')} disabled={!running || pending !== null} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-neutral-800 disabled:opacity-50">
            {pending === 'restart' ? <Spinner className="h-3.5 w-3.5" /> : null}
            重启
          </button>
        </div>
      </div>
      <p className="mt-1 text-xs text-slate-500">通过 ddns-go 自动更新公网 IPv4/IPv6 的 DNS 记录。</p>
      <label className="mt-4 flex w-fit items-center gap-2 rounded-lg border border-slate-800 bg-neutral-950/40 px-3 py-2 text-xs text-slate-300">
        <input type="checkbox" checked={sync} disabled={pending !== null} onChange={() => void toggleSync()} className="h-4 w-4 accent-indigo-500" />
        DDNS 启停与 Web 服务启停同步
      </label>

      <div className="mt-4 rounded-xl border border-amber-900/60 bg-amber-950/20 p-3 text-[11px] leading-5 text-amber-200">
        开启 frp 后一般不建议同时开启 DDNS；如果服务器已有固定公网 IP，也无需开启 DDNS。
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-[11px] text-slate-500">
          服务商
          <select
            value={config.provider}
            onChange={(event) => setConfig((current) => ({ ...current, provider: event.target.value as DdnsProvider }))}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-neutral-950 px-2 py-2 text-xs text-slate-200"
          >
            {PROVIDERS.map((provider) => <option key={provider.value} value={provider.value}>{provider.label}</option>)}
          </select>
        </label>
        <label className="text-[11px] text-slate-500">
          解析域名
          <input
            value={config.domain}
            onChange={(event) => setConfig((current) => ({ ...current, domain: event.target.value }))}
            placeholder="pan.example.com"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-neutral-950 px-2 py-2 text-xs text-slate-200"
          />
        </label>
        <label className="text-[11px] text-slate-500">
          {cloudflare ? 'API Token' : 'AccessKey ID / SecretId'}
          <input
            value={config.secretId ?? ''}
            onChange={(event) => setConfig((current) => ({ ...current, secretId: event.target.value }))}
            placeholder={status?.config.hasSecretId ? `已保存 ${status.config.secretIdMasked}，留空保持不变` : '填写凭证'}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-neutral-950 px-2 py-2 text-xs text-slate-200"
          />
        </label>
        {!cloudflare ? (
          <label className="text-[11px] text-slate-500">
            AccessKey Secret / SecretKey
            <input
              type="password"
              value={config.secretKey ?? ''}
              onChange={(event) => setConfig((current) => ({ ...current, secretKey: event.target.value }))}
              placeholder={status?.config.hasSecretKey ? `已保存 ${status.config.secretKeyMasked}，留空保持不变` : '填写 Secret'}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-neutral-950 px-2 py-2 text-xs text-slate-200"
            />
          </label>
        ) : <div />}
        <label className="text-[11px] text-slate-500">
          TTL（秒）
          <input
            value={config.ttl}
            onChange={(event) => setConfig((current) => ({ ...current, ttl: event.target.value }))}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-neutral-950 px-2 py-2 text-xs text-slate-200"
          />
        </label>
        <div className="flex flex-wrap items-center gap-4 pb-2 text-xs text-slate-300">
          <label className="flex items-center gap-2"><input type="checkbox" checked={config.ipv4} onChange={(event) => setConfig((current) => ({ ...current, ipv4: event.target.checked }))} />IPv4</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={config.ipv6} onChange={(event) => setConfig((current) => ({ ...current, ipv6: event.target.checked }))} />IPv6</label>
          <button type="button" onClick={() => void save()} disabled={pending !== null} className="ml-auto inline-flex h-9 min-w-40 flex-1 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50">
            {pending === 'save' ? <Spinner className="h-4 w-4" /> : null}
            保存配置{running ? '并热重载' : ''}
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {running && status?.port ? (
          <a href="/api/admin/ddns/engine/" target="_blank" rel="noreferrer" className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-neutral-800">打开 ddns-go 引擎页面</a>
        ) : null}
        {status?.error ? <span className="text-xs text-rose-300">{status.error}</span> : null}
      </div>

      <div className="mt-4">
        <p className="mb-1 text-[11px] text-slate-500">运行日志</p>
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-neutral-950 p-3 text-[11px] leading-5 text-slate-400">
          {status?.logs.length ? status.logs.join('\n') : '暂无日志'}
        </pre>
        <p className="mt-1 text-[10px] text-slate-600">配置：{status?.configPath ?? '—'}{status?.port ? ` · 本地端口：${status.port}` : ''}</p>
      </div>
    </CollapsibleSection>
  );
}
