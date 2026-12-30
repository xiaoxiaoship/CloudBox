import { useEffect, useState } from 'react';
import { api } from '../api/client.ts';
import { DialogShell } from './Dialog.tsx';

interface ShareRow {
  id: number;
  token: string;
  path: string;
  url: string;
  file_path: string;
  expires_at: number;
  created_at: number;
  expired: boolean;
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* fall through */ }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('copy failed');
}

export function ShareManagementDialog({ onClose }: { onClose: () => void }) {
  const [shares, setShares] = useState<ShareRow[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.listShares().then((rows) => {
      if (!cancelled) setShares(rows);
    }).catch((cause: unknown) => {
      if (!cancelled) {
        setShares([]);
        setError(cause instanceof Error ? cause.message : '读取直链分享失败');
      }
    });
    return () => { cancelled = true; };
  }, []);

  const revoke = async (id: number): Promise<void> => {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      await api.revokeShare(id);
      setShares((current) => (current ?? []).filter((share) => share.id !== id));
      setNotice('分享链接已删除');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除分享失败');
    } finally {
      setPending(false);
    }
  };

  const copy = async (url: string): Promise<void> => {
    try {
      await copyText(url);
      setError(null);
      setNotice('分享链接已复制到剪贴板');
    } catch {
      setError('复制失败，请手动选择链接复制');
    }
  };

  return (
    <DialogShell
      title="直链分享管理"
      description="查看、复制或删除已创建的直链分享链接。"
      onClose={onClose}
      width="lg"
      scrollable
    >
      <div className="space-y-3">
        {shares === null ? <p className="text-xs text-slate-500">正在读取直链分享…</p> : shares.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">暂无直链分享</p>
        ) : (
          <ul className="max-h-[55vh] space-y-2 overflow-auto pr-1">
            {shares.map((share) => (
              <li key={share.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-xs font-medium text-slate-700 dark:text-slate-200" title={share.file_path}>{share.file_path}</p>
                  <button type="button" disabled={pending} onClick={() => void revoke(share.id)} className="shrink-0 text-[11px] text-rose-500 disabled:opacity-50">删除</button>
                </div>
                <div className="mt-2 flex gap-2">
                  <input readOnly value={share.url} onFocus={(event) => event.currentTarget.select()} className="user-dialog-field min-w-0 flex-1 rounded border border-slate-200 px-2 py-1 text-[11px] dark:border-slate-700" aria-label="分享链接" />
                  <button type="button" onClick={() => void copy(share.url)} className="shrink-0 rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-neutral-800">复制</button>
                </div>
                <p className={`mt-1 text-[11px] ${share.expired ? 'text-amber-500' : 'text-slate-500'}`}>{share.expired ? '已过期' : `有效期至 ${new Date(share.expires_at).toLocaleString('zh-CN')}`}</p>
              </li>
            ))}
          </ul>
        )}
        {notice ? <p className="text-xs text-emerald-600 dark:text-emerald-400">{notice}</p> : null}
        {error ? <p className="text-xs text-rose-500">{error}</p> : null}
      </div>
    </DialogShell>
  );
}
