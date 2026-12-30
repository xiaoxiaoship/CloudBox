import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { call, errorMessage } from '../api/ipc.ts';
import { useAdminApi } from '../api/AdminApiContext.tsx';
import { CloudIcon, EyeIcon, EyeOffIcon, MonitorIcon, MoonIcon, Spinner, SunIcon } from './Icons.tsx';
import { LanguageSwitcher } from './LanguageSwitcher.tsx';
import { applyAdminTheme, readAdminTheme, saveAdminTheme, subscribeAdminSystemTheme, type AdminTheme } from '../lib/theme.ts';

const INPUT_CLASS =
  'mt-1.5 w-full rounded-xl border border-slate-700 bg-neutral-950 px-3.5 py-2.5 text-sm text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-950';

const LABEL_CLASS = 'block text-sm font-medium text-slate-300';

export function LoginScreen({ onSuccess }: { onSuccess: () => Promise<void> }) {
  const api = useAdminApi();
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError(t('auth.enterAdmin'));
      return;
    }

    setPending(true);
    setError(null);
    try {
      await call(api.auth.login({ username: username.trim(), password }));
      await onSuccess();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout>
      <form
        onSubmit={(event) => void submit(event)}
        className="rounded-2xl border border-slate-800 bg-neutral-900/80 p-7 shadow-2xl shadow-black/40 backdrop-blur"
      >
        <h1 className="text-lg font-semibold text-slate-100">{t('auth.adminTitle')}</h1>
        <p className="mt-1 text-sm text-slate-500">{t('auth.adminSubtitle')}</p>

        <div className="mt-5 space-y-4">
          <div>
            <label htmlFor="admin-username" className={LABEL_CLASS}>
              {t('auth.username')}
            </label>
            <input
              id="admin-username"
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              className={INPUT_CLASS}
              placeholder={t('auth.adminUsernamePlaceholder')}
            />
          </div>

          <div>
            <label htmlFor="admin-password" className={LABEL_CLASS}>
              {t('auth.password')}
            </label>
            <div className="relative">
              <input
                id="admin-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className={`${INPUT_CLASS} pr-11`}
                placeholder={t('auth.adminPasswordPlaceholder')}
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                className="absolute inset-y-0 right-0 mt-1.5 flex w-10 items-center justify-center text-slate-500 transition hover:text-slate-300"
                aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
              >
                {showPassword ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>

        {error ? (
          <p className="mt-4 rounded-lg bg-rose-950/40 px-3 py-2 text-sm text-rose-300">{error}</p>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-lg shadow-indigo-950/50 transition hover:bg-indigo-500 disabled:opacity-60"
        >
          {pending ? <Spinner className="h-4 w-4" /> : null}
          {pending ? t('auth.loggingIn') : t('auth.login')}
        </button>
      </form>
    </AuthLayout>
  );
}

function AuthLayout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [theme, setTheme] = useState<AdminTheme>(() => readAdminTheme());

  useEffect(() => {
    applyAdminTheme(theme);
    if (theme !== 'system') return;
    return subscribeAdminSystemTheme(() => applyAdminTheme('system'));
  }, [theme]);

  const themeOptions = [
    ['light', t('浅色'), SunIcon],
    ['dark', t('深色'), MoonIcon],
    ['system', t('跟随系统'), MonitorIcon],
  ] as const;

  return (
    <div className="admin-auth-bg relative flex h-full items-center justify-center overflow-hidden p-6">
      <div className="admin-auth-glow pointer-events-none absolute -left-24 top-10 h-72 w-72 rounded-full bg-indigo-500/10 blur-3xl" />
      <div className="admin-auth-glow pointer-events-none absolute -bottom-24 right-0 h-80 w-80 rounded-full bg-sky-500/10 blur-3xl" />

      <div className="absolute right-5 top-5 z-20 flex items-center gap-2">
        <LanguageSwitcher />
        <div role="group" aria-label={t('主题模式')} className="inline-flex items-center gap-0.5 rounded-xl border border-slate-700 bg-neutral-900 p-0.5">
          {themeOptions.map(([value, label, Icon]) => {
            const active = theme === value;
            return (
              <button
                key={value}
                type="button"
                onClick={() => { setTheme(value); saveAdminTheme(value); }}
                aria-label={label}
                aria-pressed={active}
                title={label}
                className={`rounded-[10px] p-1.5 transition ${active ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:bg-neutral-800 hover:text-slate-200'}`}
              >
                <Icon className="h-4 w-4" />
              </button>
            );
          })}
        </div>
      </div>

      <div className="relative w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-xl shadow-indigo-950/60">
            <CloudIcon className="h-7 w-7" />
          </div>
          <p className="mt-3 text-sm font-semibold tracking-tight text-slate-200">CloudBox</p>
          <p className="text-[11px] text-slate-500">{t('auth.adminFooter')}</p>
        </div>

        {children}

        <p className="mt-5 text-center text-[11px] text-slate-600">
          {t('auth.scryptHint')}
        </p>
      </div>
    </div>
  );
}
