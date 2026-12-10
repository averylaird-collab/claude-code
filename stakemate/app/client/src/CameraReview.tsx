// Reviewers only: step through the camera and screen pictures of a camera-checked game, one player at a time.
import { useEffect, useMemo, useState } from 'react';
import { api, type Snap } from './api.ts';

interface Game { id: string; white_name: string; black_name: string; tc: string; result?: string; reason?: string; started_at: number; live?: boolean }
interface Moment { at: number; ply: number; cam?: Snap; screen?: Snap; notes: string[]; ok: boolean }
const NEAR_MS = 12_000; // a moment without its own camera or screen picture shows the nearest one within this

const since = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** Group a player's pictures into moments: a camera picture and the screen picture taken with it. */
function moments(snaps: Snap[]): Moment[] {
  const out: Moment[] = [];
  for (const s of snaps) {
    let m = out[out.length - 1];
    if (!m || s.at - m.at > 5000 || m[s.kind]) { m = { at: s.at, ply: s.ply, notes: [], ok: true }; out.push(m); }
    m[s.kind] = s;
    if (s.note) m.notes.push(s.note);
    if (!s.ok) m.ok = false;
  }
  // A moment missing a picture (a screen picture taken on leaving the page, say) borrows the nearest one; if there is
  // none close by, the camera or screen was off: that's a warning.
  for (const m of out) for (const kind of ['cam', 'screen'] as const) {
    if (m[kind]) continue;
    const near = snaps.filter(s => s.kind === kind && Math.abs(s.at - m.at) <= NEAR_MS).sort((a, b) => Math.abs(a.at - m.at) - Math.abs(b.at - m.at))[0];
    if (near) m[kind] = near; else { m.notes.push(kind === 'cam' ? 'no camera picture' : 'no screen picture'); m.ok = false; }
  }
  return out;
}

export function CameraReview({ id }: { id: string }) {
  const [data, setData] = useState<{ game: Game; snaps: Snap[] } | null>(null);
  const [err, setErr] = useState('');
  const [color, setColor] = useState<'w' | 'b'>('w');
  const [i, setI] = useState(0);
  useEffect(() => { api<{ game: Game; snaps: Snap[] }>('/proctor/' + encodeURIComponent(id)).then(setData).catch(e => setErr(e.message)); }, [id]);
  const list = useMemo(() => moments((data?.snaps ?? []).filter(s => s.color === color)), [data, color]);
  useEffect(() => setI(0), [color]);

  if (err) return <section className="card"><h2>Camera recording</h2><p className="err">{err}</p><a href="#/review">Back to fair-play review</a></section>;
  if (!data) return <p className="sub">Loading pictures…</p>;
  const g = data.game, m = list[Math.min(i, list.length - 1)];
  const issues = list.map((x, k) => (!x.ok || x.notes.length ? k : -1)).filter(k => k >= 0);
  const nextIssue = issues.find(k => k > i) ?? issues[0];
  const gaps = list.slice(1).map((x, k) => x.at - list[k].at).filter(d => d > 25_000).length;

  return (
    <section className="card camreview">
      <p className="eyebrow"><a href="#/review">Fair-play review</a> · camera recording</p>
      <h2>{g.white_name} vs {g.black_name}</h2>
      <p className="sub">{g.tc}{g.result ? ` · ${g.result}` : ' · still being played'}{g.reason ? ` · ${g.reason}` : ''} · <a href={'#/game/' + g.id}>open game</a></p>
      <div className="seg" role="group" aria-label="Player">
        <button type="button" aria-pressed={color === 'w'} onClick={() => setColor('w')}>{g.white_name} (white)</button>
        <button type="button" aria-pressed={color === 'b'} onClick={() => setColor('b')}>{g.black_name} (black)</button>
      </div>
      <p className="note">{list.length} moments · {issues.length} with a warning (camera or screen off, left the page, covered camera, second screen){gaps ? ` · ${gaps} gaps of more than 25 s with no pictures` : ''}</p>
      {!m ? <p className="sub">No pictures from this player. They may have been deleted after 30 days.</p> : (
        <>
          <div className="camshots">
            <figure>{m.cam ? <img src={`/api/proctor/snap/${m.cam.id}`} alt="Camera picture" /> : <div className="campreview off">No camera picture</div>}<figcaption>Camera</figcaption></figure>
            <figure>{m.screen ? <img src={`/api/proctor/snap/${m.screen.id}`} alt="Screen picture" /> : <div className="campreview off">No screen picture</div>}<figcaption>Screen</figcaption></figure>
          </div>
          <p className="camwhen"><b>{since(m.at - g.started_at)}</b> into the game · after {m.ply} {m.ply === 1 ? 'move' : 'moves'}
            {m.notes.length ? <span className="pill open">{[...new Set(m.notes)].join(', ')}</span> : null}</p>
          <input type="range" min={0} max={list.length - 1} value={Math.min(i, list.length - 1)} onChange={e => setI(Number(e.target.value))} aria-label="Moment" />
          <div className="row">
            <button type="button" onClick={() => setI(Math.max(0, i - 1))}>◀ Earlier</button>
            <button type="button" onClick={() => setI(Math.min(list.length - 1, i + 1))}>Later ▶</button>
            {nextIssue !== undefined && <button type="button" className="primary" onClick={() => setI(nextIssue)}>Next warning</button>}
          </div>
        </>
      )}
    </section>
  );
}
