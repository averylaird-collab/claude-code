// Game sounds. "Tabletop" (the default) uses JDSherbert's Tabletop Games SFX Pack, trimmed by
// scripts/make-tabletop-sounds.py (client/public/sounds/tabletop). "Wood" plays clips made by scripts/make-sounds.py
// (client/public/sounds); Tabletop borrows its start, end and low-time sounds. "Soft" is the original set, made in the browser.
import { getSettings } from './settings.ts';

export type SoundKind = 'move' | 'capture' | 'castle' | 'check' | 'promote' | 'start' | 'end' | 'lowtime';

let ctx: AudioContext | null = null;
const clips = new Map<string, AudioBuffer>();
let loading: Promise<void> | null = null;
const FILES = ['move1', 'move2', 'move3', 'capture', 'castle', 'check', 'promote', 'start', 'end', 'lowtime']
  .concat(['move1', 'move2', 'capture', 'castle', 'check', 'promote'].map(n => `tabletop/${n}`));

function loadClips() {
  loading ??= Promise.all(FILES.map(async n => {
    try { const r = await fetch(`/sounds/${n}.wav`); clips.set(n, await ctx!.decodeAudioData(await r.arrayBuffer())); } catch { /* falls back to Soft */ }
  })).then(() => {});
}
const TABLETOP = new Set<SoundKind>(['move', 'capture', 'castle', 'check', 'promote']);
// Browsers only allow sound after the first tap or click.
const unlock = () => {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
  if (getSettings().sound) loadClips();
};
addEventListener('pointerdown', unlock, { capture: true });
addEventListener('keydown', unlock, { capture: true });

function clip(name: string, start: number, gain = 1) {
  const b = clips.get(name); if (!b) return false;
  const src = ctx!.createBufferSource(), g = ctx!.createGain();
  src.buffer = b; g.gain.value = gain; src.connect(g).connect(ctx!.destination); src.start(start);
  return true;
}

function tone(freq: number, start: number, dur: number, gain: number, type: OscillatorType = 'sine') {
  const o = ctx!.createOscillator(), g = ctx!.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, start);
  g.gain.setValueAtTime(0, start); g.gain.linearRampToValueAtTime(gain, start + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(ctx!.destination); o.start(start); o.stop(start + dur + 0.02);
}
function tap(start: number, freq: number, gain: number, dur = 0.07) {
  const len = Math.floor(ctx!.sampleRate * dur), buf = ctx!.createBuffer(1, len, ctx!.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 4);
  const src = ctx!.createBufferSource(), f = ctx!.createBiquadFilter(), g = ctx!.createGain();
  src.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.2; g.gain.value = gain;
  src.connect(f).connect(g).connect(ctx!.destination); src.start(start);
}
function soft(kind: SoundKind, t: number) {
  if (kind === 'move' || kind === 'castle') { tap(t, 1700, 0.9); tone(220, t, 0.06, 0.05); if (kind === 'castle') tap(t + 0.1, 1600, 0.8); }
  else if (kind === 'capture') { tap(t, 900, 1.2, 0.1); tone(140, t, 0.12, 0.12, 'triangle'); }
  else if (kind === 'check') { tap(t, 1700, 0.9); tone(880, t + 0.02, 0.18, 0.05); }
  else if (kind === 'promote') { tap(t, 1700, 0.9); tone(1047, t + 0.05, 0.2, 0.05); tone(1568, t + 0.13, 0.3, 0.05); }
  else if (kind === 'start') { tone(659, t, 0.35, 0.06); tone(988, t + 0.12, 0.45, 0.05); }
  else if (kind === 'lowtime') { tone(1568, t, 0.08, 0.04); tone(1568, t + 0.12, 0.1, 0.04); }
  else { tone(784, t, 0.3, 0.06); tone(523, t + 0.14, 0.5, 0.06); }
}

export function play(kind: SoundKind) {
  const s = getSettings();
  if (!s.sound || !ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.005;
  if (s.soundSet === 'soft') return soft(kind, t);
  loadClips();
  const name = kind === 'move' ? `move${1 + Math.floor(Math.random() * 3)}` : kind;
  if (s.soundSet === 'tabletop' && TABLETOP.has(kind)) {
    const tt = kind === 'move' ? `tabletop/move${1 + Math.floor(Math.random() * 2)}` : `tabletop/${kind}`;
    if (clip(tt, t)) return;   // otherwise (sound files not deployed) play Wood
  }
  if (!clip(name, t)) soft(kind, t);
}

/** Which sound a move makes, from its written form (SAN): O-O castles, = promotes, + or # checks, x captures. */
export function moveSound(san: string): SoundKind {
  if (/[+#]/.test(san)) return 'check';
  if (san.includes('=')) return 'promote';
  if (san.startsWith('O-O')) return 'castle';
  if (san.includes('x')) return 'capture';
  return 'move';
}
