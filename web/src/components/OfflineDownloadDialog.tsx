import { useState } from 'react';
import { api } from '../api/client.ts';
import { DialogShell } from './Dialog.tsx';
import { DownloadIcon } from './Icons.tsx';

interface Props {
  currentPath: string;
  allowBt: boolean;
  onClose: () => void;
  onStarted: (taskId: string) => void;
}

export function OfflineDownloadDialog({ currentPath, allowBt, onClose, onStarted }: Props) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    const value = url.trim();
    if (!value) { setError('请输入下载地址'); return; }
    if (/^magnet:/i.test(value) && !allowBt) { setError('管理员已关闭 BT / DHT 下载'); return; }
    setPending(true);
    setError(null);
    try {
      const result = await api.offlineDownload(value, currentPath, name.trim() || undefined);
      onStarted(result.taskId);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建下载任务失败');
    } finally {
      setPending(false);
    }
  };

  return (
    <DialogShell
      title="离线下载"
      description="支持 HTTP / HTTPS / FTP 直链，以及磁力链和 .torrent 种子。下载完成后自动进入当前目录。"
      onClose={onClose}
      footer={(
        <>
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700">取消</button>
          <button type="button" disabled={pending} onClick={() => void submit()} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white disabled:opacity-50">
            {pending ? '创建中…' : '开始下载'}
          </button>
        </>
      )}
    >
      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
        下载地址
        <textarea
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          rows={3}
          autoFocus
          placeholder="https://example.com/file.zip&#10;magnet:?xt=urn:btih:...&#10;ftp://example.com/file.iso"
          className="mt-1.5 w-full resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-neutral-900"
        />
        <span className="mt-1 block text-[11px] text-slate-400">最多 65,536 字符；磁力链接的 tracker 只保留前 30 个。</span>
      </label>
      <label className="mt-3 block text-xs font-medium text-slate-600 dark:text-slate-300">
        保存名称（可选）
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={255}
          placeholder="留空则自动从地址或种子名推断"
          className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-neutral-900"
        />
      </label>
      <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
        保存到：{currentPath || '根目录'}。内网、本机和重定向地址会被服务端拦截。
      </p>
      {error ? <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">{error}</p> : null}
      <div className="mt-3 flex items-center gap-2 text-[11px] text-slate-400">
        <DownloadIcon className="h-4 w-4" />
        <span>任务会进入任务队列；可在任务中心查看速度、进度、暂停或取消。</span>
      </div>
    </DialogShell>
  );
}
