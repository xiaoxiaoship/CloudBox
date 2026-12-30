import { useEffect, useState } from 'react';
import { FilesPage } from './components/FilesPage.tsx';
import { AudioPlayer } from './components/AudioPlayer.tsx';
import { LoginPage } from './components/LoginPage.tsx';
import { ThemeSync } from './components/ThemeToggle.tsx';
import { PluginSlots } from './components/PluginSlots.tsx';
import { useAppStore } from './store/useAppStore.ts';
import { api } from './api/client.ts';
import { applyUserPersonalization, finishUserAppearanceBoot, resetUserPersonalization } from './lib/personalization.ts';

export default function App() {
  const initialized = useAppStore((state) => state.initialized);
  const user = useAppStore((state) => state.user);
  const init = useAppStore((state) => state.init);
  const [appearanceReady, setAppearanceReady] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    let active = true;
    let lastSerialized = '';
    const load = async (): Promise<void> => {
      try {
        const personalization = await api.publicPersonalization();
        if (!active) return;
        const serialized = JSON.stringify(personalization);
        if (serialized === lastSerialized) return;
        await applyUserPersonalization(personalization);
        lastSerialized = serialized;
      } catch {
        // Older servers may not expose personalization; keep the built-in theme.
      } finally {
        if (active) setAppearanceReady(true);
      }
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 10_000);
    const onResume = (): void => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', onResume);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('focus', onResume);
      resetUserPersonalization();
    };
  }, []);

  useEffect(() => {
    if (appearanceReady && initialized) finishUserAppearanceBoot();
  }, [appearanceReady, initialized]);

  return (
    <>
      <ThemeSync />
      {!initialized ? null : user ? (
        <>
          <FilesPage />
          <AudioPlayer />
          <PluginSlots />
        </>
      ) : (
        <LoginPage />
      )}
    </>
  );
}
