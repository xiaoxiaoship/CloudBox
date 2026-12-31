import { useTranslation } from 'react-i18next';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  downloadUrl,
  type FileEntry,
  type PublicSettings,
  type BackgroundTask,
  type HostingSettings,
  api,
  ApiError,
} from '../api/client.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { Breadcrumbs } from './Breadcrumbs.tsx';
import { AiAssistant } from './AiAssistant.tsx';
import { ConfirmDialog, PromptDialog } from './Dialog.tsx';
import { FolderPickerDialog } from './FolderPickerDialog.tsx';
import { FileTable } from './FileTable.tsx';
import { Header } from './Header.tsx';
import {
  AlertIcon,
  ArchiveIcon,
  CopyIcon,
  DownloadIcon,
  MoveIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
  XIcon,
} from './Icons.tsx';
import { isArchiveName, isAudioName, isImageName, isOfficeName, isPdfName, isVideoName } from '../lib/format.ts';
import { PreviewModal } from './PreviewModal.tsx';
import { QuotaBar } from './QuotaBar.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { CompressDialog } from './CompressDialog.tsx';
import { ArchiveBrowser } from './ArchiveBrowser.tsx';
import { ExtractPasswordDialog } from './ExtractPasswordDialog.tsx';
import { TaskQueuePanel } from './TaskQueuePanel.tsx';
import { OfflineDownloadDialog } from './OfflineDownloadDialog.tsx';

type DialogState =
  | { kind: 'folder' }
  | { kind: 'rename'; entry: FileEntry }
  | { kind: 'delete'; entries: FileEntry[] }
  | { kind: 'share'; entry: FileEntry }
  | { kind: 'transfer'; mode: 'copy' | 'move'; entries: FileEntry[] }
  | null;

interface FolderScanTaskResult {
  directory?: boolean;
  clean?: number;
  skipped?: number;
  failed?: number;
  infectedFiles?: string[];
  skippedFiles?: Array<{ filePath: string; reason: string }>;
  failedFiles?: Array<{ filePath: string; error: string }>;
  reason?: string;
}

const PRIMARY_BUTTON =
  'inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50';
const SECONDARY_BUTTON =
  'inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-neutral-900 dark:text-slate-300 dark:hover:bg-neutral-800';
const DANGER_BUTTON =
  'inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-white px-3 py-2 text-sm font-medium text-rose-600 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-rose-900 dark:bg-neutral-900 dark:text-rose-300 dark:hover:bg-rose-950/40';

