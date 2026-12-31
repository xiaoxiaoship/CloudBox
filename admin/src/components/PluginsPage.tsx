import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PluginInfo } from '../../../src/shared/ipcTypes.ts';
import { call, errorMessage, isWebAdmin } from '../api/ipc.ts';
import { useAdminApi } from '../api/AdminApiContext.tsx';
import { Modal, type ToastState } from './Dialog.tsx';
import { AlertIcon, PlugIcon, SettingsIcon, Spinner, TrashIcon } from './Icons.tsx';

interface PluginsPageProps {
  notify: (kind: ToastState['kind'], message: string) => void;
}

const CARD = 'rounded-2xl border border-slate-800 bg-neutral-900/60 p-4';

export function PluginsPage({ notify }: PluginsPageProps) {
  const api = useAdminApi();
  const { t } = useTranslation();
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [uninstallName, setUninstallName] = useState<string | null>(null);
  const [overrideName, setOverrideName] = useState<string | null>(null);
  const [previewPlugin, setPreviewPlugin] = useState<PluginInfo | null>(null);
  const previewFrameRef = useRef<HTMLIFrameElement>(null);
  const previewPluginRef = useRef<PluginInfo | null>(null);
  const [configPlugin, setConfigPlugin] = useState<PluginInfo | null>(null);
  const [configValues, setConfigValues] = useState<Record<string, unknown>>({});
  const [configPending, setConfigPending] = useState(false);
  const pluginFileRef = useRef<HTMLInputElement>(null);

  const load = async (): Promise<void> => {
    setLoading(true);
    try {
      setPlugins(await call(api.plugins.list()));
    } catch (error) {
      notify('error', errorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    previewPluginRef.current = previewPlugin;
  }, [previewPlugin]);

  // Sandboxed plugin admin UIs have no admin cookie and no preload bridge. They
  // may only ask their host page to call that plugin's own admin API. The
  // parent verifies the iframe window and never forwards to another plugin.
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const current = previewPluginRef.current;
      const frame = previewFrameRef.current;
      if (current === null || frame === null || event.source !== frame.contentWindow) return;
      const data = event.data as {
        type?: unknown; id?: unknown; plugin?: unknown; method?: unknown; path?: unknown; body?: unknown;
      } | null;
      if (data === null || typeof data !== 'object'
        || data.type !== 'cloudbox:plugin-admin-request'
        || data.plugin !== current.name) return;
      const target = event.source as Window;
      const id = typeof data.id === 'string' && data.id.length <= 80 ? data.id : null;
      if (id === null) return;
      const method = typeof data.method === 'string' && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(data.method)
        ? data.method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
        : null;
      const requestPath = typeof data.path === 'string' && data.path.startsWith('/')
        && data.path.length <= 2_048 && !data.path.includes('..') && !/[\r\n]/.test(data.path)
        ? data.path
        : null;
      if (method === null || requestPath === null) {
        target.postMessage({
          type: 'cloudbox:plugin-admin-response', id, ok: false, status: 400, body: null,
          error: '插件管理请求格式不合法',
        }, '*');
        return;
      }
      void call(api.plugins.adminRequest({ name: current.name, method, path: requestPath, body: data.body }))
        .then((result) => {
          target.postMessage({
            type: 'cloudbox:plugin-admin-response', id, ok: true, status: result.status, body: result.body,
          }, '*');
        })
        .catch((error: unknown) => {
          target.postMessage({
            type: 'cloudbox:plugin-admin-response', id, ok: false, status: 502, body: null,
            error: errorMessage(error),
          }, '*');
        });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [api]);

  const openConfig = async (plugin: PluginInfo): Promise<void> => {
    try {
      const config = await call(api.plugins.getConfig({ name: plugin.name }));
      setConfigValues(config);
      setConfigPlugin(plugin);
    } catch (error) {
      notify('error', errorMessage(error));
    }
  };

  const saveConfig = async (): Promise<void> => {
    if (!configPlugin) return;
    setConfigPending(true);
    try {
      await call(api.plugins.setConfig({ name: configPlugin.name, config: configValues }));
      setConfigPlugin(null);
      notify('success', `插件 ${configPlugin.name} 配置已保存并重新加载`);
      await load();
    } catch (error) {
      notify('error', errorMessage(error));
    } finally {
      setConfigPending(false);
    }
  };

  const importPlugin = async (): Promise<void> => {
    if (isWebAdmin) { pluginFileRef.current?.click(); return; }
    setPending('import');
    try {
      const result = await call(api.plugins.import());
      if (result !== null) {
        setPlugins(result);
        notify('success', t('admin.pluginsPage.imported'));
      }
    } catch (error) {
      notify('error', errorMessage(error));
    } finally {
      setPending(null);
    }
  };

  const importPluginFile = async (file: File): Promise<void> => {
    setPending('import');
    try {
      const content = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => { const value = String(reader.result ?? ''); resolve(value.slice(value.indexOf(',') + 1)); };
        reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
        reader.readAsDataURL(file);
      });
      const result = await call(api.plugins.import({ fileName: file.name, content }));
      if (result !== null) { setPlugins(result); notify('success', t('admin.pluginsPage.imported')); }
    } catch (error) { notify('error', errorMessage(error)); }
    finally { setPending(null); if (pluginFileRef.current) pluginFileRef.current.value = ''; }
  };

  const setEnabled = async (plugin: PluginInfo, enabled: boolean): Promise<void> => {
    setPending(`toggle:${plugin.name}`);
    try {
      setPlugins(await call(api.plugins.setEnabled({ name: plugin.name, enabled })));
      notify('success', enabled
        ? t('admin.pluginsPage.enabledToast', { name: plugin.name })
        : t('admin.pluginsPage.disabledToast', { name: plugin.name }));
    } catch (error) {
      notify('error', errorMessage(error));
    } finally {
      setPending(null);
    }
  };

  const setWebOverride = async (name: string, allowed: boolean): Promise<void> => {
    setPending(`override:${name}`);
    try {
      setPlugins(await call(api.plugins.setAllowWebOverride({ name, allowed })));
      notify('success', allowed ? t('admin.pluginsPage.overrideOn') : t('admin.pluginsPage.overrideOff'));
      setOverrideName(null);
    } catch (error) {
      notify('error', errorMessage(error));
    } finally {
      setPending(null);
    }
  };

  const uninstall = async (): Promise<void> => {
    if (uninstallName === null) return;
    setPending(`remove:${uninstallName}`);
    try {
      setPlugins(await call(api.plugins.remove({ name: uninstallName })));
      notify('success', t('admin.pluginsPage.uninstalled'));
      setUninstallName(null);
    } catch (error) {
      notify('error', errorMessage(error));
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="space-y-4">
      <input ref={pluginFileRef} type="file" accept=".zip,application/zip" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importPluginFile(file); }} />
      <section className={CARD}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <PlugIcon className="h-4 w-4 text-indigo-400" />
              <h2 className="text-sm font-semibold text-slate-100">{t('admin.pluginsPage.title')}</h2>
              <span className="rounded-full bg-neutral-800 px-2 py-0.5 text-[10px] text-slate-400">
                {t('admin.pluginsPage.installed', { count: plugins.length })}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {t('admin.pluginsPage.intro')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void importPlugin()}
            disabled={pending !== null}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-60"
          >
            {pending === 'import' ? <Spinner className="h-4 w-4" /> : null}
            {t('admin.pluginsPage.import')}
          </button>
        </div>
      </section>

      {loading ? (
        <div className="flex items-center gap-2 px-2 py-8 text-sm text-slate-500">
          <Spinner className="h-4 w-4" />
          {t('admin.pluginsPage.reading')}
        </div>
      ) : plugins.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 px-6 py-12 text-center text-sm text-slate-500">
          {t('admin.pluginsPage.empty')}
        </div>
      ) : (
        <div className="space-y-3">
          {plugins.map((plugin) => (
            <section key={plugin.name} className={CARD}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-100">{plugin.name}</h3>
                    <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                      v{plugin.version}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] ${
                        plugin.running
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-neutral-800 text-slate-400'
                      }`}
                    >
                      {plugin.running ? t('admin.pluginsPage.running') : plugin.enabled ? t('admin.pluginsPage.enabled') : t('admin.pluginsPage.disabled')}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{plugin.description || t('admin.pluginsPage.noDescription')}</p>
                  <p className="mt-1 break-all font-mono text-[10px] text-slate-600">
                    {plugin.directory}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {plugin.hasAdminUi || Object.keys(plugin.configSchema ?? {}).length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (plugin.hasAdminUi && plugin.adminUiUrl?.startsWith('plugin-admin://')) {
                          setPreviewPlugin(plugin);
                          return;
                        }
                        if (Object.keys(plugin.configSchema ?? {}).length > 0) {
                          void openConfig(plugin);
                          return;
                        }
                        void call(api.plugins.openAdmin({ name: plugin.name })).catch((error) => notify('error', errorMessage(error)));
                      }}
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-300 transition hover:bg-neutral-800"
                      aria-label={t('admin.pluginsPage.configure')}
                      title={t('admin.pluginsPage.configure')}
                    >
                      <SettingsIcon className="h-4 w-4" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setUninstallName(plugin.name)}
                    disabled={pending !== null}
                    className="rounded-lg border border-rose-900/60 p-1.5 text-rose-400 transition hover:bg-rose-950/40 disabled:opacity-50"
                    aria-label={`${t('admin.pluginsPage.uninstall')} ${plugin.name}`}
                  >
                    <TrashIcon className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={plugin.enabled}
                    aria-label={t('admin.pluginsPage.enable', { name: plugin.name })}
                    disabled={pending !== null}
                    onClick={() => void setEnabled(plugin, !plugin.enabled)}
                    className={`relative h-7 w-12 rounded-full transition ${
                      plugin.enabled ? 'bg-indigo-500' : 'bg-neutral-700'
                    } disabled:opacity-50`}
                  >
                    <span
                      className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
                        plugin.enabled ? 'left-6' : 'left-1'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {plugin.hasWebOverride ? (
                <label className="mt-3 flex items-start gap-2 rounded-lg border border-rose-900/50 bg-rose-950/20 px-3 py-2 text-[11px] leading-5 text-rose-200">
                  <input
                    type="checkbox"
                    checked={plugin.allowWebOverride}
                    disabled={pending !== null || !plugin.enabled}
                    onChange={(event) => {
                      if (event.target.checked) setOverrideName(plugin.name);
                      else void setWebOverride(plugin.name, false);
                    }}
                    className="mt-0.5 h-3.5 w-3.5 accent-rose-500"
                    aria-label={t('admin.pluginsPage.allowOverride', { name: plugin.name })}
                  />
                  <span>
                    <strong>{t('admin.pluginsPage.overrideTitle')}</strong>
                    <br />
                    {t('admin.pluginsPage.overrideWarning')}
                  </span>
                </label>
              ) : null}

              {plugin.scopes.length > 0 ? (
                <div className="mt-3 rounded-lg border border-slate-700 bg-neutral-950/50 px-3 py-2 text-[11px] text-slate-300">
                  <p className="font-medium">插件权限范围</p>
                  <p className="mt-0.5 text-slate-500">插件必须声明且由管理员授权后才可调用对应插件接口。</p>
                  <div className="mt-2 flex flex-wrap gap-4">
                    {([
                      ['download.read', '读取下载任务与节点'],
                      ['download.write', '创建 / 暂停 / 取消下载'],
                      ['file.preview', '读取文件预览材料'],
                      ['traffic.report', '上报插件外部流量'],
                      ['appearance.write', '修改主题色、UI 底色、背景、透明度与蒙版'],
                    ] as const).filter(([scope]) => plugin.scopes.includes(scope)).map(([scope, label]) => (
                      <label key={scope} className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={plugin.grantedScopes.includes(scope)}
                          disabled={pending !== null}
                          onChange={(event) => {
                            const next = event.target.checked
                              ? [...plugin.grantedScopes, scope]
                              : plugin.grantedScopes.filter((item) => item !== scope);
                            setPending(`scopes:${plugin.name}`);
                            void call(api.plugins.setScopes({ name: plugin.name, scopes: next }))
                              .then((rows) => { setPlugins(rows); notify('success', '插件权限已更新'); })
                              .catch((error) => notify('error', errorMessage(error)))
                              .finally(() => setPending(null));
                          }}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}
            </section>
          ))}
        </div>
      )}

      {configPlugin ? (
        <Modal
          title={`插件配置 · ${configPlugin.name}`}
          description="保存后插件会自动重新加载；配置写入插件私有 storage。"
          onClose={() => !configPending && setConfigPlugin(null)}
          width="lg"
          footer={
            <>
              <button
                type="button"
                onClick={() => setConfigPlugin(null)}
                disabled={configPending}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-neutral-800 disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void saveConfig()}
                disabled={configPending}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-60"
              >
                {configPending ? <Spinner className="h-4 w-4" /> : null}
                保存配置
              </button>
            </>
          }
        >
          <div className="space-y-3">
            {Object.entries(configPlugin.configSchema ?? {}).map(([key, field]) => (
              <div key={key} className="rounded-lg border border-slate-800 bg-neutral-950/40 p-3">
                {field.type === 'boolean' ? (
                  <label className="flex items-center gap-2 text-xs text-slate-200">
                    <input
                      type="checkbox"
                      checked={Boolean(configValues[key])}
                      onChange={(event) => setConfigValues((current) => ({ ...current, [key]: event.target.checked }))}
                      className="h-4 w-4 accent-indigo-500"
                    />
                    <span className="font-medium">{field.label ?? key}</span>
                  </label>
                ) : (
                  <label className="block text-xs text-slate-400">
                    <span className="font-medium text-slate-200">{field.label ?? key}</span>
                    <input
                      type={field.secret ? 'password' : field.type === 'number' ? 'number' : 'text'}
                      value={String(configValues[key] ?? '')}
                      onChange={(event) => setConfigValues((current) => ({
                        ...current,
                        [key]: field.type === 'number' ? Number(event.target.value) : event.target.value,
                      }))}
                      className="mt-1.5 w-full rounded-lg border border-slate-700 bg-neutral-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-indigo-500"
                    />
                  </label>
                )}
                {field.description ? <p className="mt-1 text-[11px] leading-4 text-slate-500">{field.description}</p> : null}
              </div>
            ))}
          </div>
        </Modal>
      ) : null}

      {previewPlugin?.adminUiUrl ? (
        <Modal
          title={t('admin.pluginsPage.configTitle', { name: previewPlugin.name })}
          description={t('admin.pluginsPage.configDescription')}
          onClose={() => setPreviewPlugin(null)}
          width="lg"
          footer={
            <button
              type="button"
              onClick={() => setPreviewPlugin(null)}
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-neutral-800"
            >
              关闭
            </button>
          }
        >
          <iframe
            ref={previewFrameRef}
            title={t('admin.pluginsPage.config', { name: previewPlugin.name })}
            src={isWebAdmin
              ? `/plugin-admin-ui/${previewPlugin.name}/index.html`
              : previewPlugin.adminUiUrl}
            sandbox="allow-scripts allow-forms"
            className="h-[70vh] w-full rounded-lg border border-slate-800 bg-neutral-950"
          />
        </Modal>
      ) : null}

      {uninstallName ? (
        <Modal
          title={t('admin.pluginsPage.uninstallTitle')}
          description={t('admin.pluginsPage.uninstallDescription', { name: uninstallName })}
          onClose={() => setUninstallName(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setUninstallName(null)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-neutral-800"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void uninstall()}
                disabled={pending !== null}
                className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-500 disabled:opacity-60"
              >
                {pending !== null ? <Spinner className="h-4 w-4" /> : <TrashIcon className="h-4 w-4" />}
                确认卸载
              </button>
            </>
          }
        >
          <div className="flex items-start gap-2 rounded-lg border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {t('admin.pluginsPage.uninstallHint')}
          </div>
        </Modal>
      ) : null}

      {overrideName ? (
        <Modal
          title={t('admin.pluginsPage.overrideConfirmTitle')}
          description={t('admin.pluginsPage.overrideConfirmDescription', { name: overrideName })}
          onClose={() => setOverrideName(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setOverrideName(null)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-neutral-800"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void setWebOverride(overrideName, true)}
                disabled={pending !== null}
                className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-500 disabled:opacity-60"
              >
                {t('admin.pluginsPage.riskConfirm')}
              </button>
            </>
          }
        >
          <div className="space-y-2 rounded-lg border border-rose-700 bg-rose-950/50 px-4 py-3 text-sm leading-6 text-rose-100">
            <p className="flex items-center gap-2 font-semibold">
              <AlertIcon className="h-5 w-5" />
              {t('admin.pluginsPage.overrideHint')}
            </p>
            <p className="text-xs">
              {t('admin.pluginsPage.overrideDetail')}
            </p>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
