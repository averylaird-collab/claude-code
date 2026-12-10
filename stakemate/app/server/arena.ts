// Arena tournaments, Lichess style: for a set time (30 minutes, say) everyone who joined plays as many games as they can.
// When a game ends you're paired again within seconds. A win is 2 points and a draw 1; after two wins in a row you're
// "on fire" and every win counts double until you stop winning. Whoever has the most points at the end wins.
// Arena games are ordinary rated games (fair-play checked like any other). Guests can't join: they have no rating.
import { randomBytes } from 'node:crypto';
import type { DB } from './db.ts';
import { TIME_CONTROLS, isTimeControl, type ArenaView, type ArenaStanding, type TimeControl } from '../shared/protocol.ts';

export interface ArenaRow { id: string; name: string; tc: TimeControl; starts_at: number; ends_at: number; status: 'created' | 'started' | 'finished'; created_by: number | null }
interface PlayerRow { arena_id: string; user_id: number; score: number; games: number; wins: number; draws: number; losses: number; streak: number; sheet: string; paused: number; joined_at: number }

const PAIR_AFTER_MS = 2500;   // a player who just finished waits this long, so others finishing can be paired with them
const LAST_PAIRING_MS = 20_000; // no new games in the last 20 seconds
const QUICK_DRAW_PLIES = 20;  // a draw in the first 10 moves scores nothing (no agreed quick draws)
const SCHEDULE_TCS: TimeControl[] = ['3+2', '5+0'];

/** What the arena needs from the rest of the server. */
export interface ArenaHost {
  now(): number;
  isOnline(userId: number): boolean;
  busy(userId: number): boolean;                  // in a game against a person (a computer game while waiting is fine)
  start(arena: ArenaRow, whiteId: number, blackId: number): void;
  rating(userId: number, tc: TimeControl): number;
  username(userId: number): string | null;
  banned(userId: number): boolean;
  push(arenaId: string, view: ArenaView, to: number[]): void;
  liveGames(arenaId: string): number;
}

export class Arenas {
  /** Players ready for their next game, per arena: userId -> since when (ms). */
  private ready = new Map<string, Map<number, number>>();
  private lastOpp = new Map<string, number>();   // `${arena}:${user}` -> last opponent
  private lastWhite = new Map<string, boolean>(); // `${arena}:${user}` -> played white last
  private dirty = new Set<string>();
  /** Sockets' users looking at an arena page (they get live standings). */
  private watchers = new Map<string, Set<number>>();

  constructor(private db: DB, private host: ArenaHost, private schedule = process.env.ARENA_SCHEDULE !== 'off') {}

  // ---------- reading ----------
  get(id: string): ArenaRow | null { return (this.db.prepare('SELECT * FROM arenas WHERE id = ?').get(id) as ArenaRow | undefined) ?? null; }
  open(): ArenaRow[] { return this.db.prepare("SELECT * FROM arenas WHERE status != 'finished' ORDER BY starts_at").all() as unknown as ArenaRow[]; }
  recent(n = 5): ArenaRow[] { return this.db.prepare("SELECT * FROM arenas WHERE status = 'finished' ORDER BY ends_at DESC LIMIT ?").all(n) as unknown as ArenaRow[]; }
  private players(id: string): PlayerRow[] {
    return this.db.prepare('SELECT * FROM arena_players WHERE arena_id = ? ORDER BY score DESC, games ASC, joined_at ASC').all(id) as unknown as PlayerRow[];
  }
  private player(id: string, userId: number): PlayerRow | null {
    return (this.db.prepare('SELECT * FROM arena_players WHERE arena_id = ? AND user_id = ?').get(id, userId) as PlayerRow | undefined) ?? null;
  }
  /** The arena a player is taking part in right now (joined, not paused, arena not over), if any. */
  activeFor(userId: number): string | null {
    for (const [id, set] of this.ready) if (set.has(userId)) return id;
    const row = this.db.prepare(`SELECT p.arena_id FROM arena_players p JOIN arenas a ON a.id = p.arena_id
      WHERE p.user_id = ? AND p.paused = 0 AND a.status != 'finished'`).get(userId) as { arena_id: string } | undefined;
    return row?.arena_id ?? null;
  }

