import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  DEFAULT_GRADIENT_SETTINGS,
  type AdminPersonalization,
  type AdminPersonalizationAsset,
  type AdminPersonalizationKind,
  type AdminPersonalizationUpdate,
  type GradientSettings,
} from '../../../src/shared/ipcTypes.ts';
import { call, errorMessage, isWebAdmin } from '../api/ipc.ts';
import { useAdminApi } from '../api/AdminApiContext.tsx';
import { applyAdminPersonalization } from '../lib/personalization.ts';
import { CollapsibleSection } from './CollapsibleSection.tsx';
import { ConfirmDialog, type ToastState } from './Dialog.tsx';
import { GradientSettingsDialog } from './GradientSettingsDialog.tsx';
import { AlertIcon, MoonIcon, PaletteIcon, Spinner, SunIcon, TrashIcon } from './Icons.tsx';

const PRIMARY_BUTTON =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50';
const SECONDARY_BUTTON =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50';
const DANGER_BUTTON =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-rose-800/60 px-3 py-2 text-xs font-medium text-rose-300 transition hover:bg-rose-950/40 disabled:cursor-not-allowed disabled:opacity-50';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? '');
      const comma = value.indexOf(',');
      resolve(comma >= 0 ? value.slice(comma + 1) : value);
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function assetName(kind: AdminPersonalizationKind): string {
  if (kind === 'font') return '字体';
  return kind === 'background-dark' ? '深色模式背景' : '浅色模式背景';
}

function normalizeGradients(value?: Partial<GradientSettings> | null): GradientSettings {
  return { ...DEFAULT_GRADIENT_SETTINGS, ...value };
}

