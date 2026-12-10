// Small move sounds made in the browser (no sound files): a soft tap for moves, a deeper knock for captures, a chime for start and end.
import { getSettings } from './settings.ts';

let ctx: AudioContext | null = null;
// Browsers only allow sound after the first tap or click.
const unlock = () => { ctx ??= new AudioContext(); if (ctx.state === 'suspended') ctx.resume(); };
addEventListener('pointerdown', unlock, { capture: true });
addEventListener('keydown', unlock, { capture: true });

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

export function play(kind: 'move' | 'capture' | 'check' | 'start' | 'end') {
  if (!getSettings().sound || !ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.01;
  if (kind === 'move') { tap(t, 1700, 0.9); tone(220, t, 0.06, 0.05); }
  else if (kind === 'capture') { tap(t, 900, 1.2, 0.1); tone(140, t, 0.12, 0.12, 'triangle'); }
  else if (kind === 'check') { tap(t, 1700, 0.9); tone(880, t + 0.02, 0.18, 0.05); }
  else if (kind === 'start') { tone(659, t, 0.35, 0.06); tone(988, t + 0.12, 0.45, 0.05); }
  else { tone(784, t, 0.3, 0.06); tone(523, t + 0.14, 0.5, 0.06); }
}
