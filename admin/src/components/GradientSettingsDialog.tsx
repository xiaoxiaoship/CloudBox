import { useState } from 'react';
import type { GradientSettings } from '../../../src/shared/ipcTypes.ts';
import { AlertIcon, Spinner } from './Icons.tsx';
import { Modal } from './Dialog.tsx';

const FALLBACK_DARK = '#0ea5e9';
const FALLBACK_LIGHT = '#e0f2fe';

export function GradientSettingsDialog({
  initial,
  onClose,
  onSave,
}: {
  initial: GradientSettings;
  onClose: () => void;
  onSave: (next: GradientSettings) => Promise<void>;
}) {
  const [draft, setDraft] = useState<GradientSettings>({ ...initial });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try {
      await onSave({ ...draft });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败');
    } finally {
      setPending(false);
    }
  };

  return (
    <Modal
      title="其他设置"
      description="统一设置头像、容量条、用户 Web 登录页、管理端初始化页和用户 Web 登录后主页的渐变对应色。"
      onClose={pending ? () => {} : onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 transition hover:bg-neutral-800 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={pending}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-60"
          >
            {pending ? <Spinner className="h-4 w-4" /> : null}
            {pending ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error ? (
          <div className="flex items-start gap-2 rounded-xl border border-rose-900/60 bg-rose-950/20 px-3 py-2 text-xs text-rose-300">
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{error}</span>
          </div>
        ) : null}

        <div className="rounded-xl border border-slate-800 bg-neutral-950/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-medium text-slate-200">渐变对应色</h3>
              <p className="mt-1 text-[11px] leading-5 text-slate-500">
                该颜色统一应用到所有渐变目标；深色与浅色模式可分别设置，留空时各目标使用默认色。开启自动派生后，会按当前模式的主题色在 OKLCH 中计算一个统一对应色。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-slate-500">自动选择派生色</span>
              <button
                type="button"
                role="switch"
                aria-label="渐变对应色自动派生"
                aria-checked={draft.auto}
                onClick={() => setDraft({ ...draft, auto: !draft.auto })}
                disabled={pending}
                className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${draft.auto ? 'bg-indigo-500' : 'bg-neutral-700'}`}
              >
                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${draft.auto ? 'left-[22px]' : 'left-0.5'}`} />
              </button>
            </div>
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {([
              ['colorDark', '深色模式渐变对应色', FALLBACK_DARK],
              ['colorLight', '浅色模式渐变对应色', FALLBACK_LIGHT],
            ] as const).map(([field, label, fallback]) => {
              const value = draft[field];
              return (
                <div key={field} className="rounded-lg border border-slate-800 bg-neutral-950/60 p-3">
                  <p className="text-[11px] font-medium text-slate-300">{label}</p>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="color"
                      aria-label={label}
                      value={value || fallback}
                      onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
                      disabled={pending || draft.auto}
                      className="h-8 w-10 cursor-pointer rounded-lg border border-slate-700 bg-neutral-950 p-1 disabled:opacity-50"
                    />
                    <span className="flex-1 font-mono text-[11px] text-slate-400">
                      {draft.auto ? '自动派生' : value || '默认'}
                    </span>
                    {value && !draft.auto ? (
                      <button
                        type="button"
                        onClick={() => setDraft({ ...draft, [field]: '' })}
                        disabled={pending}
                        className="rounded-md px-1.5 py-1 text-[10px] text-slate-400 transition hover:bg-neutral-800 hover:text-slate-200 disabled:opacity-50"
                      >
                        恢复默认
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <p className="text-[11px] leading-5 text-slate-500">
          手动设置会覆盖所有渐变目标。开启自动派生后，手动颜色会保留但暂不生效；关闭后恢复使用手动值，未设置时使用各目标的默认色。
        </p>
      </div>
    </Modal>
  );
}
