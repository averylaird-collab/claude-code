// Connects players, the matchmaking queue, live games, ratings, challenges and fair-play analysis.
import { randomBytes } from 'node:crypto';
import type { WebSocket } from 'ws';
import { LiveGame, realTimers, type Timers } from './game.ts';
import { MatchQueue, bandFor } from './matchmaking.ts';
import { Bot, LEVELS } from './bot.ts';
import { update, matchRating, PROVISIONAL_RD } from './glicko.ts';
import type { Store, User } from './store.ts';
import { Engine, analyseGame, enginePath, screen } from './analysis.ts';
import { TIME_CONTROLS, BOT_LEVELS, isTimeControl, type ChallengeView, type ClientMsg, type Color, type ServerMsg, type TimeControl } from '../shared/protocol.ts';

const CHALLENGE_MS = 60_000;

interface Challenge extends ChallengeView { timer: NodeJS.Timeout }

const BOT_IDLE_MS = 2 * 60 * 60_000; // untimed computer games untouched this long are closed
const PATTERN_MIN_MOVES = 40; // need at least this many judged moves across games before a pattern can flag

export class Hub {
  readonly queue = new MatchQueue();
  readonly games = new Map<string, LiveGame>();        // live games
  private sockets = new Map<number, Set<WebSocket>>(); // userId -> open sockets
  private watchers = new Map<string, Set<WebSocket>>(); // gameId -> sockets watching
  private challenges = new Map<string, Challenge>();
  private analysisQueue: string[] = [];
  private bot = new Bot();
  private thinking = new Set<string>(); // computer games where the computer is choosing a move
  private engine: Engine | null = null;
  private analysing = false;
  private pairTimer: NodeJS.Timeout;

  constructor(readonly store: Store, private t: Timers = realTimers) {
    this.pairTimer = setInterval(() => this.pairTick(), 1000);
    const pending = store.db.prepare("SELECT id FROM games WHERE analysis_status = 'pending' ORDER BY ended_at").all() as { id: string }[];
    this.analysisQueue.push(...pending.map(r => r.id));
    this.runAnalysis();
  }
  private closed = false;
  /** Stop pairing, let any running analysis finish its current game, then stop the engine. */
  async close() {
    this.closed = true; clearInterval(this.pairTimer); this.analysisQueue.length = 0;
    for (const c of this.challenges.values()) clearTimeout(c.timer);
    for (const g of this.games.values()) g.dispose();
    await this.analysisIdle(); this.engine?.quit(); this.bot.quit();
  }

  // ---------- connections ----------
  connect(user: User, ws: WebSocket) {
    const set = this.sockets.get(user.id) ?? new Set();
    const wasOnline = set.size > 0;
    set.add(ws); this.sockets.set(user.id, set);
    if (!wasOnline) this.presence(user.id, true);
    const active = this.activeGame(user.id);
    this.send(ws, { t: 'hello', userId: user.id, activeGameId: active?.id ?? null });
    if (active) { this.watch(ws, active.id); this.send(ws, { t: 'game', game: active.view() }); }
    const q = this.queue.get(user.id);
    if (q) this.send(ws, { t: 'queue', status: 'searching', tc: q.tc, band: bandFor(this.t.now() - q.joinedAt), waitedMs: this.t.now() - q.joinedAt });
    for (const c of this.challenges.values()) if (c.to.id === user.id || c.from.id === user.id) this.send(ws, { t: 'challenge', challenge: this.cview(c) });

    ws.on('message', raw => {
      if (this.closed) return;
      let msg: ClientMsg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      const fresh = this.store.userById(user.id);
      if (!fresh) return ws.close();
      const err = this.handle(fresh, ws, msg);
      if (err) this.send(ws, { t: 'error', message: err });
    });
    ws.on('close', () => {
      if (this.closed) return;
      set.delete(ws);
      for (const w of this.watchers.values()) w.delete(ws);
      if (set.size === 0) {
        this.sockets.delete(user.id);
        this.queue.leave(user.id); // leaving the site leaves the queue; live games keep their clocks running
        this.presence(user.id, false);
      }
    });
  }
  /** Counts for the lobby: players online, games being played, players searching. */
  stats() {
    let playing = 0; for (const g of this.games.values()) if (g.status === 'started') playing++;
    return { online: this.sockets.size, playing, searching: this.queue.all().length };
  }
  /** An account is being deleted: resign or abort its live game, leave the queue, cancel challenges, close its connections. */
  removeUser(userId: number) {
    const g = this.activeGame(userId);
    if (g) { if (g.resign(userId)) g.abandon(); }
    this.queue.leave(userId);
    for (const c of [...this.challenges.values()]) if (c.from.id === userId || c.to.id === userId) this.closeChallenge(c, 'cancelled');
    for (const ws of this.sockets.get(userId) ?? []) ws.close(4001, 'account deleted');
  }
  isOnline(userId: number) { return (this.sockets.get(userId)?.size ?? 0) > 0; }
  activeGame(userId: number) { for (const g of this.games.values()) if (g.status === 'started' && g.hasPlayer(userId)) return g; return null; }

