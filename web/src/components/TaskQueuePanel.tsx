import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, type BackgroundTask } from '../api/client.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { formatBytes, formatRemaining } from '../lib/format.ts';
import { CheckIcon, Spinner, UploadIcon, XIcon } from './Icons.tsx';
import { DownloadPeersDialog } from './DownloadPeersDialog.tsx';
import { useFloatingAvoidance } from '../lib/useFloatingAvoidance.ts';

const LABELS: Record<string, string> = { upload: '上传', extract: '解压', compress: '压缩', scan: '查杀', download: '下载' };
const STATUS: Record<string, string> = { running: '进行中', scanning: '查杀中', queued: '排队中', pending: '等待', paused: '已暂停', cancelled: '已取消', completed: '已完成', clean: '安全', infected: '有风险', failed: '失败', skipped: '跳过' };

function payloadOf(task: BackgroundTask): Record<string, unknown> {
  return (task as unknown as { payload?: Record<string, unknown> }).payload ?? {};
}

function taskName(task: BackgroundTask): string {
  const payload = payloadOf(task);
  if (task.type === 'upload') return String(payload.name ?? '上传文件');
  if (task.type === 'compress') return String(payload.archiveName ?? '压缩任务');
  if (task.type === 'extract') return String(payload.filePath ?? '解压任务').split('/').pop() ?? '解压任务';
  if (task.type === 'download') return String(payload.displayName ?? payload.name ?? '离线下载');
  return String(payload.path ?? '查杀任务').split('/').pop() ?? '查杀任务';
}

function progressOf(task: BackgroundTask, localProgress?: number): number {
  if (localProgress !== undefined) return localProgress;
  const recorded = (task as unknown as { progress?: number }).progress;
  if (typeof recorded === 'number') return recorded;
  return task.status === 'completed' || task.status === 'clean' ? 1 : 0;
}

