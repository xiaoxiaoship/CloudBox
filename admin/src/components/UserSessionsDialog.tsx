import { useCallback, useEffect, useState } from 'react';
import type { UserSessionInfo, UserSummary } from '../../../src/shared/ipcTypes.ts';
import { call, errorMessage } from '../api/ipc.ts';
import { useAdminApi } from '../api/AdminApiContext.tsx';
import { Modal } from './Dialog.tsx';

export function UserSessionsDialog({ user, onClose, onChanged }: {
  user: UserSummary;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const api = useAdminApi();
  const [sessions, setSessions] = useState<UserSessionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const refresh = useCallback(async (showError = false): Promise<void> => {
    try {
      const rows = await call(api.users.onlineSessions({ userId: user.id }));
      setSessions(rows);
      setError(null);
    } catch (cause) {
      if (showError) setError(errorMessage(cause));
    }
  }, [api, user.id]);

  useEffect(() => {
    void refresh(true);
    const timer = window.setInterval(() => { void refresh(); }, 1_500);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const kick = async (sessionId: string): Promise<void> => {
    setPendingId(sessionId);
    setError(null);
    try {
      await call(api.users.revokeSession({ userId: user.id, sessionId }));
      await refresh();
      onChanged?.();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPendingId(null);
    }
  };

  return (
    <Modal
      title={`在线客户端 · ${user.username}`}
      description="当前正在连接的用户 Web 会话，每 1.5 秒自动刷新；可单独踢掉某一次连接。"
      onClose={onClose}
      width="lg"
      footer={<button type="button" onClick={onClose} className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-neutral-800">关闭</button>}
    >
      {sessions === null ? <p className="text-xs text-slate-500">正在读取在线客户端…</p> : sessions.length === 0 ? (
        <p className="text-xs text-slate-500">当前没有在线客户端</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-800">
          <table className="w-full text-left text-xs text-slate-400">
            <thead>
              <tr className="border-b border-slate-800 text-slate-500">
                <th className="px-3 py-2">IP</th>
                <th className="px-3 py-2">设备</th>
                <th className="px-3 py-2">最近活动</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.sessionId} className="border-b border-slate-900/60 last:border-b-0">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px]">{session.ip ?? '-'}</td>
                  <td className="max-w-64 truncate px-3 py-2" title={session.userAgent ?? ''}>{session.userAgent ?? '-'}</td>
                  <td className="whitespace-nowrap px-3 py-2">{new Date(session.lastSeenAt).toLocaleString('zh-CN')}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button type="button" disabled={pendingId === session.sessionId} onClick={() => void kick(session.sessionId)} className="rounded-lg border border-rose-800/60 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-950/30 disabled:opacity-50">
                      {pendingId === session.sessionId ? '处理中…' : '踢下线'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error ? <p className="mt-3 text-xs text-rose-400">{error}</p> : null}
    </Modal>
  );
}