  private send(ws: WebSocket, msg: ServerMsg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
  private toUser(userId: number, msg: ServerMsg) { for (const ws of this.sockets.get(userId) ?? []) this.send(ws, msg); }
  private presence(userId: number, online: boolean) { for (const f of this.store.friendIds(userId)) this.toUser(f, { t: 'presence', userId, online }); }
  private watch(ws: WebSocket, gameId: string) { const s = this.watchers.get(gameId) ?? new Set(); s.add(ws); this.watchers.set(gameId, s); }

  handle(user: User, ws: WebSocket, m: ClientMsg): string | null {
    switch (m.t) {
      case 'queue': return this.joinQueue(user, m.tc);
      case 'bot': return this.startBotGame(user, m.level, m.tc, m.color);
      case 'unqueue': this.queue.leave(user.id); this.toUser(user.id, { t: 'queue', status: 'idle' }); return null;
      case 'move': case 'resign': case 'draw': case 'abort': {
        const g = this.games.get(m.gameId);
        if (!g) return 'That game has ended.';
        if (m.t === 'draw' && g.bot) return "The computer doesn't take draws. Play on, or resign.";
        return m.t === 'move' ? g.move(user.id, m.uci) : m.t === 'resign' ? g.resign(user.id) : m.t === 'draw' ? g.draw(user.id) : g.abort(user.id);
      }
      case 'watch': { const g = this.games.get(m.gameId); if (g) { this.watch(ws, g.id); this.send(ws, { t: 'game', game: g.view() }); } return null; }
      case 'challenge': return this.challenge(user, m.to, m.tc);
      case 'challenge-accept': return this.acceptChallenge(user, m.id);
      case 'challenge-decline': case 'challenge-cancel': {
        const c = this.challenges.get(m.id);
        if (!c || (c.to.id !== user.id && c.from.id !== user.id)) return null;
        this.closeChallenge(c, m.t === 'challenge-decline' ? 'declined' : 'cancelled');
        return null;
      }
    }
    return 'Unknown request.';
  }

  // ---------- matchmaking ----------
  private joinQueue(user: User, tc: TimeControl): string | null {
    if (!isTimeControl(tc)) return 'Pick a time control.';
    if (user.banned) return 'This account is suspended.';
    if (this.activeGame(user.id)) return 'Finish your current game first.';
    const r = this.store.rating(user.id, TIME_CONTROLS[tc].perf);
    this.queue.join({ userId: user.id, tc, rating: matchRating(r.rating, r.peak), joinedAt: this.t.now() });
    this.toUser(user.id, { t: 'queue', status: 'searching', tc, band: bandFor(0), waitedMs: 0 });
    this.pairTick();
    return null;
  }
  pairTick() {
    const now = this.t.now();
    for (const g of this.games.values()) if (g.untimed && g.status === 'started' && now - g.lastMoveAt > BOT_IDLE_MS) g.abandon();
    for (const [a, b] of this.queue.pairs(now)) {
      const [w, bl] = Math.random() < 0.5 ? [a, b] : [b, a];
      this.startGame(a.tc, w.userId, bl.userId, 'queue');
    }
    for (const e of this.queue.all()) this.toUser(e.userId, { t: 'queue', status: 'searching', tc: e.tc, band: bandFor(now - e.joinedAt), waitedMs: now - e.joinedAt });
  }

  // ---------- friend challenges ----------
  private cview(c: Challenge): ChallengeView { return { id: c.id, from: c.from, to: c.to, tc: c.tc, expiresAt: c.expiresAt }; }
  private challenge(user: User, to: number, tc: TimeControl): string | null {
    if (!isTimeControl(tc)) return 'Pick a time control.';
    if (user.banned) return 'This account is suspended.';
    const target = this.store.userById(to);
    if (!target || !this.store.areFriends(user.id, to)) return 'You can only challenge friends.';
    if (!this.isOnline(to)) return `${target.username} is offline.`;
    if (this.activeGame(user.id)) return 'Finish your current game first.';
    if ([...this.challenges.values()].some(c => c.from.id === user.id && c.to.id === to)) return 'You already challenged them.';
    const id = randomBytes(6).toString('base64url');
    const c: Challenge = { id, from: { id: user.id, name: user.username }, to: { id: to, name: target.username }, tc, expiresAt: this.t.now() + CHALLENGE_MS,
      timer: setTimeout(() => this.closeChallenge(c, 'expired'), CHALLENGE_MS) };
    this.challenges.set(id, c);
    const v = this.cview(c);
    this.toUser(to, { t: 'challenge', challenge: v }); this.toUser(user.id, { t: 'challenge', challenge: v });
    return null;
  }
  private closeChallenge(c: Challenge, status: 'accepted' | 'declined' | 'cancelled' | 'expired') {
    if (!this.challenges.delete(c.id)) return;
    clearTimeout(c.timer);
    for (const u of [c.from.id, c.to.id]) this.toUser(u, { t: 'challenge-update', id: c.id, status });
  }
  private acceptChallenge(user: User, id: string): string | null {
    const c = this.challenges.get(id);
    if (!c || c.to.id !== user.id) return 'That challenge is no longer open.';
    if (user.banned) return 'This account is suspended.';
    if (this.activeGame(user.id) || this.activeGame(c.from.id)) return 'One of you is already in a game.';
    if (!this.isOnline(c.from.id)) { this.closeChallenge(c, 'expired'); return `${c.from.name} went offline.`; }
    this.closeChallenge(c, 'accepted');
    this.queue.leave(user.id); this.queue.leave(c.from.id);
    const [w, b] = Math.random() < 0.5 ? [c.from.id, user.id] : [user.id, c.from.id];
    this.startGame(c.tc, w, b, 'friend');
    return null;
  }

  // ---------- games ----------
  startGame(tc: TimeControl, whiteId: number, blackId: number, source: 'queue' | 'friend') {
    const perf = TIME_CONTROLS[tc].perf;
    const seat = (id: number) => { const u = this.store.userById(id)!, r = this.store.rating(id, perf); return { id, name: u.username, rating: Math.round(r.rating), provisional: r.rd >= PROVISIONAL_RD }; };
    const g = new LiveGame(tc, seat(whiteId), seat(blackId), source, game => this.broadcast(game), game => this.finish(game), this.t);
    this.games.set(g.id, g);
    for (const uid of [whiteId, blackId]) {
      this.toUser(uid, { t: 'queue', status: 'idle' });
      for (const ws of this.sockets.get(uid) ?? []) this.watch(ws, g.id);
    }
    this.broadcast(g);
    return g;
  }
  private broadcast(g: LiveGame) { const v = g.view(); for (const ws of this.watchers.get(g.id) ?? []) this.send(ws, { t: 'game', game: v }); }

  // ---------- games against the computer ----------
  private startBotGame(user: User, level: unknown, tc: unknown, color: unknown): string | null {
    if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > BOT_LEVELS) return 'Pick a level from 1 to 10.';
    if (tc !== 'none' && !isTimeControl(tc)) return 'Pick a clock.';
    if (color !== 'w' && color !== 'b' && color !== 'random') return 'Pick a color.';
    if (this.activeGame(user.id)) return 'Finish your current game first.';
    this.queue.leave(user.id);
    const mine: Color = color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : color;
    const me = { id: user.id, name: user.username, rating: Math.round(this.store.rating(user.id, tc === 'none' ? 'rapid' : TIME_CONTROLS[tc].perf).rating), provisional: false };
    const cpu = { id: 0, name: `Stockfish level ${level}`, rating: 0, provisional: false };
    const [w, b] = mine === 'w' ? [me, cpu] : [cpu, me];
    const g = new LiveGame(tc, w, b, 'bot', game => { this.broadcast(game); this.botTurn(game); }, game => this.finish(game), this.t);
    g.bot = { level, color: mine === 'w' ? 'b' : 'w' };
    this.games.set(g.id, g);
    this.toUser(user.id, { t: 'queue', status: 'idle' });
    for (const ws of this.sockets.get(user.id) ?? []) this.watch(ws, g.id);
    this.broadcast(g);
    this.botTurn(g);
    return null;
  }
  /** If it's the computer's turn, think (with a short natural pause) and play. */
  private async botTurn(g: LiveGame) {
    if (!g.bot || g.status !== 'started' || g.turn !== g.bot.color || this.thinking.has(g.id) || this.closed) return;
    this.thinking.add(g.id);
    const ply = g.moves.length, started = Date.now();
    try {
      const uci = await this.bot.move(g.moves, g.bot.level);
      const wait = LEVELS[g.bot.level - 1].minDelay - (Date.now() - started);
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      if (uci && !this.closed && g.status === 'started' && g.moves.length === ply) {
        const err = g.move(0, uci);
        if (err) console.error('Computer move refused:', uci, err);
      }
    } finally { this.thinking.delete(g.id); }
  }

