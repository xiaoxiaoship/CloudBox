import { useEffect } from 'react';
import { useAppStore } from '../store/useAppStore.ts';
import { THEME_STORAGE_KEY, applyTheme, readStoredTheme } from '../lib/theme.ts';
import { ThemeSegment } from './ThemeSegment.tsx';

export function ThemeToggle({ className = '' }: { className?: string }) {
  const theme = useAppStore((state) => state.theme);
  const setTheme = useAppStore((state) => state.setTheme);

  return <ThemeSegment value={theme} onChange={setTheme} className={className} />;
}

/**
 * 主题副作用组件：
 *  - 应用 store.theme 到 <html>
 *  - 跟随系统时监听 prefers-color-scheme 变化
 *  - 监听 storage 事件，让多个标签页保持同步
 */
export function ThemeSync() {
  const theme = useAppStore((state) => state.theme);

  useEffect(() => {
    applyTheme(theme);

    if (theme !== 'system') return;

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => {
      applyTheme('system');
    };

    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [theme]);

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const next = readStoredTheme();
      if (next !== useAppStore.getState().theme) {
        useAppStore.getState().setTheme(next);
      }
    };

    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return null;
}
