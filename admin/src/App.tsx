import { useEffect, useState } from 'react';
import type { AdminStatus } from '../../src/shared/ipcTypes.ts';
import { bridgeAvailable, call, errorMessage } from './api/ipc.ts';
import { useAdminApi } from './api/AdminApiContext.tsx';
import { autoT as t } from './i18n.ts';
import { installAdminTextFallback } from './i18nText.ts';
import { LoginScreen } from './components/LoginScreen.tsx';
import { SetupScreen } from './components/SetupScreen.tsx';
import { Shell } from './components/Shell.tsx';
import { Toast, type ToastState } from './components/Dialog.tsx';
import { AlertIcon } from './components/Icons.tsx';
import {
  applyAdminPersonalization,
  finishAdminAppearanceBoot,
  resetAdminPersonalization,
} from './lib/personalization.ts';

export type PageKey = 'dashboard' | 'users' | 'files' | 'network' | 'plugins' | 'settings';

export default function App() {
  const api = useAdminApi();
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [booting, setBooting] = useState(true);
  const [appearanceReady, setAppearanceReady] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [page, setPage] = useState<PageKey>('dashboard');
  const [toast, setToast] = useState<ToastState | null>(null);

  const notify = (kind: ToastState['kind'], message: string): void => {
    setToast({ kind, message });
  };

  const refreshStatus = async (): Promise<void> => {
    const next = await call(api.auth.status());
    setStatus(next);
  };

  useEffect(() => {
    const cleanup = installAdminTextFallback();
    if (!bridgeAvailable) {
      setFatal(t('未检测到 Electron 预加载桥接，请通过桌面程序启动 CloudBox。'));
      setBooting(false);
      return;
    }

    void (async () => {
      try {
        await refreshStatus();
      } catch (error) {
        setFatal(errorMessage(error));
      } finally {
        setBooting(false);
      }
    })();
    return cleanup;
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const personalization = await call(api.settings.getPublicAppearance());
        if (active) await applyAdminPersonalization(personalization);
      } catch {
        /* appearance stays at defaults if personalization cannot be loaded */
      } finally {
        if (active) setAppearanceReady(true);
      }
    })();
    return () => {
      active = false;
      resetAdminPersonalization();
    };
  }, [api]);

  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => setToast(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!appearanceReady || booting) return;
    if (fatal !== null || status === null || status.needsSetup || !status.authenticated || status.user === null) {
      finishAdminAppearanceBoot();
    }
  }, [appearanceReady, booting, fatal, status]);

  if (booting) return null;

  if (fatal !== null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-neutral-950 p-8 text-center">
        <AlertIcon className="h-9 w-9 text-rose-400" />
        <p className="text-sm font-medium text-slate-200">无法启动管理控制台</p>
        <p className="max-w-md text-xs leading-5 text-slate-500">{fatal}</p>
      </div>
    );
  }

  if (status === null) return null;

  if (status.needsSetup) {
    return <SetupScreen onSuccess={refreshStatus} />;
  }

  if (!status.authenticated || status.user === null) {
    return <LoginScreen onSuccess={refreshStatus} />;
  }

  return (
    <>
      <Shell
        status={status}
        user={status.user}
        appearanceReady={appearanceReady}
        page={page}
        onNavigate={setPage}
        onLogout={async () => {
          try {
            await call(api.auth.logout());
          } finally {
            await refreshStatus();
            setPage('dashboard');
          }
        }}
        notify={notify}
      />
      {toast ? <Toast toast={toast} onClose={() => setToast(null)} /> : null}
    </>
  );
}
