import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { DailyTraffic, ResourceUsagePoint, ServerStatus, TrafficRatePoint, UserSummary } from '../../../src/shared/ipcTypes.ts';
import { call, errorMessage, isWebAdmin } from '../api/ipc.ts';
import { useAdminApi } from '../api/AdminApiContext.tsx';
import type { ToastState } from './Dialog.tsx';
import {
  AlertIcon,
  HardDriveIcon,
  PowerIcon,
  RefreshIcon,
  ServerIcon,
  Spinner,
  UsersIcon,
} from './Icons.tsx';
import { formatBytes, formatDate } from '../lib/format.ts';
import { formatCpuFrequency } from '../lib/cpuFrequency.ts';

const TRAFFIC_CHART_WIDTH = 760;
const TRAFFIC_CHART_HEIGHT = 160;
const TRAFFIC_PLOT_LEFT = 64;
const TRAFFIC_PLOT_RIGHT = TRAFFIC_CHART_WIDTH - 4;
const TRAFFIC_PLOT_TOP = 12;
const TRAFFIC_PLOT_BOTTOM = TRAFFIC_CHART_HEIGHT - 20;
const TRAFFIC_WINDOW_MS = 120_000;
const RESOURCE_WINDOW_MS = 30_000;

interface DashboardPageProps {
  server: ServerStatus | null;
  dataDir: string;
  refreshServer: () => Promise<void>;
  notify: (kind: ToastState['kind'], message: string) => void;
}

