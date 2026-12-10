// Camera-checked matches in the browser: the webcam and whole-screen streams, the check before a game, the pictures
// sent during it, and the in-game recording panel.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CAMERA, type Color, type GameView, type SnapKind } from '../../shared/protocol.ts';
import { api } from './api.ts';

// ---------- the two streams, shared by every screen ----------
let cam: MediaStream | null = null, scr: MediaStream | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(f => f());
const isLive = (s: MediaStream | null) => !!s && s.getVideoTracks().some(t => t.readyState === 'live');

/** Screen sharing and a webcam: computers only (phone and tablet browsers can't share the screen). */
export const cameraSupported = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && !!navigator.mediaDevices?.getDisplayMedia;
/** A second monitor is plugged in (Chrome and Edge can tell; other browsers report nothing). */
const secondScreen = () => (screen as Screen & { isExtended?: boolean }).isExtended === true;
export const cameraReady = () => isLive(cam) && isLive(scr) && !secondScreen();

function watch(s: MediaStream) { for (const t of s.getTracks()) t.addEventListener('ended', changed); }

async function startCamera() {
  if (isLive(cam)) return;
  const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
  watch(s); cam = s; changed();
}
async function startScreen() {
  if (isLive(scr)) return;
  const s = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'monitor' }, audio: false, monitorTypeSurfaces: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude',
  } as DisplayMediaStreamOptions);
  const surface = (s.getVideoTracks()[0]?.getSettings() as { displaySurface?: string }).displaySurface;
  if (surface && surface !== 'monitor') { s.getTracks().forEach(t => t.stop()); throw new Error('Share your entire screen, not a window or a tab.'); }
  watch(s); scr = s; changed();
}
/** Turn the camera and screen sharing off. */
export function stopCamera() { for (const s of [cam, scr]) s?.getTracks().forEach(t => t.stop()); cam = scr = null; changed(); }

function useStreams() {
  const [, bump] = useState(0);
  useEffect(() => { const f = () => bump(n => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return { cam, scr, camOn: isLive(cam), scrOn: isLive(scr), second: secondScreen() };
}

const friendly = (e: unknown, what: 'camera' | 'screen') => {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError') return what === 'camera' ? 'The camera was blocked. Allow it from the icon in the address bar, then try again.' : 'Screen sharing was cancelled. Try again and pick your entire screen.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found. Plug one in, or use a computer that has one.';
  if (name === 'NotReadableError') return 'Another app is using the camera. Close it and try again.';
  return (e as Error)?.message || 'That didn\'t work. Try again.';
};

// ---------- pictures ----------
const videos: Partial<Record<SnapKind, HTMLVideoElement>> = {};
function frameSource(kind: SnapKind) {
  const stream = kind === 'cam' ? cam : scr;
  if (!isLive(stream)) return null;
  let v = videos[kind];
  if (!v) {
    v = document.createElement('video');
    v.muted = true; v.playsInline = true;
    v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(v); videos[kind] = v;
  }
  if (v.srcObject !== stream) { v.srcObject = stream; v.play().catch(() => {}); }
  return v;
}
const DARK = 10; // average brightness (0 to 255) below which the camera counts as covered

/** One picture of the camera or the screen, made small, with the browser's own check: camera not covered, one screen. */
async function grab(kind: SnapKind): Promise<{ blob: Blob; ok: boolean; note: string } | null> {
  const v = frameSource(kind);
  if (!v) return null;
  for (let i = 0; i < 10 && !v.videoWidth; i++) await new Promise(r => setTimeout(r, 100));
  if (!v.videoWidth) return null;
  const scale = Math.min(1, (kind === 'cam' ? 320 : 960) / v.videoWidth);
  const c = document.createElement('canvas');
  c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(v, 0, 0, c.width, c.height);
  let ok = true, note = '';
  if (kind === 'cam') {
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let sum = 0, n = 0;
    for (let i = 0; i < d.length; i += 64) { sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++; }
    if (sum / n < DARK) { ok = false; note = 'camera dark or covered'; }
  } else if (secondScreen()) { ok = false; note = 'second screen connected'; }
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', kind === 'cam' ? 0.6 : 0.5));
  return blob ? { blob, ok, note } : null;
}
const lastSent: Partial<Record<SnapKind, number>> = {};
const MIN_GAP = 2100; // the server takes one picture of each kind every 2 seconds at most
async function sendSnap(gameId: string, kind: SnapKind, extra = '') {
  if (Date.now() - (lastSent[kind] ?? 0) < MIN_GAP) return;
  lastSent[kind] = Date.now();
  const p = await grab(kind);
  if (!p) return;
  const note = [p.note, extra].filter(Boolean).join('; ');
  await fetch(`/api/proctor/${encodeURIComponent(gameId)}/snap?kind=${kind}&ok=${p.ok ? 1 : 0}&note=${encodeURIComponent(note)}`,
    { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: p.blob }).catch(() => {});
}

/** During a camera-checked game: a picture of the camera and the screen every few seconds, and of the screen whenever the player leaves the page. */
export function useRecorder(gameId: string, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const shoot = () => { sendSnap(gameId, 'cam'); sendSnap(gameId, 'screen'); };
    shoot();
    const t = setInterval(shoot, CAMERA.snapEveryMs);
    let leftT: ReturnType<typeof setTimeout> | undefined;
    // A second or so after leaving the page, so the picture shows where they went (and not too soon after the last one).
    const left = () => { clearTimeout(leftT); leftT = setTimeout(() => sendSnap(gameId, 'screen', 'left the game page'), Math.max(1200, MIN_GAP - (Date.now() - (lastSent.screen ?? 0)))); };
    const vis = () => { if (document.visibilityState === 'hidden') left(); };
    window.addEventListener('blur', left); document.addEventListener('visibilitychange', vis);
    // A stream that comes back sends pictures straight away.
    let was = cameraReady();
    const back = () => { const now = cameraReady(); if (now && !was) shoot(); was = now; };
    listeners.add(back);
    return () => { clearInterval(t); clearTimeout(leftT); window.removeEventListener('blur', left); document.removeEventListener('visibilitychange', vis); listeners.delete(back); };
  }, [gameId, active]);
}

// ---------- pieces of UI ----------
function Preview({ stream, label }: { stream: MediaStream | null; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) { ref.current.srcObject = stream; ref.current.play().catch(() => {}); } }, [stream]);
  return <video ref={ref} className="campreview" muted playsInline aria-label={label} />;
}
function Step({ done, n, title, children }: { done: boolean; n: number; title: string; children?: ReactNode }) {
  return (
    <li className={'camstep' + (done ? ' done' : '')}>
      <span className="num" aria-hidden="true">{done ? '✓' : n}</span>
      <div><b>{title}</b>{children}</div>
    </li>
  );
}

