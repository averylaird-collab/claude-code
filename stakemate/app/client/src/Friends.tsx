import { useEffect, useState, type FormEvent } from 'react';
import { TIME_CONTROLS, type TimeControl } from '../../shared/protocol.ts';
import { api, type Me, type Friends } from './api.ts';
import { useLive } from './live.tsx';
import { cameraSupported, useCameraGate } from './proctor.tsx';

/** Incoming and outgoing friend challenges, shown in the lobby and on the Friends page. */
export function Challenges({ me }: { me: Me }) {
  const live = useLive();
  const cam = useCameraGate();
  if (!live.challenges.length) return cam.dialog;
  return (
    <section className="card">
      {cam.dialog}
      <h2>Challenges</h2>
      <ul className="list">
        {live.challenges.map(c => {
          const incoming = c.to.id === me.id, other = incoming ? c.from : c.to;
          return (
            <li key={c.id}>
              <span className="av">{other.name[0].toUpperCase()}</span>
              <span className="who"><b>{incoming ? `${other.name} challenges you` : `Waiting for ${other.name}`}</b><span>{c.tc} · rated{c.camera ? ' · camera-checked' : ''}</span></span>
              {incoming ? (
                <span className="row" style={{ flex: '1 1 100%' }}>
                  <button type="button" className="primary" onClick={() => { const accept = () => live.send({ t: 'challenge-accept', id: c.id }); if (c.camera) cam.gate(accept); else accept(); }}>Accept</button>
                  <button type="button" onClick={() => live.send({ t: 'challenge-decline', id: c.id })}>Decline</button>
                </span>
              ) : <button type="button" onClick={() => live.send({ t: 'challenge-cancel', id: c.id })}>Cancel</button>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function FriendsPage({ me }: { me: Me }) {
  const live = useLive();
  const [data, setData] = useState<Friends | null>(null);
  const [msg, setMsg] = useState('');
  const [tc, setTc] = useState<TimeControl>('5+0');
  const [camera, setCamera] = useState(false);
  const cam = useCameraGate();
  const load = () => api<Friends>('/friends').then(setData).catch(e => setMsg(e.message));
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, []);

  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const input = e.currentTarget.elements.namedItem('username') as HTMLInputElement;
    try {
      const r = await api<{ status: string }>('/friends', { username: input.value });
      setMsg(r.status === 'accepted' ? `You and ${input.value} are now friends.` : `Request sent to ${input.value}.`);
      input.value = ''; load();
    } catch (x) { setMsg((x as Error).message); }
  };
  const act = async (path: string, method = 'POST') => { await api(path, {}, method).catch(() => {}); load(); };

  return (
    <div className="grid">
      <section className="card">
        <h2>Friends</h2>
        <p className="sub">Challenge a friend directly. Games still count for rating and get the same fair-play check.</p>
        <div className="seg" role="group" aria-label="Challenge clock">
          {(Object.keys(TIME_CONTROLS) as TimeControl[]).map(k => <button key={k} type="button" aria-pressed={tc === k} onClick={() => setTc(k)}>{k}</button>)}
        </div>
        <label className="toggle camtoggle">
          <span><b>Camera-checked</b><small>{cameraSupported() ? 'You both keep your webcam on and share your screen. Computer only, 18+.' : 'Needs a computer with a webcam.'}</small></span>
          <button type="button" role="switch" aria-checked={camera} aria-label="Camera-checked challenge" disabled={!cameraSupported()} onClick={() => setCamera(!camera)}><i /></button>
        </label>
        {cam.dialog}
        {!data ? <p className="sub">Loading…</p> : data.friends.length === 0 ? <p className="sub">No friends yet. Add someone by username below.</p> : (
          <ul className="list">
            {data.friends.map(f => ({ ...f, online: live.online[f.id] ?? f.online })).map(f => (
              <li key={f.id}>
                <span className={'av' + (f.online ? ' on' : '')}>{f.name[0].toUpperCase()}</span>
                <span className="who"><a href={'#/u/' + f.name}><b>{f.name}</b></a><span>{f.blitz} blitz · {f.playing ? 'playing now' : f.online ? 'online' : 'offline'}</span></span>
                <button type="button" className="primary" disabled={!f.online || f.playing || !!live.activeGameId} onClick={() => (camera ? cam.gate(() => live.send({ t: 'challenge', to: f.id, tc, camera: true })) : live.send({ t: 'challenge', to: f.id, tc }))}>Challenge {tc}</button>
                <button type="button" className="ghost" aria-label={`Remove ${f.name}`} onClick={() => confirm(`Remove ${f.name} from your friends?`) && act(`/friends/${f.id}`, 'DELETE')}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        <form className="addf" onSubmit={add}>
          <input name="username" placeholder="Friend's username" aria-label="Friend's username" required />
          <button>Add friend</button>
        </form>
        {msg && <p className="note" role="status">{msg}</p>}
      </section>
      <aside style={{ display: 'grid', gap: 22 }}>
        <Challenges me={me} />
        {data && data.incoming.length > 0 && (
          <section className="card">
            <h2>Friend requests</h2>
            <ul className="list">
              {data.incoming.map(f => (
                <li key={f.id}>
                  <span className="av">{f.name[0].toUpperCase()}</span>
                  <span className="who"><b>{f.name}</b></span>
                  <button type="button" className="primary" onClick={() => act(`/friends/${f.id}/accept`)}>Accept</button>
                  <button type="button" onClick={() => act(`/friends/${f.id}`, 'DELETE')}>Ignore</button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {data && data.outgoing.length > 0 && (
          <section className="card">
            <h2>Sent requests</h2>
            <ul className="list">{data.outgoing.map(f => <li key={f.id}><span className="who"><b>{f.name}</b><span>waiting</span></span><button type="button" onClick={() => act(`/friends/${f.id}`, 'DELETE')}>Cancel</button></li>)}</ul>
          </section>
        )}
      </aside>
    </div>
  );
}
