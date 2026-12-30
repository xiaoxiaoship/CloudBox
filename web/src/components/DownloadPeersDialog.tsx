import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.ts';
import { DialogShell } from './Dialog.tsx';
import { formatBytes } from '../lib/format.ts';

interface Peer {
  ip: string;
  port: number;
  downloadSpeed: number;
  uploadSpeed: number;
  client: string;
  seeder: boolean;
  progress?: number;
  peerId?: string;
  country?: string;
  countryCode?: string;
  blocked?: boolean;
  blockReason?: string | null;
}

export function DownloadPeersDialog({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const [peers, setPeers] = useState<Peer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    const load = async (): Promise<void> => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const result = await api.taskPeers(taskId, controller.signal);
        if (!active) return;
        setPeers(result.peers);
        setUpdatedAt(result.updatedAt);
        setError(null);
      } catch (cause) {
        if (active && !controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : '节点信息加载失败');
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        inFlightRef.current = false;
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [taskId]);

  return (
    <DialogShell
      title="BT 节点"
      description="每 2 秒自动刷新。客户端名称和归属地由 CloudBox 解析；命中防吸血规则的节点会标记为已阻断。"
      onClose={onClose}
      width="lg"
      footer={<button type="button" onClick={onClose} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white">关闭</button>}
    >
      {error ? <p className="mb-2 text-xs text-rose-500">{error}</p> : null}
      {peers.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">正在寻找节点...</p>
      ) : (
        <div className="max-h-80 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full table-fixed text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 text-slate-500 dark:bg-neutral-900 dark:text-slate-400">
              <tr>
                <th className="w-[30%] px-3 py-2 font-medium">IP</th>
                <th className="w-[8%] whitespace-nowrap px-3 py-2 font-medium">进度</th>
                <th className="w-[11%] whitespace-nowrap px-3 py-2 font-medium">下载</th>
                <th className="w-[11%] whitespace-nowrap px-3 py-2 font-medium">上传</th>
                <th className="w-[22%] px-3 py-2 font-medium">客户端</th>
                <th className="w-[9%] px-3 py-2 font-medium">归属地</th>
                <th className="w-[9%] px-3 py-2 font-medium">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {peers.map((peer) => (
                <tr key={`${peer.ip}:${peer.port}`}>
                  <td className="truncate px-3 py-2 font-mono text-[11px]" title={`${peer.ip}:${peer.port}`}>{peer.ip}:{peer.port}</td>
                  <td className="whitespace-nowrap px-3 py-2">{peer.progress === undefined ? '—' : `${Math.round(peer.progress * 100)}%`}</td>
                  <td className="whitespace-nowrap px-3 py-2">{formatBytes(peer.downloadSpeed)}/s</td>
                  <td className="whitespace-nowrap px-3 py-2">{formatBytes(peer.uploadSpeed)}/s</td>
                  <td className="truncate px-3 py-2 font-mono text-[10px] text-slate-500" title={peer.client}>{peer.client || '—'}</td>
                  <td className="truncate px-3 py-2 text-[10px] text-slate-500" title={peer.country || '未知'}>{peer.country || '未知'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-[10px]">{peer.blocked ? <span className="text-rose-500" title={peer.blockReason ?? ''}>已阻断</span> : <span className="text-slate-500">正常</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-right text-[10px] text-slate-400">
        {updatedAt ? `更新于 ${new Date(updatedAt).toLocaleTimeString()}` : ''} · {peers.length} 个节点
      </p>
    </DialogShell>
  );
}