export function DashboardPage({ server, dataDir, refreshServer, notify }: DashboardPageProps) {
  const api = useAdminApi();
  const { t } = useTranslation();
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [portInput, setPortInput] = useState('');
  const [togglePending, setTogglePending] = useState(false);
  const [portPending, setPortPending] = useState(false);
  const [portError, setPortError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        setUsers(await call(api.users.list()));
      } catch {
        // 概览统计失败不影响主功能
      }
    })();
  }, []);

  useEffect(() => {
    if (server) setPortInput(String(server.port));
  }, [server?.port]);

  const traffic = server?.trafficHistory ?? [];
  const toggleOnline = async (): Promise<void> => {
    if (!server) return;
    setTogglePending(true);
    setPortError(null);
    try {
      const updated = await call(api.server.setOnline({ enabled: !server.running }));
      notify(
        'success',
        updated.running
          ? t('admin.dashboard.onlineOn', { port: updated.port })
          : t('admin.dashboard.onlineOff'),
      );
      await refreshServer();
    } catch (error) {
      notify('error', errorMessage(error));
      await refreshServer();
    } finally {
      setTogglePending(false);
    }
  };

  const savePort = async (): Promise<void> => {
    const port = Number(portInput);
    if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
      setPortError(t('admin.dashboard.portInvalid'));
      return;
    }

    setPortPending(true);
    setPortError(null);
    try {
      const wasRunning = server?.running ?? false;
      const updated = await call(api.server.setPort({ port }));
      notify(
        'success',
        wasRunning
          ? t('admin.dashboard.portUpdated', { port: updated.port })
          : t('admin.dashboard.portSaved', { port: updated.port }),
      );
      await refreshServer();
    } catch (error) {
      setPortError(errorMessage(error));
      await refreshServer();
    } finally {
      setPortPending(false);
    }
  };

  const regularUsers = users.filter((user) => user.role === 'user');
  const onlineClients = users.reduce((sum, user) => sum + (user.activeSessions ?? 0), 0);
  const usedBytes = users.reduce((sum, user) => sum + user.usedBytes, 0);
  const quotaBytes = users.reduce(
    (sum, user) => (user.quotaBytes === null ? sum : sum + user.quotaBytes),
    0,
  );

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <TrafficPanel traffic={traffic} server={server} />
      <DailyTrafficPanel />
      <ResourceUsagePanel server={server} />
      <div className="grid gap-5 lg:grid-cols-3">
        <section className="rounded-2xl border border-slate-800 bg-neutral-900/60 p-5 lg:col-span-2">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div
                className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                  server?.running
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-neutral-800 text-slate-400'
                }`}
              >
                <ServerIcon className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-slate-100">{t('admin.dashboard.localWebService')}</h2>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      server?.running
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-neutral-800 text-slate-400'
                    }`}
                  >
                    {server?.running ? t('admin.dashboard.running') : t('admin.dashboard.stopped')}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {server?.running
                    ? t('admin.dashboard.listening', { bind: server.bind, port: server.port })
                    : t('admin.dashboard.offlineHint')}
                </p>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={server?.running ?? false}
              aria-label={t('admin.dashboard.onlineMode')}
              disabled={togglePending || server === null}
              onClick={() => void toggleOnline()}
              className={`relative mt-1 h-7 w-12 shrink-0 rounded-full transition ${
                server?.running ? 'bg-indigo-500' : 'bg-neutral-700'
              } disabled:opacity-50`}
            >
              <span
                className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
                  server?.running ? 'left-6' : 'left-1'
                }`}
              />
            </button>
          </div>

          {togglePending ? (
            <div className="mt-4 flex items-center gap-2 rounded-lg bg-neutral-950/60 px-3 py-2 text-xs text-slate-400">
              <Spinner className="h-3.5 w-3.5" />
              {t('admin.dashboard.toggling')}
            </div>
          ) : null}

          {server?.error ? (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
              {server.error}
            </div>
          ) : null}

          <div className="mt-5 rounded-xl border border-slate-800 bg-neutral-950/50 p-4">
            <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
              {t('admin.dashboard.accessUrls')}
            </p>
            {server?.running ? (
              <div className="mt-2 space-y-1.5">
                <code className="block select-all rounded-md bg-neutral-900 px-2 py-1.5 text-xs text-indigo-300">
                  {server.protocol}://localhost:{server.port}
                </code>
                {server.urls.map((url) => (
                  <code
                    key={url}
                    className="block select-all rounded-md bg-neutral-900 px-2 py-1.5 text-xs text-sky-300"
                  >
                    {url}
                  </code>
                ))}
                {server.urls.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    {t('admin.dashboard.noLanIpv4')}
                  </p>
                ) : (
                  <p className="pt-1 text-[11px] text-slate-500">
                    {t('admin.dashboard.lanHint')}
                  </p>
                )}
              </div>
            ) : (
              <p className="mt-2 text-xs text-slate-500">
                {t('admin.dashboard.onlineHint')}
              </p>
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-neutral-900/60 p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <PowerIcon className="h-4 w-4 text-indigo-400" />
            {t('admin.dashboard.portSettings')}
          </div>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            {t('admin.dashboard.portHint')}
          </p>

          <label htmlFor="server-port" className="mt-4 block text-xs text-slate-400">
            {t('admin.dashboard.listenPort')}
          </label>
          <input
            id="server-port"
            type="number"
            min={1024}
            max={65535}
            value={portInput}
            onChange={(event) => setPortInput(event.target.value)}
            className="mt-1.5 w-full rounded-xl border border-slate-700 bg-neutral-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-950"
          />

          {portError ? <p className="mt-2 text-xs text-rose-400">{portError}</p> : null}

          <button
            type="button"
            onClick={() => void savePort()}
            disabled={portPending || !portInput}
            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-3 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {portPending ? <Spinner className="h-4 w-4" /> : null}
            {server?.running ? t('admin.dashboard.applyRestart') : t('admin.dashboard.savePort')}
          </button>
        </section>
      </div>

      <div className="grid gap-5 sm:grid-cols-4">
        <StatCard
          icon={<UsersIcon className="h-5 w-5" />}
          label={t('admin.dashboard.connectedClients')}
          value={`${onlineClients}`}
          hint={t('admin.dashboard.onlineHint')}
        />
        <StatCard
          icon={<UsersIcon className="h-5 w-5" />}
          label={t('admin.dashboard.regularUsers')}
          value={t('admin.dashboard.usersCount', { count: regularUsers.length })}
          hint={
            regularUsers.length > 0
              ? t('admin.dashboard.lastLogin', {
                  time: formatDate(
                    regularUsers
                      .filter((user) => user.lastLoginAt !== null)
                      .sort((a, b) => (b.lastLoginAt ?? 0) - (a.lastLoginAt ?? 0))[0]?.lastLoginAt ??
                      null,
                  ),
                })
              : t('admin.dashboard.noUsers')
          }
        />
        <StatCard
          icon={<HardDriveIcon className="h-5 w-5" />}
          label={t('admin.dashboard.usedSpace')}
          value={formatBytes(usedBytes)}
          hint={t('admin.dashboard.quotaTotal', { size: formatBytes(quotaBytes) })}
        />
        <StatCard
          icon={<ServerIcon className="h-5 w-5" />}
          label={t('admin.dashboard.dataDirectory')}
          value={t('admin.dashboard.localStorage')}
          hint={t('admin.dashboard.sqliteFiles')}
        />
      </div>

      <section className="flex items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-neutral-900/60 px-5 py-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-200">{t('admin.dashboard.dataDirectory')}</p>
          <p className="mt-1 select-all truncate text-xs text-slate-500">{dataDir}</p>
        </div>
        {!isWebAdmin ? (
          <button
            type="button"
            onClick={() =>
              void call(api.app.openDataDir()).catch((error: unknown) =>
                notify('error', errorMessage(error)),
              )
            }
            className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 transition hover:bg-neutral-800"
          >
            <RefreshIcon className="h-3.5 w-3.5" />
            {t('admin.dashboard.openInExplorer')}
          </button>
        ) : null}
      </section>
    </div>
  );
}

function formatRate(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB/s`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bytes)} B/s`;
}

function TrafficPanel({ traffic, server }: { traffic: TrafficRatePoint[]; server: ServerStatus | null }) {
  const { t } = useTranslation();
  const width = TRAFFIC_CHART_WIDTH;
  const height = TRAFFIC_CHART_HEIGHT;
  const plotLeft = TRAFFIC_PLOT_LEFT;
  const plotRight = TRAFFIC_PLOT_RIGHT;
  const plotTop = TRAFFIC_PLOT_TOP;
  const plotBottom = TRAFFIC_PLOT_BOTTOM;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;
  const latestAt = traffic.at(-1)?.at ?? 0;
  const windowStart = latestAt - TRAFFIC_WINDOW_MS;
  const samples = traffic.filter((point) => point.at >= windowStart && point.at <= latestAt);
  const max = Math.max(1024, ...samples.flatMap((point) => [point.uploadedBytesPerSecond, point.downloadedBytesPerSecond]));
  const xFor = (at: number): number => plotLeft + ((at - windowStart) / TRAFFIC_WINDOW_MS) * plotWidth;
  const points = (key: 'uploadedBytesPerSecond' | 'downloadedBytesPerSecond'): string => samples.map((point) => {
    const x = xFor(point.at);
    const y = plotBottom - (point[key] / max) * plotHeight;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const area = (key: 'uploadedBytesPerSecond' | 'downloadedBytesPerSecond'): string => {
    if (samples.length === 0) return '';
    const first = samples[0]!;
    const last = samples.at(-1)!;
    return `${xFor(first.at)},${plotBottom} ${points(key)} ${xFor(last.at)},${plotBottom}`;
  };
  const current = samples.at(-1);
  return (
    <section className="rounded-2xl border border-slate-800 bg-neutral-900/60 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">{t('admin.dashboard.realtimeTraffic')}</h2>
          <p className="mt-1 text-xs text-slate-500">{t('admin.dashboard.trafficHint')}</p>
        </div>
        <div className="flex gap-4 text-xs">
          <span className="text-sky-300">{t('admin.dashboard.uploadRate', { rate: formatRate(current?.uploadedBytesPerSecond ?? 0) })}</span>
          <span className="text-emerald-300">{t('admin.dashboard.downloadRate', { rate: formatRate(current?.downloadedBytesPerSecond ?? 0) })}</span>
        </div>
      </div>
      <div className="mt-3 overflow-hidden rounded-xl bg-neutral-950/70 p-2">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label={t('admin.dashboard.trafficChart')}>
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = plotBottom - plotHeight * ratio;
            return (
              <g key={ratio}>
                <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke="currentColor" className="text-slate-800/70" />
                <text x={plotLeft - 6} y={y + 3} textAnchor="end" className="fill-slate-500 text-[9px]">{formatRate(max * ratio)}</text>
              </g>
            );
          })}
          <polygon points={area('downloadedBytesPerSecond')} fill="currentColor" className="text-emerald-500/10" />
          <polygon points={area('uploadedBytesPerSecond')} fill="currentColor" className="text-sky-500/10" />
          <polyline points={points('uploadedBytesPerSecond')} fill="none" stroke="currentColor" strokeWidth="2" className="text-sky-400" />
          <polyline points={points('downloadedBytesPerSecond')} fill="none" stroke="currentColor" strokeWidth="2" className="text-emerald-400" />
          <line x1={plotLeft} y1={plotBottom} x2={plotRight} y2={plotBottom} stroke="currentColor" className="text-slate-800" />
        </svg>
      </div>
      <p className="mt-2 text-[11px] text-slate-500">{t('admin.dashboard.totalTraffic', {
          up: server ? formatBytes(server.uploadedBytes) : '-',
          down: server ? formatBytes(server.downloadedBytes) : '-',
        })}</p>
    </section>
  );
}

function localDateValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shiftDateValue(value: string, offset: number): string {
  const [year, month, day] = value.split('-').map(Number);
  return localDateValue(new Date(year!, month! - 1, day! + offset));
}

function DailyTrafficPanel() {
  const api = useAdminApi();
  const { t } = useTranslation();
  const today = localDateValue(new Date());
  const [date, setDate] = useState(today);
  const [data, setData] = useState<DailyTraffic | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    const load = async (initial: boolean): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      if (initial) {
        setLoading(true);
        setError(null);
      }
      try {
        const next = await call(api.system.dailyTraffic({ date }));
        if (!cancelled) {
          setData(next);
          setError(null);
        }
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      } finally {
        inFlight = false;
        if (!cancelled && initial) setLoading(false);
      }
    };
    void load(true);
    const timer = date === today ? window.setInterval(() => void load(false), 5_000) : null;
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [api, date, today]);

  const width = TRAFFIC_CHART_WIDTH;
  const height = TRAFFIC_CHART_HEIGHT;
  const plotTop = TRAFFIC_PLOT_TOP;
  const plotBottom = TRAFFIC_PLOT_BOTTOM;
  const plotHeight = plotBottom - plotTop;
  const hours = data?.hours ?? Array.from({ length: 24 }, (_, hour) => ({ hour, uploadedBytes: 0, downloadedBytes: 0, totalBytes: 0 }));
  const max = Math.max(1, ...hours.map((hour) => hour.totalBytes));
  const barWidth = 18;
  const plotLeft = TRAFFIC_PLOT_LEFT;
  const plotRight = TRAFFIC_PLOT_RIGHT;
  const step = (plotRight - plotLeft) / 24;
  const xFor = (hour: number): number => plotLeft + hour * step + (step - barWidth) / 2;
  const splitTraffic = (mainBytes: number, pluginBytes: number): ReactNode => (
    <span className="tabular-nums">
      <span>{formatBytes(mainBytes)}</span>
      <span className="text-slate-500"> + {formatBytes(pluginBytes)}</span>
    </span>
  );
  return (
    <>
    <section className="rounded-2xl border border-slate-800 bg-neutral-900/60 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">{t('admin.dashboard.dailyTraffic')}</h2>
          <p className="mt-1 text-xs text-slate-500">{t('admin.dashboard.dailyTrafficHint')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button type="button" onClick={() => setDate(shiftDateValue(date, -1))} className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-slate-300 hover:bg-neutral-800" aria-label={t('admin.dashboard.previousDay')}>‹</button>
          <input type="date" value={date} max={today} onChange={(event) => setDate(event.target.value || today)} className="rounded-lg border border-slate-700 bg-neutral-950 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500" aria-label={t('admin.dashboard.selectDate')} />
          <button type="button" disabled={date >= today} onClick={() => setDate(shiftDateValue(date, 1))} className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-slate-300 hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40" aria-label={t('admin.dashboard.nextDay')}>›</button>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="text-2xl font-semibold tracking-tight text-slate-100">{formatBytes(data?.totalBytes ?? 0)}</span>
        <span className="text-xs text-slate-500">{t('admin.dashboard.selectedDayTotal')}</span>
        <span className="text-xs text-sky-300">{t('admin.dashboard.uploadRate', { rate: formatBytes(data?.uploadedBytes ?? 0) })}</span>
        <span className="text-xs text-emerald-300">{t('admin.dashboard.downloadRate', { rate: formatBytes(data?.downloadedBytes ?? 0) })}</span>
      </div>
      {error ? <p className="mt-3 rounded-lg bg-rose-950/30 px-3 py-2 text-xs text-rose-300">{error}</p> : null}
      <div className="mt-3 overflow-hidden rounded-xl bg-neutral-950/70 p-2">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label={t('admin.dashboard.dailyTrafficChart')}>
          {[0, 0.5, 1].map((ratio) => {
            const y = plotBottom - plotHeight * ratio;
            return (
              <g key={ratio}>
                <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke="currentColor" className="text-slate-800/70" />
                <text x={plotLeft - 6} y={y + 3} textAnchor="end" className="fill-slate-500 text-[9px]">{ratio === 0 ? '0' : formatBytes(max * ratio)}</text>
              </g>
            );
          })}
          {hours.map((item) => {
            const uploadedHeight = (item.uploadedBytes / max) * plotHeight;
            const downloadedHeight = (item.downloadedBytes / max) * plotHeight;
            const x = xFor(item.hour);
            return (
              <g key={item.hour}>
                {downloadedHeight > 0 ? <rect x={x} y={plotBottom - uploadedHeight - downloadedHeight} width={barWidth} height={downloadedHeight} rx="2" fill="#34d399" opacity="0.8"><title>{`${String(item.hour).padStart(2, '0')}:00 · ↑ ${formatBytes(item.uploadedBytes)} · ↓ ${formatBytes(item.downloadedBytes)} · ${formatBytes(item.totalBytes)}`}</title></rect> : null}
                {uploadedHeight > 0 ? <rect x={x} y={plotBottom - uploadedHeight} width={barWidth} height={uploadedHeight} rx="2" fill="#38bdf8" opacity="0.9"><title>{`${String(item.hour).padStart(2, '0')}:00 · ↑ ${formatBytes(item.uploadedBytes)} · ↓ ${formatBytes(item.downloadedBytes)} · ${formatBytes(item.totalBytes)}`}</title></rect> : null}
                {item.hour % 6 === 0 || item.hour === 23 ? <text x={x + barWidth / 2} y={height - 6} textAnchor="middle" className="fill-slate-500 text-[9px]">{String(item.hour).padStart(2, '0')}:00</text> : null}
              </g>
            );
          })}
          <line x1={plotLeft} y1={plotBottom} x2={plotRight} y2={plotBottom} stroke="currentColor" className="text-slate-700" />
          {loading ? <text x={width / 2} y={height / 2} textAnchor="middle" className="fill-slate-500 text-[11px]">{t('admin.dashboard.loading')}</text> : null}
        </svg>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
        <span>{t('admin.dashboard.cumulativeTrafficFooter', {
          up: formatBytes(data?.cumulative.uploadedBytes ?? 0),
          down: formatBytes(data?.cumulative.downloadedBytes ?? 0),
        })}</span>
        <button type="button" onClick={() => setDetailOpen(true)} className="text-slate-500 underline-offset-2 hover:text-slate-300 hover:underline">
          {t('admin.dashboard.trafficDetails')}
        </button>
      </div>
    </section>
    {detailOpen ? createPortal(
      <div className="admin-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-neutral-950/70 p-4" onClick={() => setDetailOpen(false)}>
        <div role="dialog" aria-modal="true" aria-label={t('admin.dashboard.trafficDetailTitle')} className="admin-secondary-surface w-[min(94vw,560px)] rounded-2xl border border-slate-700 bg-neutral-900 p-5 text-slate-200 shadow-2xl" onClick={(event) => event.stopPropagation()}>
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-slate-100">{t('admin.dashboard.trafficDetailTitle')}</h3>
            <button type="button" onClick={() => setDetailOpen(false)} className="rounded-lg border border-slate-600 px-2.5 py-1 text-xs text-slate-300 hover:bg-neutral-800" aria-label={t('admin.dashboard.closeDetails')}>{t('admin.dashboard.closeDetails')}</button>
          </div>
          <div className="mt-4 space-y-4 text-xs">
            <div>
              <p className="mb-2 font-medium text-slate-300">{t('admin.dashboard.todayTraffic')} · {date}</p>
              <div className="space-y-1 rounded-lg bg-neutral-950/60 p-3">
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficInternal')}</span>{splitTraffic(data?.mainInternalBytes ?? 0, data?.pluginInternalBytes ?? 0)}</div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficPublic')}</span>{splitTraffic(data?.mainPublicBytes ?? 0, data?.pluginPublicBytes ?? 0)}</div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficFromPlugins')}</span><span className="tabular-nums">{formatBytes(data?.pluginBytes ?? 0)}</span></div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficShare')}</span><span>{formatBytes(data?.shareBytes ?? 0)}</span></div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficFrp')}</span><span>{formatBytes(data?.frpBytes ?? 0)}</span></div>
              </div>
            </div>
            <div>
              <p className="mb-2 font-medium text-slate-300">{t('admin.dashboard.cumulativeTraffic')}</p>
              <div className="space-y-1 rounded-lg bg-neutral-950/60 p-3">
                <div className="mb-2 flex justify-between border-b border-slate-800 pb-2"><span>{t('admin.dashboard.cumulativeTrafficUploads')}</span><span>{formatBytes(data?.cumulative.uploadedBytes ?? 0)}</span></div>
                <div className="mb-2 flex justify-between border-b border-slate-800 pb-2"><span>{t('admin.dashboard.cumulativeTrafficDownloads')}</span><span>{formatBytes(data?.cumulative.downloadedBytes ?? 0)}</span></div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficInternal')}</span>{splitTraffic(data?.cumulative.mainInternalBytes ?? 0, data?.cumulative.pluginInternalBytes ?? 0)}</div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficPublic')}</span>{splitTraffic(data?.cumulative.mainPublicBytes ?? 0, data?.cumulative.pluginPublicBytes ?? 0)}</div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficFromPlugins')}</span><span className="tabular-nums">{formatBytes(data?.cumulative.pluginBytes ?? 0)}</span></div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficShare')}</span><span>{formatBytes(data?.cumulative.shareBytes ?? 0)}</span></div>
                <div className="flex justify-between"><span>{t('admin.dashboard.trafficFrp')}</span><span>{formatBytes(data?.cumulative.frpBytes ?? 0)}</span></div>
              </div>
            </div>
            <p className="text-[11px] leading-5 text-slate-500">{t('admin.dashboard.trafficDetailNote')}</p>
          </div>
        </div>
      </div>, document.getElementById('root') ?? document.body) : null}
    </>
  );
}

function ResourceUsagePanel({ server }: { server: ServerStatus | null }) {
  const { t } = useTranslation();
  const allHistory = server?.resourceHistory ?? [];
  const latestAt = allHistory.at(-1)?.at ?? 0;
  const windowStart = latestAt - RESOURCE_WINDOW_MS;
  const history = allHistory.filter((point) => point.at >= windowStart && point.at <= latestAt);
  const current = history.at(-1);
  const width = TRAFFIC_CHART_WIDTH;
  const height = TRAFFIC_CHART_HEIGHT;
  const plotLeft = TRAFFIC_PLOT_LEFT;
  const plotRight = TRAFFIC_PLOT_RIGHT;
  const plotTop = TRAFFIC_PLOT_TOP;
  const plotBottom = TRAFFIC_PLOT_BOTTOM;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const xFor = (at: number): number => plotLeft + ((at - windowStart) / RESOURCE_WINDOW_MS) * plotWidth;

  const chart = (label: string, accessor: (point: ResourceUsagePoint) => number, color: string, currentText: ReactNode): ReactNode => {
    const points = history.map((point) => {
      const x = xFor(point.at);
      const y = plotBottom - (Math.max(0, Math.min(100, accessor(point))) / 100) * plotHeight;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const first = history[0];
    const last = history.at(-1);
    const area = first !== undefined && last !== undefined
      ? `${xFor(first.at)},${plotBottom} ${points} ${xFor(last.at)},${plotBottom}`
      : '';
    return (
      <div className="rounded-xl bg-neutral-950/70 p-3">
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="font-medium text-slate-200">{label}</span>
          <span style={{ color }}>{currentText}</span>
        </div>
        <svg viewBox={`0 0 ${width} ${height}`} className="mt-1 h-auto w-full" role="img" aria-label={`${label} ${t('admin.dashboard.resourceChart')}`}>
          {[0, 0.5, 1].map((ratio) => {
            const y = plotBottom - plotHeight * ratio;
            return (
              <g key={ratio}>
                <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke="currentColor" className="text-slate-800/70" />
                <text x={plotLeft - 6} y={y + 3} textAnchor="end" className="fill-slate-500 text-[9px]">{Math.round(ratio * 100)}%</text>
              </g>
            );
          })}
          <polygon points={area} fill={color} opacity="0.12" />
          <polyline points={points} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {last !== undefined ? <circle cx={xFor(last.at)} cy={plotBottom - (Math.max(0, Math.min(100, accessor(last))) / 100) * plotHeight} r="2.5" fill={color} /> : null}
        </svg>
      </div>
    );
  };

  const rateChart = (label: string): ReactNode => {
    const max = Math.max(1024, ...history.flatMap((point) => [
      point.diskReadBytesPerSecond,
      point.diskWriteBytesPerSecond,
    ]));
    const series = (key: 'diskReadBytesPerSecond' | 'diskWriteBytesPerSecond'): string => history.map((point) => {
      const x = xFor(point.at);
      const y = plotBottom - (Math.max(0, point[key]) / max) * plotHeight;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const area = (key: 'diskReadBytesPerSecond' | 'diskWriteBytesPerSecond'): string => {
      const first = history[0];
      const last = history.at(-1);
      if (first === undefined || last === undefined) return '';
      return `${xFor(first.at)},${plotBottom} ${series(key)} ${xFor(last.at)},${plotBottom}`;
    };
    return (
      <div className="rounded-xl bg-neutral-950/70 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
          <span className="font-medium text-slate-200">{label}</span>
          <span className="flex gap-2">
            <span className="text-emerald-300">{t('admin.dashboard.diskRead', { rate: formatRate(current?.diskReadBytesPerSecond ?? 0) })}</span>
            <span className="text-amber-300">{t('admin.dashboard.diskWrite', { rate: formatRate(current?.diskWriteBytesPerSecond ?? 0) })}</span>
          </span>
        </div>
        <svg viewBox={`0 0 ${width} ${height}`} className="mt-1 h-auto w-full" role="img" aria-label={`${label} ${t('admin.dashboard.resourceChart')}`}>
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = plotBottom - plotHeight * ratio;
            return (
              <g key={ratio}>
                <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke="currentColor" className="text-slate-800/70" />
                <text x={plotLeft - 6} y={y + 3} textAnchor="end" className="fill-slate-500 text-[9px]">{formatRate(max * ratio)}</text>
              </g>
            );
          })}
          <polygon points={area('diskReadBytesPerSecond')} fill="#34d399" opacity="0.1" />
          <polygon points={area('diskWriteBytesPerSecond')} fill="#fbbf24" opacity="0.1" />
          <polyline points={series('diskReadBytesPerSecond')} fill="none" stroke="#34d399" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          <polyline points={series('diskWriteBytesPerSecond')} fill="none" stroke="#fbbf24" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      </div>
    );
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-neutral-900/60 p-5">
      <div>
        <h2 className="text-sm font-semibold text-slate-100">{t('admin.dashboard.resourceUsage')}</h2>
        <p className="mt-1 text-xs text-slate-500">{t('admin.dashboard.resourceHint')}</p>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {chart('CPU', (point) => point.cpuPercent, '#38bdf8', current ? (
          <span className="inline-flex items-baseline gap-2">
            <span className="text-[11px] font-medium text-slate-400">{formatCpuFrequency(current.cpuFrequencyMHz)}</span>
            <span>{`${current.cpuPercent.toFixed(1)}%`}</span>
          </span>
        ) : '-')}
        {chart('RAM', (point) => point.memoryPercent, '#a78bfa', current ? `${current.memoryPercent.toFixed(1)}% (${formatBytes(current.memoryUsedBytes)} / ${formatBytes(current.memoryTotalBytes)})` : '-')}
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {rateChart(t('admin.dashboard.diskReadWrite'))}
        {chart(t('admin.dashboard.diskActivity'), (point) => point.diskActivityPercent, '#f59e0b', current ? `${current.diskActivityPercent.toFixed(1)}%` : '-')}
      </div>
    </section>
  );
}

function StatCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-neutral-900/60 p-4">
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <span className="text-slate-400">{icon}</span>
        {label}
      </div>
      <p className="mt-2 text-xl font-semibold tracking-tight text-slate-100">{value}</p>
      <p className="mt-1 truncate text-[11px] text-slate-500">{hint}</p>
    </div>
  );
}
