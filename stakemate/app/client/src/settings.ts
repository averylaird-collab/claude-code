// Player preferences, saved on this device. Any screen can read them with useSettings().
import { useSyncExternalStore } from 'react';

export const BOARDS = {
  sage: { name: 'Sage', light: '#ece8de', dark: '#8ea394' },
  walnut: { name: 'Walnut', light: '#f0dcb8', dark: '#b28763' },
  slate: { name: 'Slate', light: '#dfe4e7', dark: '#8aa1ad' },
  stone: { name: 'Stone', light: '#e8e6e1', dark: '#a8a399' },
  meadow: { name: 'Meadow', light: '#e9edcc', dark: '#6f8f4e' },
  midnight: { name: 'Midnight', light: '#c9ced6', dark: '#4d5869' },
} as const;
export type BoardTheme = keyof typeof BOARDS;

export const PIECES = {
  classic: { name: 'Classic', light: '#ffffff', dark: '#000000' },
  ivory: { name: 'Ivory', light: '#f5efe2', dark: '#26231f' },
  glyph: { name: 'Minimal', light: '', dark: '' },
} as const;
export type PieceStyle = keyof typeof PIECES;

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  board: BoardTheme;
  pieces: PieceStyle;
  coords: boolean;
  hints: boolean;
  lastMove: boolean;
  animate: boolean;
  sound: boolean;
  soundSet: 'tabletop' | 'wood' | 'soft';
  /** True once the player has chosen a sound style themselves. */
  soundPicked?: boolean;
  autoQueen: boolean;
  confirmResign: boolean;
}
export const DEFAULTS: Settings = { theme: 'system', board: 'sage', pieces: 'classic', coords: true, hints: true, lastMove: true, animate: true, sound: true, soundSet: 'tabletop', autoQueen: false, confirmResign: true };

const KEY = 'sm.settings';
function load(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    // Tabletop became the default after Wood: move anyone still on the old default over once.
    if (saved.soundSet === 'wood' && !saved.soundPicked) delete saved.soundSet;
    const v = { ...DEFAULTS, ...saved } as Settings;
    if (!(v.board in BOARDS)) v.board = DEFAULTS.board;
    if (!(v.pieces in PIECES)) v.pieces = DEFAULTS.pieces;
    if (!['system', 'light', 'dark'].includes(v.theme)) v.theme = 'system';
    if (v.soundSet !== 'soft' && v.soundSet !== 'wood') v.soundSet = 'tabletop';
    return v;
  } catch { return { ...DEFAULTS }; }
}
let current = load();
const subs = new Set<() => void>();

function applyTheme(s: Settings) {
  const root = document.documentElement;
  if (s.theme === 'system') delete root.dataset.theme; else root.dataset.theme = s.theme;
  const dark = s.theme === 'dark' || (s.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]')) { m.removeAttribute('media'); m.content = dark ? '#0a0b0a' : '#f6f5f1'; }
}
applyTheme(current);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(current));

export function setSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  localStorage.setItem(KEY, JSON.stringify(current));
  applyTheme(current);
  subs.forEach(f => f());
}
export const getSettings = () => current;
export const useSettings = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => current);
