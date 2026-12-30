import { useEffect, useState } from 'react';
import { api, type GuestLinkView } from '../api/client.ts';
import { DialogShell } from './Dialog.tsx';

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

export function GuestSettingsDialog({ addressMode, onClose }: { addressMode: 'auto' | 'public'; onClose: () => void }) {
  const [guestLink, setGuestLink] = useState<GuestLinkView | null>(null);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.guestStatus().then((status) => {
      if (!cancelled) setGuestLink(status.link);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : '读取访客状态失败');
    });
    return () => { cancelled = true; };
  }, []);

  const createLink = async (value: string): Promise<void> => {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const link = await api.createGuestLink(value);
      setGuestLink(link);
      setPassword('');
      setNotice('访客链接已生成，旧链接已失效');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '生成访客链接失败');
    } finally {
      setPending(false);
    }
  };

  const revokeLink = async (): Promise<void> => {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      await api.revokeGuestLink();
      setGuestLink(null);
      setNotice('访客链接已撤销，所有访客会话立即失效');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '撤销访客链接失败');
    } finally {
      setPending(false);
    }
  };

  const copyLink = async (): Promise<void> => {
    if (guestLink === null) return;
    try {
      await copyText(guestLink.url);
      setNotice('链接已复制到剪贴板');
    } catch {
      setError('复制失败，请手动选择链接复制');
    }
  };

  return (
    <DialogShell
      title="访客模式设置"
      description="生成只读访客链接，访客只能预览与下载，不能上传、删除、改名或分享。链接有效期由管理员设置。"
      onClose={onClose}
      width="lg"
      scrollable
    >
      <div className="space-y-3">
        {guestLink !== null ? (
          <div className="space-y-2">
            <div>
              <p className="mb-1 text-[11px] text-slate-500 dark:text-slate-400">{addressMode === 'public' ? '公网地址（固定 IP/域名）' : '自动地址（当前 IP/域名）'}</p>
              <div className="flex gap-2">
                <input readOnly value={guestLink.url} onFocus={(event) => event.currentTarget.select()} className="user-dialog-field min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300" aria-label="访客链接" />
                <button type="button" onClick={() => void copyLink()} className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-600 dark:border-slate-600 dark:text-slate-300">复制</button>
              </div>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {guestLink.expiresAt === 0 ? '永久有效' : `有效期至 ${new Date(guestLink.expiresAt).toLocaleString('zh-CN')}`}
              {guestLink.hasPassword ? ' · 已设置访问密码' : ' · 无访问密码'}
            </p>
            <label className="block text-xs text-slate-500">访问密码
              <div className="mt-1 flex gap-2">
                <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} maxLength={128} className="user-dialog-field min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700" placeholder={guestLink.hasPassword ? '输入新密码以更新' : '留空则保持无密码，或输入密码'} />
                <button type="button" onClick={() => void createLink(password)} disabled={pending || (guestLink.hasPassword && password === '')} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white disabled:opacity-50">
                  {guestLink.hasPassword ? '更新密码' : '设置密码'}
                </button>
              </div>
            </label>
            <div className="flex flex-wrap gap-2">
              {guestLink.hasPassword ? <button type="button" onClick={() => void createLink('')} disabled={pending} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-600 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300">清除密码</button> : null}
              <button type="button" onClick={() => void revokeLink()} disabled={pending} className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs text-rose-600 disabled:opacity-50 dark:border-rose-800 dark:text-rose-400">撤销链接</button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <label className="block text-xs text-slate-500">访问密码（可选，留空表示无密码）
              <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} maxLength={128} className="user-dialog-field mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700" placeholder="留空则任何人凭链接直接访问" />
            </label>
            <button type="button" onClick={() => void createLink(password)} disabled={pending} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white disabled:opacity-50">生成访客链接</button>
          </div>
        )}
        {guestLink === null && password !== '' ? <p className="text-[11px] text-slate-500 dark:text-slate-400">留空密码并点击生成，即可创建无密码链接。</p> : null}
        {notice ? <p className="text-xs text-emerald-600 dark:text-emerald-400">{notice}</p> : null}
        {error ? <p className="text-xs text-rose-500">{error}</p> : null}
      </div>
    </DialogShell>
  );
}