export function FilesPage() {
  const { t } = useTranslation();
  const user = useAppStore((state) => state.user);
  const usage = useAppStore((state) => state.usage);
  const entries = useAppStore((state) => state.entries);
  const currentPath = useAppStore((state) => state.currentPath);
  const selected = useAppStore((state) => state.selected);
  const listingLoading = useAppStore((state) => state.listingLoading);
  const truncated = useAppStore((state) => state.truncated);
  const error = useAppStore((state) => state.error);

  const navigate = useAppStore((state) => state.navigate);
  const refresh = useAppStore((state) => state.refresh);
  const createFolder = useAppStore((state) => state.createFolder);
  const readOnly = user?.securityMode === true;
  const rename = useAppStore((state) => state.rename);
  const remove = useAppStore((state) => state.remove);
  const playAudio = useAppStore((state) => state.playAudio);
  const uploadFiles = useAppStore((state) => state.uploadFiles);
  const toggleSelected = useAppStore((state) => state.toggleSelected);
  const setSelected = useAppStore((state) => state.setSelected);
  const dismissError = useAppStore((state) => state.dismissError);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [compressEntries, setCompressEntries] = useState<FileEntry[] | null>(null);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [archiveEntry, setArchiveEntry] = useState<FileEntry | null>(null);
  const [extractPasswordEntry, setExtractPasswordEntry] = useState<FileEntry | null>(null);
  const [extractPasswordError, setExtractPasswordError] = useState<string | null>(null);
  const [publicSettings, setPublicSettings] = useState<PublicSettings | null>(null);
  const [busyPaths, setBusyPaths] = useState<Set<string>>(new Set());
  const [actionNotice, setActionNotice] = useState<{
    kind: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);
  const [scanAlert, setScanAlert] = useState<{
    name: string;
    infectedFiles?: string[];
    skipped?: number;
    failed?: number;
  } | null>(null);
  const [hosting, setHosting] = useState<HostingSettings | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<FileEntry[] | null>(null);
  const [searchPending, setSearchPending] = useState(false);

  useEffect(() => {
    let active = true;
    void api
      .publicSettings()
      .then((settings) => {
        if (active) {
          setPublicSettings(settings);
          if (settings.hosting_enabled) {
            void api.hostingSettings().then(setHosting).catch(() => {});
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const permissions = publicSettings?.permissions;
  const allowImagePreview = permissions?.allow_user_preview_image ?? true;
  const allowVideoPreview = permissions?.allow_user_preview_video ?? true;
  const allowPdfPreview = permissions?.allow_user_preview_pdf ?? true;
  const allowOfficePreview = permissions?.allow_user_preview_office ?? true;
  const allowExtract = permissions?.allow_user_extract ?? false;
  const allowScan = Boolean(permissions?.allow_user_scan && publicSettings?.scan_enabled);
  const allowCompress = Boolean(permissions?.allow_user_compress);
  const allowDownload = Boolean(permissions?.allow_user_download);
  const allowArchivePreview = Boolean(permissions?.allow_user_archive_preview);
  const allowDirectShare = Boolean(permissions?.allow_user_direct_share);

  useEffect(() => {
    const query = searchQuery.trim();
    if (query.length < 2) { setSearchResults(null); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      setSearchPending(true);
      void api.searchFiles(query).then((rows) => { if (active) setSearchResults(rows); }).catch(() => { if (active) setSearchResults([]); }).finally(() => { if (active) setSearchPending(false); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [searchQuery]);

  const canPreview = (entry: FileEntry): boolean => {
    if (entry.type !== 'file') return false;
    if (isImageName(entry.name)) return allowImagePreview;
    if (isVideoName(entry.name)) return allowVideoPreview;
    if (isPdfName(entry.name)) return allowPdfPreview;
    if (isOfficeName(entry.name)) return allowOfficePreview;
    if (isAudioName(entry.name)) return true;
    return true;
  };

  const openPreview = (entry: FileEntry): void => {
    if (allowArchivePreview && isArchiveName(entry.name)) { setArchiveEntry(entry); return; }
    if (isAudioName(entry.name)) {
      const queue = entries.filter((item) => item.type === 'file' && isAudioName(item.name));
      playAudio(entry, queue);
      return;
    }
    setPreviewEntry(entry);
  };

  const markBusy = (path: string, busy: boolean): void => {
    setBusyPaths((current) => {
      const next = new Set(current);
      if (busy) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  const syncQueue = (): void => { window.dispatchEvent(new Event('cloudbox:tasks-changed')); };

  const waitForTask = async (taskId: string): Promise<BackgroundTask> => {
    for (let attempt = 0; attempt < 900; attempt += 1) {
      const task = await api.task(taskId);
      if (['completed', 'clean', 'infected', 'skipped', 'failed'].includes(task.status)) {
        return task;
      }
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    throw new Error('任务执行超时，请稍后刷新查看');
  };

  const extractEntry = async (entry: FileEntry, password?: string): Promise<void> => {
    markBusy(entry.path, true);
    setActionNotice({ kind: 'info', text: `正在解压 ${entry.name}…` });
    try {
      const { taskId } = await api.extract(entry.path, currentPath, password);
      setExtractPasswordEntry(null);
      setExtractPasswordError(null);
      syncQueue();
      const task = await waitForTask(taskId);
      if (task.status === 'completed') {
        setActionNotice({ kind: 'success', text: `${entry.name} 已解压` });
        await refresh();
      } else {
        setActionNotice({
          kind: 'error',
          text: task.error ?? '解压失败，请检查压缩包是否损坏',
        });
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'ARCHIVE_PASSWORD_REQUIRED') {
        setExtractPasswordEntry(entry);
        setExtractPasswordError(null);
        setActionNotice(null);
        return;
      }
      if (cause instanceof ApiError && cause.code === 'ARCHIVE_PASSWORD_INVALID') {
        setExtractPasswordEntry(entry);
        setExtractPasswordError('密码不正确，请重新输入');
        setActionNotice(null);
        return;
      }
      setActionNotice({
        kind: 'error',
        text: cause instanceof Error ? cause.message : '解压失败',
      });
    } finally {
      markBusy(entry.path, false);
    }
  };

  const scanEntry = async (entry: FileEntry): Promise<void> => {
    markBusy(entry.path, true);
    setScanAlert(null);
    setActionNotice({ kind: 'info', text: `正在查杀 ${entry.name}…` });
    try {
      const { taskId } = await api.scan(entry.path);
      syncQueue();
      const task = await waitForTask(taskId);
      const result = (task.result !== null && typeof task.result === 'object'
        ? task.result
        : {}) as FolderScanTaskResult;
      const isFolder = result.directory === true;
      if (task.status === 'infected') {
        setScanAlert(isFolder
          ? {
              name: entry.name,
              infectedFiles: Array.isArray(result.infectedFiles) ? result.infectedFiles : [],
              skipped: result.skipped,
              failed: result.failed,
            }
          : { name: entry.name });
        setActionNotice(null);
      } else if (task.status === 'clean') {
        setActionNotice({
          kind: 'success',
          text: isFolder
            ? `${entry.name}：已扫描 ${result.clean ?? 0} 个文件，未发现威胁`
            : `${entry.name} 未发现威胁`,
        });
      } else if (task.status === 'skipped') {
        setActionNotice({
          kind: 'error',
          text: isFolder
            ? `${entry.name}：${result.clean ?? 0} 个文件安全，${result.skipped ?? 0} 个文件因大小上限或扫描器未返回结果而跳过`
            : result.reason === 'LOCAL_SCAN_FILE_TOO_LARGE'
              ? '文件超过本地查杀大小上限，已跳过'
              : '查杀已跳过',
        });
      } else {
        setActionNotice({
          kind: 'error',
          text: task.error ?? (isFolder
            ? `${result.failed ?? 0} 个文件扫描失败`
            : '查杀失败，请检查查杀引擎配置'),
        });
      }
    } catch (cause) {
      setActionNotice({
        kind: 'error',
        text: cause instanceof Error ? cause.message : '查杀失败',
      });
    } finally {
      markBusy(entry.path, false);
    }
  };


  const selectedEntries = useMemo(
    () => entries.filter((entry) => selected.includes(entry.path)),
    [entries, selected],
  );
  const singleSelected = selectedEntries.length === 1 ? selectedEntries[0]! : null;
  const canDownload = singleSelected?.type === 'file';

  const deployFolder = async (entry: FileEntry): Promise<void> => {
    if (entry.type !== 'dir') return;
    try {
      const current = hosting ?? (await api.hostingSettings());
      const result = await api.saveHosting({
        rootPath: entry.path.replace(/^\/+/, ''),
        enabled: true,
        visibility: current.visibility,
      });
      setHosting(result);
      setActionNotice({ kind: 'success', text: `部署成功：${result.url}` });
    } catch (cause) {
      setActionNotice({ kind: 'error', text: cause instanceof Error ? cause.message : '部署失败' });
    }
  };

  const download = (entry: FileEntry): void => {
    const anchor = document.createElement('a');
    anchor.href = downloadUrl(entry.path);
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (!Array.from(event.dataTransfer.types).includes('Files')) return;
    dragDepth.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) void uploadFiles(files);
  };

  const handleFileInput = (files: File[]): void => {
    if (files.length > 0) void uploadFiles(files);
  };

  return (
    <div
      className="user-home-gradient min-h-screen bg-slate-50 dark:bg-neutral-950"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <Header />

      <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-5 sm:px-6 sm:pb-24">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              {t('files.title')}
            </h1>
            <div className="mt-1.5">
              <Breadcrumbs path={currentPath} disabled={listingLoading} onNavigate={(path) => void navigate(path)} />
            </div>
          </div>
          <QuotaBar usage={usage} />
        </div>

        <div className="mb-3 flex items-center justify-start">
          <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder={t('files.searchPlaceholder')} className="w-full max-w-xs rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none dark:border-slate-700 dark:bg-neutral-900" />
          {searchPending ? <span className="ml-2 text-[11px] text-slate-400">搜索中…</span> : null}
        </div>

        {error ? (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{error}</span>
            <button
              type="button"
              onClick={dismissError}
              className="rounded p-0.5 text-rose-400 transition hover:text-rose-600 dark:text-rose-400 dark:hover:text-rose-200"
              aria-label="关闭错误提示"
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
        ) : null}

        {hosting?.enabled && hosting.rootPath === currentPath ? (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-800 dark:border-indigo-900 dark:bg-neutral-800/40 dark:text-indigo-200">
            <span>{t('files.currentHosting', { url: hosting.url })}</span>
            <button type="button" onClick={() => void api.disableHosting().then(setHosting).catch(() => {})} className="rounded-lg border border-indigo-300 px-3 py-1 text-xs hover:bg-indigo-100 dark:border-indigo-800 dark:hover:bg-neutral-900">
              {t('common.cancelDeploy')}
            </button>
          </div>
        ) : null}

        {scanAlert ? (          <div className="mb-4 flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200">
            <AlertIcon className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="flex-1">
              <p className="font-semibold">
                {scanAlert.infectedFiles ? `文件夹 ${scanAlert.name} 发现风险文件` : `发现病毒：${scanAlert.name}`}
              </p>
              {scanAlert.infectedFiles ? (
                <>
                  <p className="mt-0.5 text-xs">
                    已发现 {scanAlert.infectedFiles.length} 个风险文件，下载、分享和解压均会被服务端强制拦截。
                  </p>
                  {scanAlert.infectedFiles.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 text-[11px] text-rose-600 dark:text-rose-200">
                      {scanAlert.infectedFiles.slice(0, 5).map((filePath) => (
                        <li key={filePath} className="break-all">{filePath}</li>
                      ))}
                      {scanAlert.infectedFiles.length > 5 ? <li>…另有 {scanAlert.infectedFiles.length - 5} 个文件</li> : null}
                    </ul>
                  ) : null}
                  {scanAlert.skipped || scanAlert.failed ? (
                    <p className="mt-1 text-[11px]">
                      {scanAlert.skipped ? `${scanAlert.skipped} 个文件被跳过` : ''}
                      {scanAlert.skipped && scanAlert.failed ? '，' : ''}
                      {scanAlert.failed ? `${scanAlert.failed} 个文件扫描失败` : ''}
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="mt-0.5 text-xs">
                  该文件已被标记为 infected，下载、分享和解压均会被服务端强制拦截。
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setScanAlert(null)}
              className="rounded p-0.5 text-rose-400 transition hover:text-rose-600"
              aria-label="关闭病毒警告"
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
        ) : null}

        {actionNotice ? (
          <div
            className={`mb-4 flex items-start gap-2 rounded-xl border px-4 py-2.5 text-sm ${
              actionNotice.kind === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                : actionNotice.kind === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900 dark:bg-neutral-800/40 dark:text-sky-300'
            }`}
          >
            <span className="flex-1">{actionNotice.text}</span>
            <button
                type="button"
                onClick={() => setActionNotice(null)}
                className="rounded p-0.5 opacity-70 transition hover:opacity-100"
                aria-label="关闭操作提示"
              >
                <XIcon className="h-4 w-4" />
              </button>
          </div>
        ) : null}

        {archiveEntry ? <ArchiveBrowser entry={archiveEntry} onClose={() => setArchiveEntry(null)} /> : null}

        <section
          aria-busy={listingLoading}
          className={`${archiveEntry ? 'hidden' : ''} overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-neutral-900`}
        >
          <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              {!readOnly ? (
                <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={PRIMARY_BUTTON}
              >
                <UploadIcon className="h-4 w-4" />
                {t('common.upload')}
              </button>
              {allowDownload ? (
                <button type="button" onClick={() => setOfflineOpen(true)} className={SECONDARY_BUTTON}>
                  <DownloadIcon className="h-4 w-4" />
                  <span className="hidden sm:inline">离线下载</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setDialog({ kind: 'folder' })}
                className={SECONDARY_BUTTON}
              >
                <PlusIcon className="h-4 w-4" />
                <span className="hidden sm:inline">{t('common.newFolder')}</span>
              </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={listingLoading}
                className={SECONDARY_BUTTON}
                title={t('common.refresh')}
              >
                <RefreshIcon className={`h-4 w-4 ${listingLoading ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{t('common.refresh')}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selected.length > 0 ? (
                <span className="mr-1 text-xs text-slate-500 dark:text-slate-400">
                   {t('files.selected', { count: selected.length })}
                </span>
              ) : null}

              <button
                type="button"
                disabled={!canDownload}
                onClick={() => singleSelected && download(singleSelected)}
                className={SECONDARY_BUTTON}
                title={t('files.downloadSelected')}
              >
                <DownloadIcon className="h-4 w-4" />
                <span className="hidden sm:inline">{t('common.download')}</span>
              </button>

              {!readOnly ? (
                <>
              {allowCompress ? (
              <button
                type="button"
                disabled={selected.length === 0}
                onClick={() => setCompressEntries(entries.filter((entry) => selected.includes(entry.path)))}
                className={SECONDARY_BUTTON}
                title={t('files.compress')}
              >
                <ArchiveIcon className="h-4 w-4" />
                <span className="hidden sm:inline">{t('files.compress')}</span>
              </button>
              ) : null}

              <button
                type="button"
                disabled={selectedEntries.length === 0}
                onClick={() => setDialog({ kind: 'transfer', mode: 'copy', entries: selectedEntries })}
                className={SECONDARY_BUTTON}
                title={t('files.copySelected')}
              >
                <CopyIcon className="h-4 w-4" />
                <span className="hidden sm:inline">{t('files.copy')}</span>
              </button>

              <button
                type="button"
                disabled={selectedEntries.length === 0}
                onClick={() => setDialog({ kind: 'transfer', mode: 'move', entries: selectedEntries })}
                className={SECONDARY_BUTTON}
                title={t('files.moveSelected')}
              >
                <MoveIcon className="h-4 w-4" />
                <span className="hidden sm:inline">{t('files.move')}</span>
              </button>

              <button
                type="button"
                disabled={selectedEntries.length === 0}
                onClick={() => setDialog({ kind: 'delete', entries: selectedEntries })}
                className={DANGER_BUTTON}
                title={t('files.deleteSelected')}
              >
                <TrashIcon className="h-4 w-4" />
                <span className="hidden sm:inline">{t('common.delete')}</span>
              </button>
                </>
              ) : null}
            </div>
          </div>

          <FileTable
            entries={searchResults ?? entries}
            loading={listingLoading}
            selected={selected}
            truncated={truncated}
            onNavigate={(path) => void navigate(path)}
            onPreview={openPreview}
            onDownload={download}
            onShare={(entry) => setDialog({ kind: 'share', entry })}
            allowShare={!readOnly && allowDirectShare}
            onExtract={(entry) => void extractEntry(entry)}
            onScan={(entry) => void scanEntry(entry)}
            canPreview={canPreview}
            allowExtract={!readOnly && allowExtract}
            allowScan={!readOnly && allowScan}
            readOnly={readOnly}
            busyPaths={busyPaths}
            onRename={(entry) => setDialog({ kind: 'rename', entry })}
            onDelete={(entry) => setDialog({ kind: 'delete', entries: [entry] })}
            onDeploy={(entry) => void deployFolder(entry)}
            allowDeploy={!readOnly && Boolean(publicSettings?.hosting_enabled)}
            onToggleSelected={toggleSelected}
            onSelectAll={setSelected}
          />
        </section>

        <p className="mt-4 text-center text-[11px] text-slate-400 dark:text-slate-500">
          {t('files.footer', { username: user?.displayName || user?.username })}
        </p>
      </main>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          handleFileInput(files);
        }}
      />

      {dragging ? (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-indigo-600/10 p-6 backdrop-blur-[1px]">
          <div className="rounded-2xl border-2 border-dashed border-indigo-400 bg-white/95 px-8 py-7 text-center shadow-2xl dark:bg-neutral-900/95">
            <UploadIcon className="mx-auto h-9 w-9 text-indigo-500 dark:text-indigo-400" />
            <p className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-100">
              释放鼠标即可上传
            </p>
            <p className="mt-1 max-w-[16rem] truncate text-xs text-slate-500 dark:text-slate-400">
              {t('files.targetDir', { path: currentPath || t('files.root') })}
            </p>
          </div>
        </div>
      ) : null}

      {dialog?.kind === 'folder' ? (
        <PromptDialog
          title={t('common.newFolder')}
          description={t('files.createIn', { path: currentPath || t('files.root') })}
          label={t('files.folderName')}
          placeholder={t('files.folderNamePlaceholder')}
          confirmLabel="创建"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await createFolder(name);
            setDialog(null);
          }}
        />
      ) : null}

      {dialog?.kind === 'rename' ? (
        <PromptDialog
          title="重命名"
          description={dialog.entry.type === 'dir' ? '文件夹重命名后路径会同步变化' : '请输入新的文件名'}
          label="新名称"
          initialValue={dialog.entry.name}
          confirmLabel="保存"
          onClose={() => setDialog(null)}
          onSubmit={async (newName) => {
            await rename(dialog.entry.path, newName);
            setDialog(null);
          }}
        />
      ) : null}

      {dialog?.kind === 'transfer' ? (
        <FolderPickerDialog
          title={dialog.mode === 'copy' ? '复制到' : '移动到'}
          description={
            dialog.mode === 'copy'
              ? `在下方选择目标文件夹，将选中的 ${dialog.entries.length} 个项目复制到当前目录。`
              : `在下方选择目标文件夹，将选中的 ${dialog.entries.length} 个项目移动到当前目录。`
          }
          initialPath={currentPath}
          confirmLabel={dialog.mode === 'copy' ? '开始复制' : '开始移动'}
          excludePaths={dialog.entries.map((entry) => entry.path)}
          onClose={() => setDialog(null)}
          onConfirm={async (destination) => {
            const paths = dialog.entries.map((entry) => entry.path);
            if (dialog.mode === 'copy') await api.copy(paths, destination);
            else await api.move(paths, destination);
            await refresh();
            setSelected([]);
            setActionNotice({
              kind: 'success',
              text: dialog.mode === 'copy' ? '复制完成' : '移动完成',
            });
          }}
        />
      ) : null}

      {dialog?.kind === 'delete' ? (
        <ConfirmDialog
          title="确认删除"
          description={
            <>
              <p>
                即将永久删除
                <span className="font-medium text-slate-800 dark:text-slate-100">
                  {' '}
                  {dialog.entries
                    .slice(0, 3)
                    .map((entry) => entry.name)
                    .join('、')}
                  {dialog.entries.length > 3 ? ` 等 ${dialog.entries.length} 项` : ''}
                </span>
                。
              </p>
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                文件夹会连同其中的所有内容一起删除，且无法恢复。
              </p>
            </>
          }
          confirmLabel="永久删除"
          danger
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await remove(dialog.entries.map((entry) => entry.path));
            setDialog(null);
          }}
        />
      ) : null}

      {offlineOpen ? (
        <OfflineDownloadDialog
          currentPath={currentPath}
          allowBt={Boolean(permissions?.allow_user_bt)}
          onClose={() => setOfflineOpen(false)}
          onStarted={() => { setActionNotice({ kind: 'info', text: '离线下载任务已创建，可在任务中心查看进度' }); syncQueue(); }}
        />
      ) : null}

      {compressEntries ? (
        <CompressDialog entries={compressEntries} currentPath={currentPath} onClose={() => setCompressEntries(null)} onStarted={(taskId) => { setActionNotice({ kind: 'info', text: '压缩任务已创建' }); syncQueue(); void waitForTask(taskId).then(() => refresh()).catch(() => {}); }} />
      ) : null}

      {dialog?.kind === 'share' ? (
        <ShareDialog entry={dialog.entry} onClose={() => setDialog(null)} />
      ) : null}

      {previewEntry ? (
        <PreviewModal entry={previewEntry} onClose={() => setPreviewEntry(null)} />
      ) : null}

      {extractPasswordEntry ? (
        <ExtractPasswordDialog
          name={extractPasswordEntry.name}
          error={extractPasswordError}
          onClose={() => { setExtractPasswordEntry(null); setExtractPasswordError(null); }}
          onSubmit={async (password) => { await extractEntry(extractPasswordEntry, password); }}
        />
      ) : null}

      {!readOnly ? <TaskQueuePanel /> : null}
      {!readOnly ? <AiAssistant enabled={publicSettings?.ai_enabled ?? false} /> : null}
    </div>
  );
}
