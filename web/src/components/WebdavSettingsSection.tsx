import { useEffect, useState } from 'react';
import { api, type WebdavStatus } from '../api/client.ts';
import { DialogShell } from './Dialog.tsx';

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* fall through */ }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try { document.execCommand('copy'); } finally { area.remove(); }
}

export function WebdavSettingsDialog({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<WebdavStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.webdavStatus().then((next) => {
      if (!cancelled) setStatus(next);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : 'WebDAV 状态读取失败');
    });
    return () => { cancelled = true; };
  }, []);

  const run = async (action: () => Promise<WebdavStatus>, message: string): Promise<void> => {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const next = await action();
      setStatus(next);
      setNotice(message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'WebDAV 操作失败');
    } finally {
      setPending(false);
    }
  };

  const copy = async (text: string, message: string): Promise<void> => {
    try { await copyText(text); setError(null); setNotice(message); }
    catch { setError('复制失败，请手动选择内容复制'); }
  };

  const enabled = status?.enabled === true;
  const url = status?.url ?? '';
  const username = status?.username ?? '';
  const token = status?.token ?? '';
  const expiresText = status?.expiresAt
    ? new Date(status.expiresAt).toLocaleString()
    : '不限';

  return (
    <DialogShell
      title="WebDAV 设置"
      description="启用后可用 WebDAV 客户端把个人网盘挂载为本地磁盘/网络驱动器。使用独立 WebDAV 令牌，不直接使用登录密码。"
      onClose={onClose}
      width="lg"
      scrollable
      footer={<button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300">关闭</button>}
    >
      <div className="space-y-3">
        {!status ? (
          <p className="text-xs text-slate-500">正在读取 WebDAV 状态…</p>
        ) : !enabled ? (
          <div className="space-y-2">
            <p className="text-xs text-slate-500 dark:text-slate-400">当前未启用 WebDAV。</p>
            <button type="button" disabled={pending} onClick={() => void run(() => api.enableWebdav(), 'WebDAV 已启用')} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
              {pending ? '处理中…' : '启用 WebDAV'}
            </button>
          </div>
        ) : (
          <>
            <div>
              <p className="mb-1 text-[11px] text-slate-500">WebDAV 地址</p>
              <div className="flex gap-2">
                <input readOnly value={url} onFocus={(event) => event.currentTarget.select()} aria-label="WebDAV 地址" className="user-dialog-field min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300" />
                <button type="button" onClick={() => void copy(url, 'WebDAV 地址已复制')} className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-600 dark:border-slate-600 dark:text-slate-300">复制</button>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="mb-1 text-[11px] text-slate-500">用户名</p>
                <div className="flex gap-2">
                  <input readOnly value={username} onFocus={(event) => event.currentTarget.select()} aria-label="WebDAV 用户名" className="user-dialog-field min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-700" />
                  <button type="button" onClick={() => void copy(username, '用户名已复制')} className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-600 dark:border-slate-600 dark:text-slate-300">复制</button>
                </div>
              </div>
              <div>
                <p className="mb-1 text-[11px] text-slate-500">WebDAV 专用令牌</p>
                <div className="flex gap-2">
                  <input readOnly value={token} onFocus={(event) => event.currentTarget.select()} aria-label="WebDAV 令牌" className="user-dialog-field min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs dark:border-slate-700" />
                  <button type="button" onClick={() => void copy(token, '令牌已复制')} className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-600 dark:border-slate-600 dark:text-slate-300">复制</button>
                </div>
              </div>
            </div>
            <p className="text-[11px] text-slate-500">令牌有效期：{expiresText}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={pending} onClick={() => void run(() => api.resetWebdavToken(), 'WebDAV 令牌已重置，旧令牌立即失效')} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-600 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300">重置令牌</button>
              <button type="button" disabled={pending} onClick={() => void run(() => api.disableWebdav(), 'WebDAV 已停用')} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-600 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300">停用</button>
              <button type="button" disabled={pending} onClick={() => void run(() => api.deleteWebdav(), 'WebDAV 令牌已删除')} className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs text-rose-600 disabled:opacity-50 dark:border-rose-800 dark:text-rose-400">删除</button>
            </div>
            <div className="space-y-3 border-t border-slate-200 pt-3 text-xs leading-5 dark:border-slate-700">
              <div className="user-dialog-field rounded-lg p-3">
                <p className="font-medium text-slate-800 dark:text-slate-100">Windows 映射</p>
                <code className="user-dialog-code mt-2 block select-all overflow-x-auto whitespace-pre rounded-lg px-3 py-2 text-slate-700 dark:text-indigo-200">{`net use Z: ${url} /user:${username} ${token}`}</code>
                <p className="mt-2 text-slate-500">也可在 Windows 资源管理器“映射网络驱动器”中填写上面的 WebDAV 地址，用户名和令牌同上。</p>
              </div>
              <div className="user-dialog-field rounded-lg p-3">
                <p className="font-medium text-slate-800 dark:text-slate-100">Rclone</p>
                <code className="user-dialog-code mt-2 block select-all overflow-x-auto whitespace-pre rounded-lg px-3 py-2 text-slate-700 dark:text-indigo-200">{`[cloudbox]\ntype = webdav\nurl = ${url}\nvendor = other\nuser = ${username}\npass = ${token}`}</code>
                <p className="mt-2 text-slate-500">Rclone 的 pass 建议先通过 <code>rclone obscure</code> 处理；令牌等同密码，请勿泄露。</p>
              </div>
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                <p className="font-medium">使用提示</p>
                <p className="mt-1">Windows WebClient 默认有 50MB 单文件限制和约 30 分钟上传超时；大文件建议使用 Rclone 或 CloudDrive2。HTTP 为明文传输，优先通过 HTTPS 连接。</p>
                <p className="mt-1">如 Windows 映射后容量显示与网页配额不一致，请断开重新映射或重启 WebClient 服务；以服务端配额为准。</p>
              </div>
            </div>
          </>
        )}
        {notice ? <p className="text-xs text-emerald-600 dark:text-emerald-400">{notice}</p> : null}
        {error ? <p className="text-xs text-rose-500">{error}</p> : null}
      </div>
    </DialogShell>
  );
}
