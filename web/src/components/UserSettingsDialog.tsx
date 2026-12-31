import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { DialogShell } from './Dialog.tsx';
import { LanguageSwitcher } from './LanguageSwitcher.tsx';
import { PencilIcon } from './Icons.tsx';
import { AiSettingsDialog } from './AiAssistant.tsx';
import { HostingDialog } from './HostingDialog.tsx';
import { GuestSettingsDialog } from './GuestSettingsDialog.tsx';
import { WebdavSettingsDialog } from './WebdavSettingsSection.tsx';
import { ShareManagementDialog } from './ShareManagementDialog.tsx';

function SettingsFeatureCard({ title, description, button, icon, onOpen, ariaLabel, disabled = false }: {
  title: string;
  description: ReactNode;
  button: string;
  icon?: ReactNode;
  onOpen: () => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <section className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700" aria-label={ariaLabel}>
      <div className="flex items-center gap-2">
        {icon ? <span className="text-indigo-500 dark:text-indigo-400">{icon}</span> : null}
        <h3 className="text-sm font-medium text-slate-800 dark:text-slate-100">{title}</h3>
      </div>
      <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">{description}</p>
      <button type="button" onClick={onOpen} disabled={disabled} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-neutral-800">{button}</button>
    </section>
  );
}

export function UserSettingsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const user = useAppStore((state) => state.user);
  const renameAccount = useAppStore((state) => state.renameAccount);
  const uploadAvatar = useAppStore((state) => state.uploadAvatar);
  const securityMode = user?.securityMode === true;
  const [username, setUsername] = useState(user?.username ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const [guestEnabled, setGuestEnabled] = useState(false);
  const [guestAddressMode, setGuestAddressMode] = useState<'auto' | 'public'>('auto');
  const [webdavEnabled, setWebdavEnabled] = useState(false);
  const [allowDirectShare, setAllowDirectShare] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [hostingEnabled, setHostingEnabled] = useState(false);
  const [guestOpen, setGuestOpen] = useState(false);
  const [webdavOpen, setWebdavOpen] = useState(false);
  const [sharesOpen, setSharesOpen] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [hostingOpen, setHostingOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api.publicSettings().then((settings) => {
      if (cancelled) return;
      setGuestEnabled(settings.permissions.allow_guest_mode === true);
      setGuestAddressMode(settings.guest_address_mode);
      setWebdavEnabled(settings.permissions.allow_user_webdav === true);
      setAllowDirectShare(settings.permissions.allow_user_direct_share === true);
      setAiEnabled(settings.ai_enabled === true);
      setHostingEnabled(settings.hosting_enabled === true);
    }).catch(() => {
      // 公开设置读取失败时保持所有功能卡片隐藏
    });
    return () => { cancelled = true; };
  }, []);

  const saveName = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try { await renameAccount(username.trim()); } catch (cause) { setError(cause instanceof Error ? cause.message : '改名失败'); } finally { setPending(false); }
  };

  const changeAvatar = async (file: File): Promise<void> => {
    setPending(true);
    setError(null);
    try { await uploadAvatar(file); } catch (cause) { setError(cause instanceof Error ? cause.message : '头像上传失败'); } finally { setPending(false); }
  };

  return (
    <DialogShell
      title="用户设置"
      description="账号信息、头像与功能设置。"
      onClose={onClose}
      width="lg"
      scrollable
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" disabled={securityMode} className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void changeAvatar(file); }} />
          <div className="relative h-14 w-14 shrink-0">
            <button type="button" onClick={() => fileInput.current?.click()} disabled={securityMode || pending} className="user-avatar-gradient h-full w-full overflow-hidden rounded-full text-lg font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60" title="更换头像" aria-label="更换头像">
              {user?.avatarDataUrl ? <img src={user.avatarDataUrl} alt="" className="h-full w-full object-cover" /> : (user?.displayName || user?.username || 'U').slice(0, 1).toUpperCase()}
            </button>
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={pending || securityMode}
              className="absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-indigo-600 text-white shadow-md transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-900"
              aria-label="修改头像"
              title="修改头像"
            >
              <PencilIcon className="h-3 w-3" />
            </button>
          </div>
          <div className="min-w-0 text-xs text-slate-500">
            <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{user?.displayName || user?.username}</p>
            <p>{user?.role === 'admin' ? '管理员' : '普通用户'}</p>
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">{t('common.language')}</span>
            <LanguageSwitcher compact dialogSurface />
          </div>
        </div>
        <label className="block text-xs text-slate-500">用户名
          <div className="mt-1 flex gap-2">
            <input aria-label="用户名" value={username} disabled={securityMode} onChange={(event) => setUsername(event.target.value)} className="user-dialog-field min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700" />
            <button type="button" onClick={() => void saveName()} disabled={securityMode || pending || !username.trim()} className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white disabled:cursor-not-allowed disabled:opacity-50">保存</button>
          </div>
        </label>
        {error ? <p className="text-xs text-rose-500">{error}</p> : null}
        {securityMode ? (
          <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
            {t('userSettings.securityModeReadOnly')}
          </p>
        ) : null}

        <div className="grid grid-cols-1 items-start gap-4">
          {guestEnabled ? (
            <SettingsFeatureCard
              title="访客模式"
              description="生成只读访客链接，访客只能预览与下载，不能上传、删除、改名或分享。链接有效期由管理员设置。"
              button="打开访客模式设置"
              onOpen={() => setGuestOpen(true)}
              ariaLabel="访客模式"
              disabled={securityMode}
            />
          ) : null}
          {webdavEnabled ? (
            <SettingsFeatureCard
              title="WebDAV 访问"
              description="启用后可用 WebDAV 客户端把个人网盘挂载为本地磁盘/网络驱动器。使用独立 WebDAV 令牌，不直接使用登录密码。"
              button="打开 WebDAV 设置"
              onOpen={() => setWebdavOpen(true)}
              ariaLabel="WebDAV 访问"
              disabled={securityMode}
            />
          ) : null}
          {allowDirectShare ? (
            <SettingsFeatureCard
              title="直链分享管理"
              description="查看、复制或删除已创建的直链分享链接。"
              button="打开直链分享管理"
              onOpen={() => setSharesOpen(true)}
              ariaLabel="直链分享管理"
              disabled={securityMode}
            />
          ) : null}
          {aiEnabled ? (
            <SettingsFeatureCard
              title="AI 助手"
              description="配置个人 AI 接口、每日用量限制和工作目录权限。"
              button="打开 AI 设置"
              onOpen={() => setAiSettingsOpen(true)}
              ariaLabel="AI 助手设置"
              disabled={securityMode}
            />
          ) : null}
          {hostingEnabled ? (
            <SettingsFeatureCard
              title="站点托管"
              description="选择网盘中的静态站点目录并启用访问。"
              button="打开站点托管"
              onOpen={() => setHostingOpen(true)}
              ariaLabel="站点托管设置"
              disabled={securityMode}
            />
          ) : null}
        </div>

        {guestOpen ? <GuestSettingsDialog addressMode={guestAddressMode} onClose={() => setGuestOpen(false)} /> : null}
        {webdavOpen ? <WebdavSettingsDialog onClose={() => setWebdavOpen(false)} /> : null}
        {sharesOpen ? <ShareManagementDialog onClose={() => setSharesOpen(false)} /> : null}
        {aiSettingsOpen ? <AiSettingsDialog onClose={() => setAiSettingsOpen(false)} /> : null}
        {hostingOpen ? <HostingDialog onClose={() => setHostingOpen(false)} /> : null}
      </div>
    </DialogShell>
  );
}
