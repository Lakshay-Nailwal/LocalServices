import type { ITheme } from '@xterm/xterm';

export const THEMES = [
  { id: 'mist', name: 'Sea mist', dark: false },
  { id: 'meadow', name: 'Meadow', dark: false },
  { id: 'blossom', name: 'Blossom', dark: false },
  { id: 'sky', name: 'Clear sky', dark: false },
  { id: 'lavender', name: 'Lavender', dark: false },
  { id: 'sand', name: 'Warm sand', dark: false },
  { id: 'lagoon', name: 'Lagoon', dark: true },
  { id: 'dusk', name: 'Dusk', dark: true },
  { id: 'midnight', name: 'Midnight', dark: true },
  { id: 'forest', name: 'Forest', dark: true },
  { id: 'ember', name: 'Ember', dark: true },
] as const;
export type ThemeId = (typeof THEMES)[number]['id'];
const KEY = 'dashboard-theme';

export function savedTheme(): ThemeId {
  const saved = THEMES.find((t) => t.id === localStorage.getItem(KEY));
  return saved?.id ?? (globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'lagoon' : 'mist');
}
export function applyTheme(id: ThemeId, save = true): void {
  document.documentElement.dataset.theme = id;
  if (save) localStorage.setItem(KEY, id);
}

// Log colours are picked for contrast on each kind of background, so yellow and white stay readable on light themes.
const LIGHT = { black: '#33474a', red: '#b23a34', green: '#22704a', yellow: '#855800', blue: '#2b62a3', magenta: '#8a4391', cyan: '#176f79', white: '#4a5d60' };
const DARK = { black: '#5c6f73', red: '#f28f82', green: '#76d1a2', yellow: '#ecc26f', blue: '#90b8ee', magenta: '#d3a9e4', cyan: '#86cbdc', white: '#e4ecee' };
const bright = (c: typeof LIGHT) => Object.fromEntries(Object.entries(c).map(([k, v]) => [`bright${k[0]!.toUpperCase()}${k.slice(1)}`, v]));

export function terminalTheme(id: ThemeId): ITheme {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(`--color-${name}`).trim() || '#000000';
  const colours = THEMES.find((t) => t.id === id)!.dark ? DARK : LIGHT;
  return { ...colours, ...bright(colours), background: token('panel'), foreground: token('text'), cursor: token('panel'), selectionBackground: token('mark') };
}
