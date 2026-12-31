import { useEffect } from 'react';
import { FilesPage } from './components/FilesPage.tsx';
import { AudioPlayer } from './components/AudioPlayer.tsx';
import { LoginPage } from './components/LoginPage.tsx';
import { ThemeSync } from './components/ThemeToggle.tsx';
import { PluginSlots } from './components/PluginSlots.tsx';
import { useAppStore } from './store/useAppStore.ts';
import { finishUserAppearanceBoot } from './lib/personalization.ts';
import { useUserPersonalization } from './lib/useUserPersonalization.ts';

export default function App() {
  const initialized = useAppStore((state) => state.initialized);
  const user = useAppStore((state) => state.user);
  const init = useAppStore((state) => state.init);
  const appearanceReady = useUserPersonalization();

  useEffect(() => {
    void init();
  }, [init]);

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
