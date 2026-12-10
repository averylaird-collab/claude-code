// One WebSocket per tab, shared by every screen: queue state, live games, friend challenges.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ClientMsg, ServerMsg, GameView, ChallengeView, TimeControl, ArenaView } from '../../shared/protocol.ts';

export interface Received { game: GameView; at: number } // `at` = our clock when it arrived, so clocks don't depend on clock sync
interface Live {
  connected: boolean;
  queue: { tc: TimeControl; camera?: boolean; casual?: boolean; band: number; since: number } | null;
  games: Record<string, Received>;
  challenges: ChallengeView[];
  activeGameId: string | null;
  online: Record<number, boolean>; // live presence updates for friends
  arenas: Record<string, { arena: ArenaView; at: number }>; // live arena standings
  error: string | null;
  send(m: ClientMsg): void;
  clearError(): void;
}
const Ctx = createContext<Live | null>(null);
export const useLive = () => useContext(Ctx)!;

export function LiveProvider({ userId, children, onGameStart }: { userId: number; children: ReactNode; onGameStart(id: string): void }) {
  const [connected, setConnected] = useState(false);
  const [queue, setQueue] = useState<Live['queue']>(null);
  const [games, setGames] = useState<Live['games']>({});
  const [challenges, setChallenges] = useState<ChallengeView[]>([]);
  const [activeGameId, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState<Record<number, boolean>>({});
  const [arenas, setArenas] = useState<Live['arenas']>({});
  const ws = useRef<WebSocket | null>(null);
  const startRef = useRef(onGameStart); startRef.current = onGameStart;

  useEffect(() => {
    let stop = false, retry = 0, timer: ReturnType<typeof setTimeout>;
    const open = () => {
      const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.current = s;
      s.onopen = () => { retry = 0; setConnected(true); };
      s.onclose = () => { setConnected(false); if (!stop) timer = setTimeout(open, Math.min(8000, 500 * 2 ** retry++)); };
      s.onmessage = e => {
        const m = JSON.parse(e.data) as ServerMsg;
        if (m.t === 'hello') { setActive(m.activeGameId); setChallenges([]); setQueue(null); }
        else if (m.t === 'queue') setQueue(m.status === 'searching' ? { tc: m.tc, camera: m.camera, casual: m.casual, band: m.band, since: Date.now() - m.waitedMs } : null);
        else if (m.t === 'game') {
          const g = m.game, mine = g.white.id === userId || g.black.id === userId;
          setGames(prev => {
            if (mine && g.status === 'started' && !prev[g.id] && g.moves.length === 0) startRef.current(g.id);
            return { ...prev, [g.id]: { game: g, at: Date.now() } };
          });
          if (mine) setActive(cur => (g.status === 'started' ? g.id : cur === g.id ? null : cur));
        }
        else if (m.t === 'challenge') setChallenges(cs => [...cs.filter(c => c.id !== m.challenge.id), m.challenge]);
        else if (m.t === 'challenge-update') setChallenges(cs => cs.filter(c => c.id !== m.id));
        else if (m.t === 'arena') setArenas(a => ({ ...a, [m.arena.id]: { arena: m.arena, at: Date.now() } }));
        else if (m.t === 'presence') setOnline(o => ({ ...o, [m.userId]: m.online }));
        else if (m.t === 'error') setError(m.message);
      };
    };
    open();
    return () => { stop = true; clearTimeout(timer); ws.current?.close(); };
  }, [userId]);

  // Drop expired challenges from the list.
  useEffect(() => {
    const t = setInterval(() => setChallenges(cs => cs.filter(c => c.expiresAt > Date.now() - 2000)), 5000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { if (!error) return; const t = setTimeout(() => setError(null), 4500); return () => clearTimeout(t); }, [error]);

  const send = (m: ClientMsg) => { if (ws.current?.readyState === 1) ws.current.send(JSON.stringify(m)); else setError('Reconnecting… try again in a moment.'); };
  return <Ctx.Provider value={{ connected, queue, games, challenges, activeGameId, online, arenas, error, send, clearError: () => setError(null) }}>{children}</Ctx.Provider>;
}