export function TaskQueuePanel() {
  const uploads = useAppStore((state) => state.uploads);
  const cancelUpload = useAppStore((state) => state.cancelUpload);
  const clearFinishedUploads = useAppStore((state) => state.clearFinishedUploads);
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [peersTask, setPeersTask] = useState<BackgroundTask | null>(null);
  const entryRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const obstacles = '[data-floating-obstacle="audio"], [data-floating-obstacle="plugin-slot"]';
  const entryAvoidance = useFloatingAvoidance(entryRef, { enabled: !expanded, selector: obstacles });
  const panelAvoidance = useFloatingAvoidance(panelRef, { enabled: expanded, selector: obstacles });

  const load = async (): Promise<void> => {
    try { setTasks(await api.tasks()); } catch { /* ignore */ }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 2000);
    const onChange = (): void => { void load(); };
    window.addEventListener('cloudbox:tasks-changed', onChange);
    return () => { window.clearInterval(timer); window.removeEventListener('cloudbox:tasks-changed', onChange); };
  }, []);

  const localByTask = useMemo(() => new Map(uploads.filter((item) => item.taskId).map((item) => [item.taskId!, item])), [uploads]);
  const serverIds = new Set(tasks.map((task) => task.id));
  const pendingLocal = uploads.filter((item) => !item.taskId || !serverIds.has(item.taskId));
  const total = tasks.length + pendingLocal.length;

  useEffect(() => {
    if (total > 0) setExpanded(true);
  }, [total > 0]);

  if (!expanded) {
    return (
      <button
        ref={entryRef}
        type="button"
        onClick={() => setExpanded(true)}
        className="fixed bottom-5 right-5 z-40 flex h-12 items-center gap-2 rounded-full border border-slate-200 bg-white px-4 text-slate-600 shadow-xl shadow-slate-900/10 transition-colors duration-200 hover:-translate-y-0.5 hover:text-indigo-600 dark:border-slate-700 dark:bg-neutral-900 dark:text-slate-300 dark:shadow-black/40 dark:hover:text-indigo-300"
        data-floating-obstacle="task-queue"
        style={{ marginBottom: `${entryAvoidance}px` }}
        aria-label="打开任务队列"
        title="任务队列"
      >
        <UploadIcon className="h-5 w-5" />
        <span className="text-sm font-medium">任务队列</span>
        {total > 0 ? (
          <span className="min-w-5 rounded-full bg-indigo-600 px-1.5 py-0.5 text-center text-[10px] font-semibold text-white">
            {total > 99 ? '99+' : total}
          </span>
        ) : null}
      </button>
    );
  }

  const clearAll = async (): Promise<void> => {
    await api.clearTasks().catch(() => {});
    clearFinishedUploads();
    await load();
  };

  return createPortal(
    <section
      ref={panelRef}
      aria-label="任务队列"
      data-floating-obstacle="task-queue"
      style={{ marginBottom: `${panelAvoidance}px` }}
      className="user-secondary-surface fixed inset-x-3 bottom-3 z-40 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/10 transition-colors duration-200 dark:border-slate-800 dark:bg-neutral-900 dark:shadow-black/40 sm:inset-x-auto sm:bottom-5 sm:right-5 sm:w-96"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
        <button type="button" onClick={() => setExpanded((value) => !value)} className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
          <UploadIcon className="h-4 w-4 text-indigo-500" />
          任务队列
          <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500 dark:bg-neutral-800 dark:text-slate-400">{total}</span>
        </button>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void clearAll()} className="text-xs text-slate-400 hover:text-slate-600">清除列表</button>
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-neutral-800 dark:hover:text-slate-200"
            aria-label="收起任务队列"
            title="收起任务队列"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {expanded ? (
        <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
          {tasks.map((task) => {
            const local = localByTask.get(task.id);
            const progress = progressOf(task, local?.progress);
            const done = task.status === 'completed' || task.status === 'clean';
            const failed = task.status === 'failed' || task.status === 'infected' || task.status === 'cancelled';
            const speed = task.speed ?? 0;
            const remaining = task.type === 'download' && speed > 0 && (task.totalBytes ?? 0) > (task.completedBytes ?? 0)
              ? formatRemaining(((task.totalBytes ?? 0) - (task.completedBytes ?? 0)) / speed)
              : '';
            return (
              <li key={task.id} className="px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="shrink-0">{task.status === 'running' || task.status === 'scanning' ? <Spinner className="h-4 w-4 text-indigo-500" /> : done ? <CheckIcon className="h-4 w-4 text-emerald-500" /> : failed ? <XIcon className="h-4 w-4 text-rose-400" /> : null}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="truncate text-xs font-medium text-slate-700 dark:text-slate-200" title={taskName(task)}>{taskName(task)}</p>
                      <span className="shrink-0 text-[11px] text-slate-400">{LABELS[task.type] ?? task.type} · {STATUS[task.status] ?? task.status}</span>
                    </div>
                    {task.type === 'download' ? (
                      <>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-neutral-800">
                          <div className={`h-full rounded-full ${failed ? 'bg-rose-400' : done ? 'bg-emerald-400' : 'bg-indigo-500'}`} style={{ width: `${Math.round(progress * 100)}%` }} />
                        </div>
                        <div className="mt-0.5 flex justify-between text-[10px] text-slate-400">
                          <span>{task.error ?? ''}</span>
                          <span>{task.status === 'queued' || task.status === 'pending' ? `排队中${typeof task.queuePosition === 'number' ? `（前方还有 ${task.queuePosition} 个任务）` : ''}` : `${formatBytes(task.completedBytes ?? 0)} / ${formatBytes(task.totalBytes ?? 0)} · ${formatBytes(speed)}/s${remaining ? ` · 剩余 ${remaining}` : ''}`}</span>
                        </div>
                      </>
                    ) : null}
                  </div>
                  {task.type === 'download' && task.status === 'running' && payloadOf(task).kind === 'bt' ? <button type="button" onClick={() => setPeersTask(task)} className="text-[11px] text-indigo-500">查看节点</button> : null}
                  {task.type !== 'upload' && (task.status === 'cancelled' || task.status === 'failed') ? <button type="button" onClick={() => void api.restartTask(task.id).then(load)} className="text-[11px] text-indigo-500">重开</button> : null}
                  {task.status === 'running' || task.status === 'scanning' || (task.type === 'download' && (task.status === 'queued' || task.status === 'pending' || task.status === 'paused')) ? <button type="button" onClick={() => void api.cancelTask(task.id).then(load)} className="text-[11px] text-rose-500">取消</button> : null}
                  {task.type === 'download' && task.status === 'paused' ? <button type="button" onClick={() => void api.resumeTask(task.id).then(load)} className="text-[11px] text-indigo-500">继续</button> : null}
                  {task.type === 'download' && task.status === 'running' ? <button type="button" onClick={() => void api.pauseTask(task.id).then(load)} className="text-[11px] text-slate-400">暂停</button> : null}
                  {(task.status === 'queued' || task.status === 'pending') && task.type !== 'download' ? <button type="button" onClick={() => void api.pauseTask(task.id).then(load)} className="text-[11px] text-slate-400">暂停</button> : null}
                </div>
              </li>
            );
          })}
          {pendingLocal.map((item) => {
            const done = item.status === 'success';
            const failed = item.status === 'error' || item.status === 'canceled';
            return (
            <li key={item.id} className="px-4 py-2.5">
              <div className="flex items-center gap-2">
                {item.status === 'uploading' ? <Spinner className="h-4 w-4 text-indigo-500" /> : done ? <CheckIcon className="h-4 w-4 text-emerald-500" /> : <XIcon className="h-4 w-4 text-rose-400" />}
                <div className="min-w-0 flex-1">
                  <div className="flex justify-between gap-2 text-xs"><span className="truncate">{item.name}</span><span className={`text-[11px] ${failed ? 'text-rose-400' : 'text-slate-400'}`}>上传 · {done ? '已完成' : item.status === 'canceled' ? '已取消' : item.status === 'error' ? '失败' : '进行中'}</span></div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-neutral-800"><div className="h-full rounded-full bg-indigo-500" style={{ width: `${Math.round(item.progress * 100)}%` }} /></div>
                  <div className="mt-0.5 flex justify-between text-[10px] text-slate-400"><span>{done ? '已完成' : failed ? item.error ?? '上传失败' : `${formatBytes(item.size * item.progress)} / ${formatBytes(item.size)}${item.speed > 0 && item.progress < 1 ? ` · 剩余 ${formatRemaining((item.size * (1 - item.progress)) / item.speed)}` : ''}`}</span><span>{item.status === 'uploading' ? `${formatBytes(item.speed)}/s` : `${formatBytes(item.size)}`}</span></div>
                </div>
                {item.status === 'uploading' ? <button type="button" onClick={() => cancelUpload(item.id)} className="text-[11px] text-rose-500">取消</button> : null}
              </div>
            </li>
            );
          })}
          {total === 0 ? <li className="px-4 py-5 text-center text-xs text-slate-400">暂无任务</li> : null}
        </ul>
      ) : null}
      {peersTask ? <DownloadPeersDialog taskId={peersTask.id} onClose={() => setPeersTask(null)} /> : null}
    </section>,
    document.body,
  );
}