export const CAMERA_RULES = `Both players keep their webcam on and share their entire screen. A picture of each is taken every ${CAMERA.snapEveryMs / 1000} seconds, and only fair-play reviewers can see them. If your camera or screen sharing is off for ${CAMERA.forfeitAfterMs / 1000} seconds, you lose the game.`;

/** The check before a camera-checked match: camera, whole screen, one monitor, 18+ and consent. */
export function CameraCheck({ onReady, onCancel }: { onReady(): void; onCancel(): void }) {
  const s = useStreams();
  const [adult, setAdult] = useState(false), [agree, setAgree] = useState(false);
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), [, recheck] = useState(0);
  const cancel = () => { stopCamera(); onCancel(); };
  if (!cameraSupported()) return (
    <div className="scrim"><div className="dlg" role="dialog" aria-label="Camera check">
      <h3>Camera-checked matches need a computer</h3>
      <p className="sub">They use your webcam and share your whole screen, and phones and tablets can't share their screen. Use Chrome, Edge, Firefox or Safari on a computer with a webcam.</p>
      <div className="row"><button type="button" onClick={onCancel}>OK</button></div>
    </div></div>
  );
  const run = async (f: () => Promise<void>, what: 'camera' | 'screen') => { setErr(''); setBusy(true); try { await f(); } catch (e) { setErr(friendly(e, what)); } finally { setBusy(false); } };
  const start = async () => {
    setErr(''); setBusy(true);
    try {
      const p = await grab('cam');
      if (!p) throw new Error('The camera isn\'t sending a picture yet. Wait a second and try again.');
      if (!p.ok) throw new Error('We can\'t see you. Uncover your camera or turn on a light.');
      await api('/proctor/consent', { adult: true, agree: true });
      onReady();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const allSet = s.camOn && s.scrOn && !s.second && adult && agree;
  return (
    <div className="scrim">
      <div className="dlg camdlg" role="dialog" aria-label="Camera check">
        <p className="eyebrow">Camera-checked match</p>
        <h3>Set up your camera</h3>
        <p className="sub">{CAMERA_RULES}</p>
        <ol className="camsteps">
          <Step n={1} done={s.camOn} title="Turn on your webcam">
            {s.camOn ? <Preview stream={s.cam} label="Your camera" /> : <button type="button" disabled={busy} onClick={() => run(startCamera, 'camera')}>Turn on camera</button>}
          </Step>
          <Step n={2} done={s.scrOn} title="Share your entire screen">
            {s.scrOn ? <small>Sharing your screen.</small> : <><small>In the box that opens, choose <b>Entire screen</b>, not a window or tab.</small><button type="button" disabled={busy} onClick={() => run(startScreen, 'screen')}>Share screen</button></>}
          </Step>
          <Step n={3} done={!s.second} title="Use one screen only">
            {s.second ? <><small className="err">A second monitor is connected. Unplug it or turn it off.</small><button type="button" onClick={() => recheck(n => n + 1)}>Check again</button></> : <small>No second monitor found.</small>}
          </Step>
        </ol>
        <label className="agree"><input type="checkbox" name="adult" checked={adult} onChange={e => setAdult(e.target.checked)} /><span>I'm 18 or older.</span></label>
        <label className="agree"><input type="checkbox" name="camagree" checked={agree} onChange={e => setAgree(e.target.checked)} /><span>I agree to my camera and screen being recorded during these games, as the <a href="#/privacy" target="_blank">Privacy Policy</a> describes.</span></label>
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row">
          <button type="button" onClick={cancel}>Cancel</button>
          <button type="button" className="primary" disabled={!allSet || busy} onClick={start}>Continue</button>
        </div>
      </div>
    </div>
  );
}

/** Run an action that needs the camera check first: straight away if the camera and screen are already on. */
export function useCameraGate() {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const gate = (action: () => void) => (cameraReady() ? action() : setPending(() => action));
  const dialog = pending ? <CameraCheck onReady={() => { const a = pending; setPending(null); a(); }} onCancel={() => setPending(null)} /> : null;
  return { gate, dialog };
}

/** Shown beside the board during a camera-checked game. */
export function CameraPanel({ g, me, serverOffset }: { g: GameView; me: Color | null; serverOffset: number }) {
  const s = useStreams();
  const [err, setErr] = useState('');
  const now = Date.now() + serverOffset;
  const left = (c: Color) => { const d = g.cameraOff?.[c]; return d ? Math.max(0, Math.ceil((d - now) / 1000)) : null; };
  const opp: Color | null = me ? (me === 'w' ? 'b' : 'w') : null;
  const fix = async (f: () => Promise<void>, what: 'camera' | 'screen') => { setErr(''); try { await f(); } catch (e) { setErr(friendly(e, what)); } };
  const mine = me ? left(me) : null, theirs = opp ? left(opp) : null;
  if (!me) return <p className="fp"><i />Camera-checked match: both players are on camera and sharing their screen.</p>;
  const problem = !s.camOn || !s.scrOn || s.second;
  return (
    <div className={'campanel' + (problem || mine != null ? ' bad' : '')}>
      <div className="camrow">
        {s.camOn ? <Preview stream={s.cam} label="Your camera" /> : <div className="campreview off">Camera off</div>}
        <div>
          <b><span className="rec" aria-hidden="true" />Recording camera and screen</b>
          <small>A picture every {CAMERA.snapEveryMs / 1000} s for fair-play review. Your opponent is on camera too.</small>
        </div>
      </div>
      {problem && (
        <div className="camwarn" role="alert">
          <b>{!s.camOn ? 'Your camera is off.' : !s.scrOn ? 'Screen sharing stopped.' : 'A second monitor is connected.'}</b>
          {mine != null ? <> You lose in {mine} s unless it's back.</> : <> Fix it within {CAMERA.forfeitAfterMs / 1000} seconds or you lose the game.</>}
          <div className="row">
            {!s.camOn && <button type="button" className="primary" onClick={() => fix(startCamera, 'camera')}>Turn camera back on</button>}
            {!s.scrOn && <button type="button" className="primary" onClick={() => fix(startScreen, 'screen')}>Share entire screen</button>}
          </div>
          {err && <p className="err">{err}</p>}
        </div>
      )}
      {!problem && mine != null && <p className="camwarn" role="alert">We haven't received your pictures for a while. Check your connection: you lose in {mine} s if they don't arrive.</p>}
      {theirs != null && <p className="note">Your opponent's camera or screen is off. They lose in {theirs} s unless it comes back.</p>}
    </div>
  );
}
