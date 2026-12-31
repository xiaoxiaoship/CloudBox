import { useEffect, useState } from 'react';
import { api } from '../api/client.ts';
import { applyUserPersonalization, resetUserPersonalization } from './personalization.ts';

/**
 * Load and keep the administrator's appearance settings in sync for user-facing
 * pages. The guest page uses the same hook as the logged-in Web app so both
 * pages apply colors, surfaces, background, mask, font and opacity identically.
 */
export function useUserPersonalization(): boolean {
  const [appearanceReady, setAppearanceReady] = useState(false);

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

  return appearanceReady;
}
