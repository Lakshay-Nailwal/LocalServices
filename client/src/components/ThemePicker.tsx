import { THEMES, type ThemeId } from '../themes.ts';

export function ThemePicker({ theme, onTheme }: { theme: ThemeId; onTheme(id: ThemeId): void }) {
  return (
    <label className="flex items-center gap-2 text-xs text-quiet">Theme
      <select className="rounded-lg border border-line bg-panel px-2 py-1.5 text-sm text-text" value={theme} onChange={(e) => onTheme(e.target.value as ThemeId)}>
        {[false, true].map((dark) => (
          <optgroup key={String(dark)} label={dark ? 'Dark' : 'Light'}>{THEMES.filter((t) => t.dark === dark).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
        ))}
      </select>
    </label>
  );
}
