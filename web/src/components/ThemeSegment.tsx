import { MonitorIcon, MoonIcon, SunIcon } from './Icons.tsx';
import type { ThemePreference } from '../lib/theme.ts';

const OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  icon: typeof SunIcon;
}> = [
  { value: 'light', label: '浅色', icon: SunIcon },
  { value: 'dark', label: '深色', icon: MoonIcon },
  { value: 'system', label: '跟随系统', icon: MonitorIcon },
];

/** Controlled theme segment; usable by guest pages without loading the app store. */
export function ThemeSegment({
  value,
  onChange,
  className = '',
}: {
  value: ThemePreference;
  onChange: (theme: ThemePreference) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label="主题模式"
      className={`inline-flex items-center gap-0.5 rounded-xl border border-slate-200 bg-white p-0.5 shadow-sm dark:border-slate-700 dark:bg-neutral-900 ${className}`}
    >
      {OPTIONS.map((option) => {
        const Icon = option.icon;
        const active = value === option.value;

        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            aria-label={option.label}
            aria-pressed={active}
            title={option.label}
            className={`rounded-[10px] p-1.5 transition ${
              active
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:text-slate-500 dark:hover:bg-neutral-800 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="h-4 w-4" />
          </button>
        );
      })}
    </div>
  );
}