export function PersonalizationPanel({ notify }: { notify: (kind: ToastState['kind'], message: string) => void }) {
  const api = useAdminApi();
  const [data, setData] = useState<AdminPersonalization | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [accentColorDark, setAccentColorDark] = useState('');
  const [accentColorLight, setAccentColorLight] = useState('');
  const [accentColorAuto, setAccentColorAuto] = useState(false);
  const [opacity, setOpacity] = useState(1);
  const [opacitySecondary, setOpacitySecondary] = useState(1);
  const [uiColorDark, setUiColorDark] = useState('');
  const [uiColorLight, setUiColorLight] = useState('');
  const [uiColorAuto, setUiColorAuto] = useState(false);
  const [gradients, setGradients] = useState<GradientSettings>(() => normalizeGradients());
  const [gradientDialogOpen, setGradientDialogOpen] = useState(false);
  const [maskEnabled, setMaskEnabled] = useState(false);
  const [maskOpacity, setMaskOpacity] = useState(0.35);
  const [maskBlur, setMaskBlur] = useState(8);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [assetPending, setAssetPending] = useState<AdminPersonalizationKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const backgroundDarkInput = useRef<HTMLInputElement>(null);
  const backgroundLightInput = useRef<HTMLInputElement>(null);
  const fontInput = useRef<HTMLInputElement>(null);

  const load = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const next = await call(api.settings.getPersonalization());
      setData(next);
      setEnabled(next.enabled);
      setAccentColorDark(next.accentColorDark);
      setAccentColorLight(next.accentColorLight);
      setAccentColorAuto(next.accentColorAuto);
      setOpacity(next.opacity);
      setOpacitySecondary(next.opacitySecondary);
      setUiColorDark(next.uiColorDark);
      setUiColorLight(next.uiColorLight);
      setUiColorAuto(next.uiColorAuto);
      setGradients(normalizeGradients(next.gradients));
      setMaskEnabled(next.maskEnabled);
      setMaskOpacity(next.maskOpacity);
      setMaskBlur(next.maskBlur);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // The admin API instance is stable for the lifetime of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const sync = (next: AdminPersonalization): void => {
    setData(next);
    setEnabled(next.enabled);
    setAccentColorDark(next.accentColorDark);
    setAccentColorLight(next.accentColorLight);
    setAccentColorAuto(next.accentColorAuto);
    setOpacity(next.opacity);
    setOpacitySecondary(next.opacitySecondary);
    setUiColorDark(next.uiColorDark);
    setUiColorLight(next.uiColorLight);
    setUiColorAuto(next.uiColorAuto);
    setGradients(normalizeGradients(next.gradients));
    setMaskEnabled(next.maskEnabled);
    setMaskOpacity(next.maskOpacity);
    setMaskBlur(next.maskBlur);
    void applyAdminPersonalization(next);
  };

  const draft = (overrides: Partial<AdminPersonalizationUpdate> = {}): AdminPersonalizationUpdate => ({
    enabled,
    accentColorDark,
    accentColorLight,
    accentColorAuto,
    opacity,
    opacitySecondary,
    uiColorDark,
    uiColorLight,
    uiColorAuto,
    gradients,
    maskEnabled,
    maskOpacity,
    maskBlur,
    ...overrides,
  });

  const save = async (
    overrides: Partial<AdminPersonalizationUpdate> = {},
    rethrow = false,
  ): Promise<void> => {
    if (!data) return;
    setSaving(true);
    setError(null);
    try {
      const next = await call(api.settings.setPersonalization(draft(overrides)));
      sync(next);
      notify('success', '个性化外观已保存');
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      notify('error', message);
      if (rethrow) throw cause;
    } finally {
      setSaving(false);
    }
  };

  const saveGradients = async (nextGradients: GradientSettings): Promise<void> => {
    await save({ gradients: nextGradients }, true);
  };

  const toggleEnabled = async (nextEnabled: boolean): Promise<void> => {
    if (!data) return;
    setSaving(true);
    setError(null);
    try {
      const next = await call(api.settings.setPersonalization(draft({ enabled: nextEnabled })));
      sync(next);
      notify('success', nextEnabled ? '个性化已启用' : '个性化已关闭，已恢复默认外观');
    } catch (cause) {
      setError(errorMessage(cause));
      notify('error', errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const applyExamplePreset = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      const next = await call(api.settings.applyPersonalizationPreset());
      sync(next);
      notify('success', '已导入示例个性化：远端当前主题色、字体、背景、不透明度与蒙版');
    } catch (cause) {
      setError(errorMessage(cause));
      notify('error', errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const resetPersonalization = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      const next = await call(api.settings.resetPersonalization());
      sync(next);
      setConfirmReset(false);
      notify('success', '已恢复默认外观');
    } catch (cause) {
      setError(errorMessage(cause));
      notify('error', errorMessage(cause));
      throw cause;
    } finally {
      setSaving(false);
    }
  };

  const importAsset = async (
    kind: AdminPersonalizationKind,
    file?: { fileName: string; contentBase64: string },
  ): Promise<void> => {
    setAssetPending(kind);
    setError(null);
    try {
      const next = await call(api.settings.importPersonalizationAsset(
        file ? { kind, fileName: file.fileName, contentBase64: file.contentBase64 } : { kind },
      ));
      if (next) {
        sync(next);
        notify('success', `${assetName(kind)}已导入`);
      }
    } catch (cause) {
      setError(errorMessage(cause));
      notify('error', errorMessage(cause));
    } finally {
      setAssetPending(null);
    }
  };

  const importFile = async (kind: AdminPersonalizationKind, file: File): Promise<void> => {
    try {
      const contentBase64 = await fileToBase64(file);
      await importAsset(kind, { fileName: file.name, contentBase64 });
    } catch (cause) {
      setError(errorMessage(cause));
      notify('error', errorMessage(cause));
    }
  };

  const chooseAsset = (kind: AdminPersonalizationKind): void => {
    if (isWebAdmin) {
      if (kind === 'background-dark') backgroundDarkInput.current?.click();
      else if (kind === 'background-light') backgroundLightInput.current?.click();
      else fontInput.current?.click();
      return;
    }
    // GUI mode uses a native file dialog through the Electron preload bridge.
    void importAsset(kind);
  };

  const removeAsset = async (kind: AdminPersonalizationKind): Promise<void> => {
    setAssetPending(kind);
    setError(null);
    try {
      const next = await call(api.settings.removePersonalizationAsset({ kind }));
      sync(next);
      notify('success', `已移除${assetName(kind)}`);
    } catch (cause) {
      setError(errorMessage(cause));
      notify('error', errorMessage(cause));
    } finally {
      setAssetPending(null);
    }
  };

  const busy = saving || assetPending !== null;
  const backgroundOptions: Array<{
    kind: 'background-dark' | 'background-light';
    title: string;
    hint: string;
    icon: typeof MoonIcon;
    asset: AdminPersonalizationAsset | null;
    input: RefObject<HTMLInputElement | null>;
  }> = [
    {
      kind: 'background-dark',
      title: '深色模式背景',
      hint: '深色主题下显示',
      icon: MoonIcon,
      asset: data?.backgroundDark ?? null,
      input: backgroundDarkInput,
    },
    {
      kind: 'background-light',
      title: '浅色模式背景',
      hint: '浅色主题下显示',
      icon: SunIcon,
      asset: data?.backgroundLight ?? null,
      input: backgroundLightInput,
    },
  ];

  return (
    <CollapsibleSection defaultOpen={false}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <PaletteIcon className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-semibold text-slate-100">个性化设置</h2>
          <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-indigo-300">新</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] ${
              enabled
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-neutral-800 text-slate-400'
            }`}
          >
            {enabled ? '已开启' : '已关闭'}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="启用个性化"
          aria-checked={enabled}
          onClick={() => void toggleEnabled(!enabled)}
          disabled={busy || data === null}
          className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50 ${
            enabled ? 'bg-indigo-500' : 'bg-neutral-700'
          }`}
        >
          <span
            className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
              enabled ? 'left-6' : 'left-1'
            }`}
          />
        </button>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        调整管理端和用户 Web 的主题色、背景、窗口不透明度、UI 底色、渐变对应色、背景蒙版与字体。管理端可分别设置一级窗口与二级及以上窗口的不透明度；深色与浅色模式可分别设置底色和背景图片。关闭总开关后立即恢复默认外观，已保存配置仍会保留，重新开启即可恢复。
      </p>

      {loading ? (
        <div className="mt-5 flex items-center gap-2 text-xs text-slate-400">
          <Spinner className="h-4 w-4" />
          正在读取个性化设置…
        </div>
      ) : (
        <div className="mt-5 space-y-5">
          {error ? (
            <div className="flex items-start gap-2 rounded-xl border border-rose-900/60 bg-rose-950/20 px-3 py-2 text-xs text-rose-300">
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="flex-1">{error}</span>
            </div>
          ) : null}

          {!enabled ? (
            <p className="rounded-lg border border-amber-900/40 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-300">
              个性化当前已关闭：管理端和用户 Web 按默认外观显示，已保存配置仍然保留。
            </p>
          ) : null}

          <div className="rounded-xl border border-slate-800 bg-neutral-950/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-medium text-slate-200">主题色</h3>
                <p className="mt-1 text-[11px] leading-5 text-slate-500">
                  用于主按钮、图标、选中状态、链接等强调色元素；深色与浅色模式可分别设置主题色，留空时沿用默认主题色。管理端和用户 Web 同步生效。开启自动取色后，会从当前主题背景图中提取 Vibrant 风格主色，深浅主题各自取对应背景的主色；当前图没有明显彩色时尝试另一主题背景图，仍无则使用对应模式的手动主题色。渐变对应色可在“其他设置”中调整。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-slate-500">Vibrant 风格自动取色</span>
                <button
                  type="button"
                  role="switch"
                  aria-label="主题色自动取色"
                  aria-checked={accentColorAuto}
                  onClick={() => setAccentColorAuto(!accentColorAuto)}
                  disabled={busy}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${accentColorAuto ? 'bg-indigo-500' : 'bg-neutral-700'}`}
                >
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${accentColorAuto ? 'left-[22px]' : 'left-0.5'}`} />
                </button>
              </div>
              <button
                type="button"
                onClick={() => setGradientDialogOpen(true)}
                disabled={busy || data === null}
                className="rounded-md px-1.5 py-1 text-[10px] font-medium text-indigo-300 underline decoration-indigo-400/40 underline-offset-2 transition hover:bg-neutral-800 hover:text-indigo-200 disabled:cursor-not-allowed disabled:opacity-40"
              >
                其他设置
              </button>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <div className="rounded-lg border border-slate-800 bg-neutral-950/60 p-3">
                <p className="text-[11px] font-medium text-slate-300">深色模式主题色</p>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="深色模式主题色"
                    value={accentColorDark || '#4f46e5'}
                    onChange={(event) => setAccentColorDark(event.target.value)}
                    disabled={busy || accentColorAuto}
                    className="h-8 w-10 cursor-pointer rounded-lg border border-slate-700 bg-neutral-950 p-1 disabled:opacity-50"
                  />
                  <span className="flex-1 font-mono text-[11px] text-slate-400">{accentColorAuto ? '自动取色' : accentColorDark || '默认'}</span>
                  {accentColorDark ? (
                    <button type="button" onClick={() => setAccentColorDark('')} disabled={busy || accentColorAuto} className={SECONDARY_BUTTON}>
                      恢复默认
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-neutral-950/60 p-3">
                <p className="text-[11px] font-medium text-slate-300">浅色模式主题色</p>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="浅色模式主题色"
                    value={accentColorLight || '#4f46e5'}
                    onChange={(event) => setAccentColorLight(event.target.value)}
                    disabled={busy || accentColorAuto}
                    className="h-8 w-10 cursor-pointer rounded-lg border border-slate-700 bg-neutral-950 p-1 disabled:opacity-50"
                  />
                  <span className="flex-1 font-mono text-[11px] text-slate-400">{accentColorAuto ? '自动取色' : accentColorLight || '默认'}</span>
                  {accentColorLight ? (
                    <button type="button" onClick={() => setAccentColorLight('')} disabled={busy || accentColorAuto} className={SECONDARY_BUTTON}>
                      恢复默认
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-neutral-950/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-medium text-slate-200">UI 底色</h3>
                <p className="mt-1 text-[11px] leading-5 text-slate-500">
                  设置侧栏、面板、卡片与空白区域的界面底色；深色与浅色模式可分别设置，留空时沿用当前默认颜色。开启自动取色后，会从当前主题背景图中提取 Vibrant 风格主色，并按 OKLCH 感知均匀模型生成低彩度、与主题色拉开明度和色相的底色，避免主题色与底色视觉重复；背景图没有明显彩色时生成中性底色。
                </p>
              </div>
              <div className="flex items-center gap-2">
                  <span className="text-[10px] text-slate-500">OKLCH 感知均匀自动取色</span>
                <button
                  type="button"
                  role="switch"
                  aria-label="UI 底色自动取色"
                  aria-checked={uiColorAuto}
                  onClick={() => setUiColorAuto(!uiColorAuto)}
                  disabled={busy}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${uiColorAuto ? 'bg-indigo-500' : 'bg-neutral-700'}`}
                >
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${uiColorAuto ? 'left-[22px]' : 'left-0.5'}`} />
                </button>
              </div>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <div className="rounded-lg border border-slate-800 bg-neutral-950/60 p-3">
                <p className="text-[11px] font-medium text-slate-300">深色模式 UI 底色</p>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="深色模式 UI 底色"
                    value={uiColorDark || '#020617'}
                    onChange={(event) => setUiColorDark(event.target.value)}
                    disabled={busy || uiColorAuto}
                    className="h-8 w-10 cursor-pointer rounded-lg border border-slate-700 bg-neutral-950 p-1 disabled:opacity-50"
                  />
                  <span className="flex-1 font-mono text-[11px] text-slate-400">{uiColorAuto ? '自动取色' : uiColorDark || '默认'}</span>
                  {uiColorDark ? (
                    <button type="button" onClick={() => setUiColorDark('')} disabled={busy || uiColorAuto} className={SECONDARY_BUTTON}>
                      恢复默认
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-neutral-950/60 p-3">
                <p className="text-[11px] font-medium text-slate-300">浅色模式 UI 底色</p>
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="浅色模式 UI 底色"
                    value={uiColorLight || '#f8fafc'}
                    onChange={(event) => setUiColorLight(event.target.value)}
                    disabled={busy || uiColorAuto}
                    className="h-8 w-10 cursor-pointer rounded-lg border border-slate-700 bg-neutral-950 p-1 disabled:opacity-50"
                  />
                  <span className="flex-1 font-mono text-[11px] text-slate-400">{uiColorAuto ? '自动取色' : uiColorLight || '默认'}</span>
                  {uiColorLight ? (
                    <button type="button" onClick={() => setUiColorLight('')} disabled={busy || uiColorAuto} className={SECONDARY_BUTTON}>
                      恢复默认
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-neutral-950/40 p-4">
            <div>
              <h3 className="text-xs font-medium text-slate-200">窗口不透明度</h3>
              <p className="mt-1 text-[11px] leading-5 text-slate-500">
                管理端分为一级窗口与二级及以上窗口，均可在 40%–100% 之间按 1% 连续调节。100% 时面板完全不透明；一级窗口设置同时应用于用户 Web。
              </p>
            </div>
            <div className="mt-4 space-y-4">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-medium text-slate-300">一级窗口（主界面）</p>
                    <p className="mt-0.5 text-[10px] leading-4 text-slate-500">管理端主页面、侧栏、卡片和登录页；并同步到用户 Web 主界面。</p>
                  </div>
                  <span className="w-12 text-right font-mono text-xs text-slate-300">{Math.round(opacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={1}
                  step={0.01}
                  value={opacity}
                  onChange={(event) => setOpacity(Number(event.target.value))}
                  disabled={busy}
                  aria-label="一级窗口不透明度"
                  className="mt-2 w-full accent-indigo-500"
                />
              </div>
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-medium text-slate-300">二级及以上窗口（弹窗 / 提示）</p>
                    <p className="mt-0.5 text-[10px] leading-4 text-slate-500">确认框、设置弹窗、更新窗口、提示消息和流量详情等；独立于一级窗口，不再叠加其不透明度。</p>
                  </div>
                  <span className="w-12 text-right font-mono text-xs text-slate-300">{Math.round(opacitySecondary * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={1}
                  step={0.01}
                  value={opacitySecondary}
                  onChange={(event) => setOpacitySecondary(Number(event.target.value))}
                  disabled={busy}
                  aria-label="二级及以上窗口不透明度"
                  className="mt-2 w-full accent-indigo-500"
                />
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-neutral-950/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-medium text-slate-200">背景蒙版</h3>
                <p className="mt-1 text-[11px] leading-5 text-slate-500">
                  在背景图片和 UI 之间增加一层可开关的蒙版。可调整蒙版颜色不透明度和背景模糊度，柔化背景与界面的割裂感；关闭时保持原样。
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="背景蒙版"
                aria-checked={maskEnabled}
                onClick={() => setMaskEnabled(!maskEnabled)}
                disabled={busy}
                className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${maskEnabled ? 'bg-indigo-500' : 'bg-neutral-700'}`}
              >
                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${maskEnabled ? 'left-[22px]' : 'left-0.5'}`} />
              </button>
            </div>
            <div className="mt-4 space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300">蒙版不透明度</span>
                  <span className="font-mono text-xs text-slate-300">{Math.round(maskOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={maskOpacity}
                  onChange={(event) => setMaskOpacity(Number(event.target.value))}
                  disabled={busy || !maskEnabled}
                  aria-label="蒙版不透明度"
                  className="mt-2 w-full accent-indigo-500 disabled:opacity-50"
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300">背景模糊度</span>
                  <span className="font-mono text-xs text-slate-300">{maskBlur}px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={maskBlur}
                  onChange={(event) => setMaskBlur(Number(event.target.value))}
                  disabled={busy || !maskEnabled}
                  aria-label="背景模糊度"
                  className="mt-2 w-full accent-indigo-500 disabled:opacity-50"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              disabled={busy || data === null}
              className={DANGER_BUTTON}
              title="清除自定义颜色、渐变对应色、不透明度、蒙版、背景与字体，恢复默认外观"
            >
              恢复默认
            </button>
            <button
              type="button"
              onClick={() => void applyExamplePreset()}
              disabled={busy || data === null}
              className={SECONDARY_BUTTON}
              title="导入内置示例个性化：远端当前配置（自动主题色、深/浅背景、自定义字体、86%/96% 不透明度与背景蒙版）"
            >
              示例个性化
            </button>
            <button type="button" onClick={() => void save()} disabled={busy || data === null} className={PRIMARY_BUTTON}>
              {saving ? <Spinner className="h-3.5 w-3.5" /> : null}
              {saving ? '保存中…' : '保存外观设置'}
            </button>
          </div>

          <div className="rounded-xl border border-slate-800 bg-neutral-950/40 p-4">
            <h3 className="text-xs font-medium text-slate-200">背景图片</h3>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">
              深色与浅色模式可分别导入背景，根据当前主题自动切换。支持 PNG / JPEG / WebP / GIF。{isWebAdmin ? '当前为 Web 管理模式：通过浏览器选择并上传文件。' : '当前为桌面 GUI 管理模式：通过系统文件选择框选择并复制到数据目录。'}
            </p>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              {backgroundOptions.map((option) => {
                const Icon = option.icon;
                const pending = assetPending === option.kind;
                const asset = option.asset;
                return (
                  <div key={option.kind} className="rounded-lg border border-slate-800 bg-neutral-950/60 p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                          <Icon className="h-3.5 w-3.5 text-indigo-400" />
                          {option.title}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">{option.hint}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          ref={option.input}
                          type="file"
                          accept=".png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif"
                          className="hidden"
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (file) void importFile(option.kind, file);
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => chooseAsset(option.kind)}
                          disabled={busy}
                          className={SECONDARY_BUTTON}
                          aria-label={`${asset ? '更换' : '导入'}${option.title}`}
                        >
                          {pending ? <Spinner className="h-3.5 w-3.5" /> : null}
                          {asset ? '更换' : isWebAdmin ? '上传' : '选择'}
                        </button>
                        {asset ? (
                          <button type="button" onClick={() => void removeAsset(option.kind)} disabled={busy} className={DANGER_BUTTON} aria-label={`移除${option.title}`}>
                            <TrashIcon className="h-3.5 w-3.5" />
                            移除
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {asset ? (
                      <div className="mt-2.5 flex items-center gap-2.5">
                        <img src={asset.dataUrl} alt="" className="h-16 w-24 shrink-0 rounded-md border border-slate-700 object-cover" />
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-slate-200">{asset.name}</p>
                          <p className="mt-1 text-[11px] text-slate-500">{formatBytes(asset.size)} · {asset.mimeType}</p>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-2.5 rounded-md border border-dashed border-slate-800 px-2.5 py-3 text-[11px] text-slate-500">尚未导入背景</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-neutral-950/40 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-xs font-medium text-slate-200">界面字体</h3>
                <p className="mt-1 text-[11px] leading-5 text-slate-500">支持 WOFF2 / WOFF / TTF / OTF；导入后同时应用于管理端和用户 Web。{isWebAdmin ? '当前为 Web 管理模式：通过浏览器选择并上传字体。' : '当前为桌面 GUI 管理模式：通过系统文件选择框选择并复制到数据目录。'}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fontInput}
                  type="file"
                  accept=".woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void importFile('font', file);
                  }}
                />
                <button type="button" onClick={() => chooseAsset('font')} disabled={busy} className={SECONDARY_BUTTON}>
                  {assetPending === 'font' ? <Spinner className="h-3.5 w-3.5" /> : null}
                  {data?.font ? '更换字体' : isWebAdmin ? '上传字体文件' : '选择字体文件'}
                </button>
                {data?.font ? (
                  <button type="button" onClick={() => void removeAsset('font')} disabled={busy} className={DANGER_BUTTON}>
                    <TrashIcon className="h-3.5 w-3.5" />
                    移除
                  </button>
                ) : null}
              </div>
            </div>
            {data?.font ? (
              <div className="mt-3 rounded-lg border border-slate-800 bg-neutral-950/60 px-3 py-2.5">
                <p className="truncate text-xs font-medium text-slate-200">{data.font.name}</p>
                <p className="mt-1 text-[11px] text-slate-500">{formatBytes(data.font.size)} · {data.font.mimeType} · 字体预览：CloudBox 管理端 0123456789</p>
              </div>
            ) : (
              <p className="mt-3 rounded-lg border border-dashed border-slate-800 px-3 py-2 text-[11px] text-slate-500">尚未导入自定义字体，当前使用系统默认字体。</p>
            )}
          </div>

          <p className="text-[11px] leading-5 text-slate-500">
            背景图片和字体保存在数据目录的 admin-personalization 文件夹中。允许的最大大小由「底层安全控制」中的“管理端背景图片上限”和“管理端字体文件上限”控制。保存后用户 Web 会自动轮询同步；修改主题色或深/浅色背景时会立即切换对应素材。
          </p>
        </div>
      )}
      {confirmReset ? (
        <ConfirmDialog
          title="恢复默认外观？"
          description="将清除自定义的深/浅主题色、UI 底色、渐变对应色、窗口不透明度、背景蒙版、背景图片和字体，并恢复默认外观。此操作不可撤销。"
          confirmLabel="恢复默认"
          danger
          onClose={() => setConfirmReset(false)}
          onConfirm={resetPersonalization}
        />
      ) : null}
      {gradientDialogOpen ? (
        <GradientSettingsDialog
          initial={gradients}
          onClose={() => setGradientDialogOpen(false)}
          onSave={saveGradients}
        />
      ) : null}
    </CollapsibleSection>
  );
}