  view(id: string, limit = 100): ArenaView | null {
    const a = this.get(id);
    if (!a) return null;
    const rows = this.players(id).filter(p => !this.host.banned(p.user_id));
    const ready = this.ready.get(id);
    const standings: ArenaStanding[] = rows.slice(0, limit).map((p, i) => ({
      rank: i + 1, userId: p.user_id, name: this.host.username(p.user_id) ?? 'deleted', rating: Math.round(this.host.rating(p.user_id, a.tc)),
      score: p.score, games: p.games, wins: p.wins, draws: p.draws, losses: p.losses, fire: p.streak >= 2, sheet: p.sheet,
      active: !p.paused && a.status !== 'finished' && (!!ready?.has(p.user_id) || this.host.busy(p.user_id)),
      paused: !!p.paused,
    }));
    return { id: a.id, name: a.name, tc: a.tc, startsAt: a.starts_at, endsAt: a.ends_at, status: a.status, serverNow: this.host.now(),
      players: rows.length, playing: this.host.liveGames(id), standings };
  }

  // ---------- making arenas ----------
  create(o: { name?: string; tc: TimeControl; startsAt: number; minutes: number; by: number | null }): ArenaRow {
    if (!isTimeControl(o.tc)) throw new Error('bad time control');
    const id = randomBytes(5).toString('base64url');
    const name = o.name || `${TIME_CONTROLS[o.tc].perf === 'blitz' ? 'Blitz' : 'Rapid'} Arena ${o.tc}`;
    this.db.prepare("INSERT INTO arenas (id, name, tc, starts_at, ends_at, status, created_by) VALUES (?, ?, ?, ?, ?, 'created', ?)")
      .run(id, name, o.tc, o.startsAt, o.startsAt + o.minutes * 60_000, o.by);
    return this.get(id)!;
  }
  /** With nothing on or coming up, schedule the next arena: every hour on the hour, 30 minutes long. */
  ensureScheduled(now = this.host.now()) {
    if (!this.schedule || this.open().length) return;
    const next = Math.ceil((now + 60_000) / 3_600_000) * 3_600_000;
    this.create({ tc: SCHEDULE_TCS[Math.floor(next / 3_600_000) % SCHEDULE_TCS.length], startsAt: next, minutes: 30, by: null, name: undefined });
  }

  // ---------- players ----------
  join(userId: number, id: string): string | null {
    const a = this.get(id);
    if (!a || a.status === 'finished') return 'That arena has finished.';
    if (this.host.now() > a.ends_at - LAST_PAIRING_MS) return 'That arena is about to end.';
    // One arena at a time: joining this one pauses any other.
    for (const other of this.open()) if (other.id !== id) this.pause(userId, other.id);
    this.db.prepare(`INSERT INTO arena_players (arena_id, user_id, joined_at) VALUES (?, ?, ?)
      ON CONFLICT(arena_id, user_id) DO UPDATE SET paused = 0`).run(id, userId, this.host.now());
    if (a.status === 'started') this.readyUp(id, userId);
    this.dirty.add(id);
    return null;
  }
  pause(userId: number, id: string) {
    if (!this.player(id, userId)) return;
    this.db.prepare('UPDATE arena_players SET paused = 1 WHERE arena_id = ? AND user_id = ?').run(id, userId);
    this.ready.get(id)?.delete(userId);
    this.dirty.add(id);
  }
  /** Left the site, or went to play something else: stop pairing them, but keep their place (they can come back). */
  stepAway(userId: number) {
    for (const [id, set] of this.ready) if (set.delete(userId)) this.dirty.add(id);
  }
  /** Came back to the site: ready again for an arena they're in and haven't paused. */
  comeBack(userId: number) {
    const id = this.activeFor(userId);
    const a = id ? this.get(id) : null;
    if (a?.status === 'started' && !this.host.busy(userId)) this.readyUp(a.id, userId);
  }
  private readyUp(id: string, userId: number, at = this.host.now()) {
    const m = this.ready.get(id) ?? new Map<number, number>();
    m.set(userId, at); this.ready.set(id, m); this.dirty.add(id);
  }
  watch(userId: number, id: string, on: boolean) {
    const s = this.watchers.get(id) ?? new Set<number>();
    if (on) s.add(userId); else s.delete(userId);
    this.watchers.set(id, s);
    if (on) { const v = this.view(id); if (v) this.host.push(id, v, [userId]); }
  }

