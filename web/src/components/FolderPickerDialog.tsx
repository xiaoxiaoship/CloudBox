import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type FileEntry } from '../api/client.ts';
import { DialogShell } from './Dialog.tsx';
import { ChevronLeftIcon, FolderIcon, Spinner } from './Icons.tsx';

interface FolderPickerDialogProps {
  title: string;
  description?: string;
  initialPath?: string;
  confirmLabel: string;
  excludePaths?: string[];
  onClose: () => void;
  onConfirm: (destination: string) => Promise<void>;
}

export function FolderPickerDialog({
  title,
  description,
  initialPath = '',
  confirmLabel,
  excludePaths = [],
  onClose,
  onConfirm,
}: FolderPickerDialogProps) {
  const [currentPath, setCurrentPath] = useState(initialPath);
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [directories, setDirectories] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const loadDirectory = useCallback(async (target: string): Promise<void> => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const listing = await api.list(target);
      if (seq !== requestSeq.current) return;
      setCurrentPath(listing.path);
      setParentPath(listing.parent);
      setDirectories(
        listing.entries
          .filter((entry) => entry.type === 'dir')
          .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
      );
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      setError(cause instanceof Error ? cause.message : '读取网盘目录失败');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDirectory(initialPath);
    return () => { requestSeq.current += 1; };
  }, [initialPath, loadDirectory]);

  const confirm = async (): Promise<void> => {
    if (loading || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(currentPath);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '操作失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogShell
      title={title}
      description={description}
      onClose={submitting ? () => {} : onClose}
      width="lg"
      scrollable
      footer={(
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-neutral-800"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={loading || submitting}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {submitting ? <Spinner className="h-4 w-4" /> : null}
            {submitting ? '处理中…' : confirmLabel}
          </button>
        </>
      )}
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => { if (parentPath !== null) void loadDirectory(parentPath); }}
            disabled={parentPath === null || loading || submitting}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-neutral-800"
          >
            <ChevronLeftIcon className="h-3.5 w-3.5" />
            上一级目录
          </button>
          <span className="ml-auto rounded-lg bg-slate-100 px-3 py-1.5 text-xs text-slate-500 dark:bg-neutral-800 dark:text-slate-400">
            当前目录：{currentPath || '根目录'}
          </span>
        </div>

        <div className="max-h-80 min-h-40 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/60 p-1.5 dark:border-slate-700 dark:bg-neutral-950/30">
          {loading ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-xs text-slate-500">
              <Spinner className="h-4 w-4" />
              正在读取目录…
            </div>
          ) : (
            <>
              {directories.map((entry) => {
                const excluded = excludePaths.includes(entry.path);
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => { if (!excluded) void loadDirectory(entry.path); }}
                    disabled={excluded || submitting}
                    title={excluded ? '这是正在移动或复制的项目，不能选择它自身' : entry.name}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-slate-700 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-200 dark:hover:bg-neutral-800"
                  >
                    <FolderIcon className="h-4 w-4 shrink-0 text-amber-500 dark:text-amber-400" />
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                    {excluded ? <span className="text-[11px] text-slate-400">不可选择</span> : <ChevronLeftIcon className="h-4 w-4 rotate-180 text-slate-400" />}
                  </button>
                );
              })}
              {directories.length === 0 ? (
                <p className="px-3 py-10 text-center text-xs text-slate-500">当前目录没有子文件夹，可直接确认当前目录。</p>
              ) : null}
            </>
          )}
        </div>

        {error ? <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">{error}</p> : null}
        <p className="text-[11px] text-slate-500 dark:text-slate-400">点击文件夹进入目录；确认后操作会应用到当前目录。</p>
      </div>
    </DialogShell>
  );
}