  /** Called once when a game ends: update ratings, save the game, queue it for fair-play analysis. */
  private finish(g: LiveGame) {
    if (g.source === 'bot') { setTimeout(() => { this.games.delete(g.id); this.watchers.delete(g.id); }, 60_000).unref(); return; }
    const perf = g.tc.perf, aborted = g.result === 'aborted';
    let diff = { w: 0, b: 0 };
    if (!aborted) {
      const rw = this.store.rating(g.white.id, perf), rb = this.store.rating(g.black.id, perf);
      const sw = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
      const nw = update(rw, rb, sw), nb = update(rb, rw, 1 - sw);
      this.store.saveRating(g.white.id, perf, nw, rw.games + 1, Math.max(rw.peak, nw.rating));
      this.store.saveRating(g.black.id, perf, nb, rb.games + 1, Math.max(rb.peak, nb.rating));
      diff = { w: Math.round(nw.rating) - Math.round(rw.rating), b: Math.round(nb.rating) - Math.round(rb.rating) };
    }
    g.ratingDiff = diff;
    this.store.db.prepare(`INSERT INTO games (id, white_id, black_id, tc, perf, rated, source, moves, result, reason, white_rating, black_rating,
        white_diff, black_diff, started_at, ended_at, analysis_status) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(g.id, g.white.id, g.black.id, g.tcKey, perf, g.source, g.moves.join(' '), g.result!, g.reason!, g.white.rating, g.black.rating,
        diff.w, diff.b, g.startedAt, this.t.now(), aborted ? 'skipped' : 'pending');
    setTimeout(() => { this.games.delete(g.id); this.watchers.delete(g.id); }, 60_000).unref();
    if (!aborted) { this.analysisQueue.push(g.id); this.runAnalysis(); }
  }

  // ---------- fair-play analysis ----------
  private async runAnalysis() {
    if (this.closed || this.analysing || !this.analysisQueue.length) return;
    this.analysing = true;
    let current: string | null = null;
    try {
      if (!this.engine) {
        const path = enginePath();
        if (!path) { console.warn('Stockfish not found: fair-play analysis is paused. Set STOCKFISH_PATH.'); return; }
        this.engine = new Engine(path); await this.engine.init();
      }
      while (this.analysisQueue.length && !this.closed) {
        const id = this.analysisQueue.shift()!; current = id;
        const row = this.store.db.prepare('SELECT * FROM games WHERE id = ?').get(id) as { moves: string; white_id: number; black_id: number; white_rating: number; black_rating: number } | undefined;
        if (!row) continue;
        const moves = row.moves ? row.moves.split(' ') : [];
        const stats = await analyseGame(this.engine, moves);
        const ins = this.store.db.prepare(`INSERT OR REPLACE INTO analysis (game_id, color, user_id, moves_analyzed, acpl, top1_rate, flagged, flag_reason, review_status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const [c, uid, rating] of [['w', row.white_id, row.white_rating], ['b', row.black_id, row.black_rating]] as const) {
          const s = stats[c];
          ins.run(id, c, uid, s.movesAnalyzed, s.acpl, s.top1Rate, 0, '', 'none');
          // Judge this game, and also the player's pattern over recent games: short wins give too few moves to judge alone.
          let v = screen(s, rating);
          if (!v.flagged) {
            const agg = this.recentPattern(uid);
            if (agg.movesAnalyzed >= PATTERN_MIN_MOVES) { const p = screen(agg, rating); if (p.flagged) v = { flagged: true, reason: `Pattern over last ${agg.games} games: ${p.reason}` }; }
          }
          if (v.flagged) this.store.db.prepare("UPDATE analysis SET flagged = 1, flag_reason = ?, review_status = 'open' WHERE game_id = ? AND color = ?").run(v.reason, id, c);
        }
        this.store.db.prepare("UPDATE games SET analysis_status = 'done' WHERE id = ?").run(id);
      }
    } catch (e) {
      // Keep the game queued, restart the engine and try again in a minute. Nothing is lost: unfinished games stay 'pending'.
      console.error('Fair-play analysis failed; retrying in 60 s.', (e as Error).message);
      if (current) this.analysisQueue.unshift(current);
      this.engine?.quit(); this.engine = null;
      if (!this.closed) setTimeout(() => this.runAnalysis(), 60_000).unref();
    } finally { this.analysing = false; }
  }
  /** A player's last 20 analysed games combined, weighted by moves analysed. */
  private recentPattern(userId: number) {
    const r = this.store.db.prepare(`SELECT COUNT(*) AS games, COALESCE(SUM(moves_analyzed), 0) AS m,
        SUM(acpl * moves_analyzed) / NULLIF(SUM(moves_analyzed), 0) AS acpl, SUM(top1_rate * moves_analyzed) / NULLIF(SUM(moves_analyzed), 0) AS top1
      FROM (SELECT a.* FROM analysis a JOIN games g ON g.id = a.game_id WHERE a.user_id = ? ORDER BY g.ended_at DESC LIMIT 20)`).get(userId) as { games: number; m: number; acpl: number | null; top1: number | null };
    return { games: r.games, movesAnalyzed: r.m, acpl: r.acpl ?? 999, top1Rate: r.top1 ?? 0 };
  }
  /** Resolves once the analysis queue is empty (used by tests). */
  async analysisIdle() { while (this.analysing || this.analysisQueue.length) await new Promise(r => setTimeout(r, 50)); }
}