  // ---------- results ----------
  /** An arena game ended: score it and put both players back in line (or pause one who never moved). */
  gameOver(id: string, g: { whiteId: number; blackId: number; result: string; plies: number; abortedBy?: number }) {
    const a = this.get(id);
    if (!a) return;
    if (g.result === 'aborted') {
      // Whoever didn't start the game is paused; the other goes straight back in line.
      for (const u of [g.whiteId, g.blackId]) {
        if (u === g.abortedBy) this.pause(u, id);
        else if (a.status === 'started' && this.host.isOnline(u)) this.readyUp(id, u);
      }
      return;
    }
    const sides = [[g.whiteId, g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5], [g.blackId, g.result === '0-1' ? 1 : g.result === '1-0' ? 0 : 0.5]] as const;
    const upd = this.db.prepare(`UPDATE arena_players SET score = score + ?, games = games + 1, wins = wins + ?, draws = draws + ?, losses = losses + ?,
      streak = ?, sheet = sheet || ? WHERE arena_id = ? AND user_id = ?`);
    for (const [u, s] of sides) {
      const p = this.player(id, u);
      if (!p) continue;
      const onFire = p.streak >= 2;
      let pts = s === 1 ? 2 : s === 0.5 ? (g.plies < QUICK_DRAW_PLIES ? 0 : 1) : 0;
      if (onFire) pts *= 2;
      const streak = s === 1 ? p.streak + 1 : 0;
      upd.run(pts, s === 1 ? 1 : 0, s === 0.5 ? 1 : 0, s === 0 ? 1 : 0, streak, String(pts), id, u);
      if (a.status === 'started' && !p.paused && this.host.isOnline(u)) this.readyUp(id, u);
    }
    this.dirty.add(id);
  }

  // ---------- the clock ----------
  /** Called every second: start and end arenas, pair ready players, send fresh standings. */
  tick() {
    const now = this.host.now();
    this.ensureScheduled(now);
    for (const a of this.open()) {
      if (a.status === 'created' && now >= a.starts_at) {
        this.db.prepare("UPDATE arenas SET status = 'started' WHERE id = ?").run(a.id); a.status = 'started';
        for (const p of this.players(a.id)) if (!p.paused && this.host.isOnline(p.user_id) && !this.host.busy(p.user_id)) this.readyUp(a.id, p.user_id, now - PAIR_AFTER_MS);
        this.dirty.add(a.id);
      }
      if (a.status === 'started' && now >= a.ends_at && this.host.liveGames(a.id) === 0) {
        this.db.prepare("UPDATE arenas SET status = 'finished' WHERE id = ?").run(a.id); a.status = 'finished';
        this.ready.delete(a.id); this.dirty.add(a.id);
      }
      if (a.status === 'started' && now < a.ends_at - LAST_PAIRING_MS) this.pair(a, now);
    }
    for (const id of this.dirty) {
      const v = this.view(id);
      if (!v) continue;
      const to = new Set([...(this.watchers.get(id) ?? []), ...v.standings.map(s => s.userId)]);
      this.host.push(id, v, [...to]);
    }
    this.dirty.clear();
  }

  /** Pair the players waiting in an arena: neighbours in the standings, avoiding an immediate rematch when there's a choice. */
  private pair(a: ArenaRow, now: number) {
    const set = this.ready.get(a.id);
    if (!set || set.size < 2) return;
    for (const u of [...set.keys()]) if (!this.host.isOnline(u) || this.host.banned(u)) set.delete(u);
    const rank = new Map(this.players(a.id).map((p, i) => [p.user_id, i]));
    const pool = [...set.entries()].filter(([u, since]) => now - since >= PAIR_AFTER_MS && !this.host.busy(u)).map(([u]) => u)
      .sort((x, y) => (rank.get(x) ?? 0) - (rank.get(y) ?? 0));
    while (pool.length >= 2) {
      const first = pool.shift()!;
      let pick = 0, best = Infinity;
      for (let i = 0; i < pool.length; i++) {
        const cost = Math.abs((rank.get(pool[i]) ?? 0) - (rank.get(first) ?? 0)) + (this.lastOpp.get(`${a.id}:${first}`) === pool[i] ? 1000 : 0);
        if (cost < best) { best = cost; pick = i; }
      }
      // With only the same two players left, a rematch is fine; otherwise wait for someone new.
      const other = pool.splice(pick, 1)[0];
      if (best >= 1000 && pool.length > 0) { pool.unshift(other); continue; }
      set.delete(first); set.delete(other);
      this.lastOpp.set(`${a.id}:${first}`, other); this.lastOpp.set(`${a.id}:${other}`, first);
      // Colours: whoever had White last gets Black.
      const firstWhite = this.lastWhite.get(`${a.id}:${first}`) === true ? false : this.lastWhite.get(`${a.id}:${other}`) === true ? true : Math.random() < 0.5;
      const [w, b] = firstWhite ? [first, other] : [other, first];
      this.lastWhite.set(`${a.id}:${w}`, true); this.lastWhite.set(`${a.id}:${b}`, false);
      this.host.start(a, w, b);
      this.dirty.add(a.id);
    }
  }
}
