// Connects players, the matchmaking queue, live games, ratings, challenges and fair-play analysis.
import { randomBytes } from 'node:crypto';
import type { WebSocket } from 'ws';
import { LiveGame, realTimers, type Timers } from './game.ts';
import { MatchQueue, bandFor } from './matchmaking.ts';
import { Arenas, type ArenaRow } from './arena.ts';
import { Bot, LEVELS } from './bot.ts';
import { update, matchRating, PROVISIONAL_RD } from './glicko.ts';
import type { Store, User } from './store.ts';
import { Engine, analyseGame, enginePath, positions, screen } from './analysis.ts';
import { buildReview } from './review.ts';
import { EMPTY, addEvidence, judge, scores, timing } from './fairplay.ts';
import { TIME_CONTROLS, BOT_LEVELS, isTimeControl, type ChallengeView, type ClientMsg, type Color, type ServerMsg, type SnapKind, type TimeControl } from '../shared/protocol.ts';

const CHALLENGE_MS = 60_000;

interface Challenge extends ChallengeView { timer: NodeJS.Timeout }

const BOT_IDLE_MS = 2 * 60 * 60_000; // untimed computer games untouched this long are closed
const RATED_PER_PAIR_PER_DAY = 3; // further games between the same two players that day are casual (stops rating farming)
const ABORT_LIMIT = 3, ABORT_WINDOW_MS = 60 * 60_000, ABORT_COOLDOWN_MS = 10 * 60_000; // repeated aborts pause matchmaking
const DAY_MS = 24 * 60 * 60_000;
const NEW_PLAYER_GAMES = 10, NEW_PLAYER_FLOOR = 1900; // see runAnalysis
const round2 = (x: number) => Math.round(x * 100) / 100;
const SNAP_MIN_GAP_MS = 2000; // at most one camera or screen picture per player every 2 seconds
const snapBudget = () => (Number(process.env.PROCTOR_MAX_MB) || 200) * 1024 * 1024; // camera pictures kept on disk, at most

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
  /** Recent aborts per player (in memory), to stop aborting until a weaker opponent comes along. */
  private aborts = new Map<number, number[]>();
  private pairTimer: NodeJS.Timeout;
  private pruneTimer: NodeJS.Timeout;
  private snapAt = new Map<string, number>(); // `${userId}:${kind}` -> last picture time

  readonly arenas: Arenas;
  constructor(readonly store: Store, private t: Timers = realTimers) {
    this.arenas = new Arenas(store.db, {
      now: () => this.t.now(),
      isOnline: id => this.isOnline(id),
      busy: id => { const g = this.activeGame(id); return !!g && !g.bot; },
      start: (a, w, b) => this.startArenaGame(a, w, b),
      rating: (id, tc) => this.store.rating(id, TIME_CONTROLS[tc].perf).rating,
      username: id => this.store.userById(id)?.username ?? null,
      banned: id => !!this.store.userById(id)?.banned,
      push: (_id, view, to) => { for (const u of to) this.toUser(u, { t: 'arena', arena: view }); },
      liveGames: id => { let n = 0; for (const g of this.games.values()) if (g.arena?.id === id && g.status === 'started') n++; return n; },
    });
    this.pairTimer = setInterval(() => this.pairTick(), 1000);
    this.pruneTimer = setInterval(() => { this.store.pruneSnaps(this.t.now(), snapBudget()); this.store.pruneGuests(this.t.now()); }, 60 * 60_000);
    this.pruneTimer.unref();
    this.store.pruneSnaps(this.t.now(), snapBudget());
    const pending = store.db.prepare("SELECT id FROM games WHERE analysis_status = 'pending' ORDER BY ended_at").all() as { id: string }[];
    this.analysisQueue.push(...pending.map(r => r.id));
    // Games analysed before game review existed get a review too (the most recent first, a month back at most).
    const unreviewed = store.db.prepare("SELECT id FROM games WHERE analysis_status = 'done' AND review IS NULL AND ended_at > ? ORDER BY ended_at DESC LIMIT 300")
      .all(this.t.now() - 30 * 86_400_000) as { id: string }[];
    this.analysisQueue.push(...unreviewed.map(r => r.id));
    this.runAnalysis();
  }
  private closed = false;
  /** Stop pairing, let any running analysis finish its current game, then stop the engine. */
  async close() {
    this.closed = true; clearInterval(this.pairTimer); clearInterval(this.pruneTimer); this.analysisQueue.length = 0;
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
    if (q) this.send(ws, { t: 'queue', status: 'searching', tc: q.tc, camera: q.camera, casual: q.casual, band: bandFor(this.t.now() - q.joinedAt), waitedMs: this.t.now() - q.joinedAt });
    for (const c of this.challenges.values()) if (c.to.id === user.id || c.from.id === user.id) this.send(ws, { t: 'challenge', challenge: this.cview(c) });
    if (!wasOnline) this.arenas.comeBack(user.id);

    // A bad frame (too large, malformed) closes just this connection instead of crashing the server.
    ws.on('error', () => ws.terminate());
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
        this.arenas.stepAway(user.id); // and stops arena pairings until they're back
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
    this.queue.leave(userId); this.arenas.stepAway(userId);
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
      case 'queue': return this.joinQueue(user, m.tc, m.camera === true, m.casual === true);
      case 'bot': return this.startBotGame(user, m.level, m.tc, m.color, m.keepQueue === true);
      case 'unqueue': this.queue.leave(user.id); this.toUser(user.id, { t: 'queue', status: 'idle' }); return null;
      case 'move': case 'resign': case 'draw': case 'abort': {
        const g = this.games.get(m.gameId);
        if (!g) return 'That game has ended.';
        if (m.t === 'draw' && g.bot) return "The computer doesn't take draws. Play on, or resign.";
        return m.t === 'move' ? g.move(user.id, m.uci) : m.t === 'resign' ? g.resign(user.id) : m.t === 'draw' ? g.draw(user.id) : g.abort(user.id);
      }
      case 'blur': { this.games.get(m.gameId)?.blur(user.id); return null; }
      case 'watch': { const g = this.games.get(m.gameId); if (g) { this.watch(ws, g.id); this.send(ws, { t: 'game', game: g.view() }); } return null; }
      case 'challenge': return this.challenge(user, m.to, m.tc, m.camera === true);
      case 'challenge-accept': return this.acceptChallenge(user, m.id);
      case 'arena-join': {
        if (typeof m.id !== 'string') return null;
        if (user.is_guest) return 'Create a free account to play in arenas.';
        if (user.banned) return 'This account is suspended.';
        this.queue.leave(user.id); this.toUser(user.id, { t: 'queue', status: 'idle' });
        return this.arenas.join(user.id, m.id);
      }
      case 'arena-pause': if (typeof m.id === 'string') this.arenas.pause(user.id, m.id); return null;
      case 'arena-watch': if (typeof m.id === 'string') this.arenas.watch(user.id, m.id, m.on !== false); return null;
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
  private joinQueue(user: User, tc: TimeControl, camera = false, casual = false): string | null {
    if (!isTimeControl(tc)) return 'Pick a time control.';
    if (user.is_guest) { if (camera) return 'Create a free account to play camera-checked matches.'; casual = true; }
    if (camera && casual) return 'Camera-checked matches are always rated.';
    if (camera && !this.store.cameraConsent(user.id)) return 'Finish the camera check first.';
    if (user.banned) return 'This account is suspended.';
    if (this.activeGame(user.id)) return 'Finish your current game first.';
    const wait = this.abortCooldown(user.id);
    if (wait > 0) return `You aborted several games in a row. You can look for a new game in ${Math.ceil(wait / 60_000)} min.`;
    const inArena = this.arenas.activeFor(user.id);
    if (inArena) this.arenas.pause(user.id, inArena); // one thing at a time: looking for a game pauses the arena
    const r = this.store.rating(user.id, TIME_CONTROLS[tc].perf);
    this.queue.join({ userId: user.id, tc, rating: matchRating(r.rating, r.peak), joinedAt: this.t.now(), camera, casual });
    this.toUser(user.id, { t: 'queue', status: 'searching', tc, camera, casual, band: bandFor(0), waitedMs: 0 });
    this.pairTick();
    return null;
  }
  pairTick() {
    const now = this.t.now();
    for (const g of this.games.values()) {
      if (g.untimed && g.status === 'started' && now - g.lastMoveAt > BOT_IDLE_MS) g.abandon();
      g.checkCamera();
    }
    for (const [a, b] of this.queue.pairs(now)) {
      // A computer game played while waiting ends when the real match is found.
      for (const e of [a, b]) { const busy = this.activeGame(e.userId); if (busy?.bot) busy.abandon(); }
      const [w, bl] = Math.random() < 0.5 ? [a, b] : [b, a];
      this.startGame(a.tc, w.userId, bl.userId, 'queue', !!a.camera, !!a.casual);
    }
    this.arenas.tick();
    for (const e of this.queue.all()) this.toUser(e.userId, { t: 'queue', status: 'searching', tc: e.tc, camera: e.camera, casual: e.casual, band: bandFor(now - e.joinedAt), waitedMs: now - e.joinedAt });
  }

  // ---------- friend challenges ----------
  private cview(c: Challenge): ChallengeView { return { id: c.id, from: c.from, to: c.to, tc: c.tc, camera: c.camera, expiresAt: c.expiresAt }; }
  private challenge(user: User, to: number, tc: TimeControl, camera = false): string | null {
    if (!isTimeControl(tc)) return 'Pick a time control.';
    if (user.is_guest) return 'Create a free account to challenge friends.';
    if (camera && !this.store.cameraConsent(user.id)) return 'Finish the camera check first.';
    if (user.banned) return 'This account is suspended.';
    const target = this.store.userById(to);
    if (!target || !this.store.areFriends(user.id, to)) return 'You can only challenge friends.';
    if (!this.isOnline(to)) return `${target.username} is offline.`;
    if (this.activeGame(user.id)) return 'Finish your current game first.';
    if ([...this.challenges.values()].some(c => c.from.id === user.id && c.to.id === to)) return 'You already challenged them.';
    const id = randomBytes(6).toString('base64url');
    const c: Challenge = { id, from: { id: user.id, name: user.username }, to: { id: to, name: target.username }, tc, camera, expiresAt: this.t.now() + CHALLENGE_MS,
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
    if (user.is_guest) return 'Create a free account to play friends.';
    if (user.banned) return 'This account is suspended.';
    if (c.camera && !this.store.cameraConsent(user.id)) return 'Finish the camera check first.';
    if (this.activeGame(user.id) || this.activeGame(c.from.id)) return 'One of you is already in a game.';
    if (!this.isOnline(c.from.id)) { this.closeChallenge(c, 'expired'); return `${c.from.name} went offline.`; }
    this.closeChallenge(c, 'accepted');
    this.queue.leave(user.id); this.queue.leave(c.from.id);
    for (const u of [user.id, c.from.id]) { const a = this.arenas.activeFor(u); if (a) this.arenas.pause(u, a); }
    const [w, b] = Math.random() < 0.5 ? [c.from.id, user.id] : [user.id, c.from.id];
    this.startGame(c.tc, w, b, 'friend', !!c.camera);
    return null;
  }

  // ---------- games ----------
  /** An arena pairing: a computer game being played while waiting ends, and the arena game starts. */
  private startArenaGame(a: ArenaRow, whiteId: number, blackId: number) {
    for (const u of [whiteId, blackId]) { const busy = this.activeGame(u); if (busy?.bot) busy.abandon(); }
    const g = this.startGame(a.tc, whiteId, blackId, 'arena', false, false, { id: a.id, name: a.name });
    return g;
  }
  startGame(tc: TimeControl, whiteId: number, blackId: number, source: 'queue' | 'friend' | 'arena', camera = false, casual = false, arena?: { id: string; name: string }) {
    const perf = TIME_CONTROLS[tc].perf;
    const seat = (id: number) => { const u = this.store.userById(id)!, r = this.store.rating(id, perf); return { id, name: u.username, rating: Math.round(r.rating), provisional: r.rd >= PROVISIONAL_RD }; };
    const g = new LiveGame(tc, seat(whiteId), seat(blackId), source, game => this.broadcast(game), game => this.finish(game), this.t);
    g.rated = !casual && this.ratedGamesToday(whiteId, blackId) < RATED_PER_PAIR_PER_DAY;
    if (camera) g.requireCamera();
    if (arena) g.arena = arena;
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
  /** keepQueue: play the computer while waiting for a person; the computer game ends when a match is found. */
  private startBotGame(user: User, level: unknown, tc: unknown, color: unknown, keepQueue = false): string | null {
    if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > BOT_LEVELS) return 'Pick a level from 1 to 10.';
    if (tc !== 'none' && !isTimeControl(tc)) return 'Pick a clock.';
    if (color !== 'w' && color !== 'b' && color !== 'random') return 'Pick a color.';
    if (this.activeGame(user.id)) return 'Finish your current game first.';
    const waiting = this.queue.get(user.id);
    if (keepQueue && waiting?.camera) return 'Camera-checked matches need your full attention: no computer games while you wait.';
    const stay = keepQueue && !!waiting;
    if (!stay) { this.queue.leave(user.id); const a = this.arenas.activeFor(user.id); if (a) this.arenas.pause(user.id, a); }
    const mine: Color = color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : color;
    const me = { id: user.id, name: user.username, rating: Math.round(this.store.rating(user.id, tc === 'none' ? 'rapid' : TIME_CONTROLS[tc].perf).rating), provisional: false };
    const cpu = { id: 0, name: `Stockfish level ${level}`, rating: 0, provisional: false };
    const [w, b] = mine === 'w' ? [me, cpu] : [cpu, me];
    const g = new LiveGame(tc, w, b, 'bot', game => { this.broadcast(game); this.botTurn(game); }, game => this.finish(game), this.t);
    g.bot = { level, color: mine === 'w' ? 'b' : 'w' };
    this.games.set(g.id, g);
    if (!stay) this.toUser(user.id, { t: 'queue', status: 'idle' });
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
    if (aborted && g.abortedBy && g.source === 'queue') {
      const now = this.t.now(), list = (this.aborts.get(g.abortedBy) ?? []).filter(t => now - t < ABORT_WINDOW_MS);
      list.push(now); this.aborts.set(g.abortedBy, list);
    }
    let diff = { w: 0, b: 0 };
    if (!aborted && g.rated) {
      const rw = this.store.rating(g.white.id, perf), rb = this.store.rating(g.black.id, perf);
      const sw = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
      const nw = update(rw, rb, sw), nb = update(rb, rw, 1 - sw);
      this.store.saveRating(g.white.id, perf, nw, rw.games + 1, Math.max(rw.peak, nw.rating));
      this.store.saveRating(g.black.id, perf, nb, rb.games + 1, Math.max(rb.peak, nb.rating));
      diff = { w: Math.round(nw.rating) - Math.round(rw.rating), b: Math.round(nb.rating) - Math.round(rb.rating) };
    }
    g.ratingDiff = diff;
    this.store.db.prepare(`INSERT INTO games (id, white_id, black_id, tc, perf, rated, source, moves, result, reason, white_rating, black_rating,
        white_diff, black_diff, started_at, ended_at, analysis_status, times, white_blurs, black_blurs, camera, arena_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(g.id, g.white.id, g.black.id, g.tcKey, perf, g.rated ? 1 : 0, g.source, g.moves.join(' '), g.result!, g.reason!, g.white.rating, g.black.rating,
        diff.w, diff.b, g.startedAt, this.t.now(), aborted ? 'skipped' : 'pending', JSON.stringify(g.times), g.blurs.w, g.blurs.b, g.camera ? 1 : 0, g.arena?.id ?? null);
    if (g.arena) this.arenas.gameOver(g.arena.id, { whiteId: g.white.id, blackId: g.black.id, result: g.result!, plies: g.moves.length, abortedBy: g.abortedBy });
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
        const row = this.store.db.prepare('SELECT * FROM games WHERE id = ?').get(id) as
          { moves: string; result: string; white_id: number; black_id: number; white_rating: number; black_rating: number; times: string; white_blurs: number; black_blurs: number; analysis_status: string; review: string | null } | undefined;
        if (!row) continue;
        const moves = row.moves ? row.moves.split(' ') : [];
        const saveReview = (pos: Parameters<typeof buildReview>[0]) => this.store.db.prepare('UPDATE games SET review = ? WHERE id = ?').run(JSON.stringify(buildReview(pos, moves)), id);
        if (row.analysis_status === 'done') {
          // Already checked for fair play (and maybe reviewed by a person): only add the game review, change nothing else.
          if (!row.review) saveReview(await positions(this.engine, moves));
          continue;
        }
        // A new account's rating hasn't settled: judge it against at least a strong club player, so a good player on a
        // fresh account isn't mistaken for a cheater. Engine use still stands out against that.
        const perf = (row as { perf?: string }).perf === 'rapid' ? 'rapid' : 'blitz';
        const judged = (uid: number, r: number) => (this.store.rating(uid, perf).games < NEW_PLAYER_GAMES ? Math.max(r, NEW_PLAYER_FLOOR) : r);
        const rw = judged(row.white_id, row.white_rating), rb = judged(row.black_id, row.black_rating);
        const got: { pos?: Parameters<typeof buildReview>[0] } = {};
        const stats = await analyseGame(this.engine, moves, { w: rw, b: rb }, undefined, got);
        saveReview(got.pos!);
        const times = JSON.parse(row.times || '[]') as number[];
        const ins = this.store.db.prepare(`INSERT OR REPLACE INTO analysis (game_id, color, user_id, moves_analyzed, acpl, top1_rate, flagged, flag_reason, review_status, details)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const [c, uid, rating] of [['w', row.white_id, rw], ['b', row.black_id, rb]] as const) {
          const s = stats[c], sc = scores(s.evidence);
          const details = { evidence: s.evidence, z: round2(sc.z), zTop1: round2(sc.zTop1), zLoss: round2(sc.zLoss),
            expTop1: s.evidence.n ? round2(s.evidence.expTop1 / s.evidence.n) : null, timing: timing(times, c), pageLeaves: c === 'w' ? row.white_blurs : row.black_blurs };
          ins.run(id, c, uid, s.movesAnalyzed, s.acpl, s.top1Rate, 0, '', 'none', JSON.stringify(details));
          // This game on its own, then the player's recent games together: careful cheaters only show over a run of games.
          let v: { flagged: boolean; reason: string } = judge(s.evidence, rating, 'game');
          if (!v.flagged) v = screen(s, rating); // the original blatant-engine rule stays as a backstop
          // Pattern and collusion flags are about the player, not this game: don't repeat one while a flag is waiting
          // for review, or soon after a reviewer cleared them (that history was already looked at).
          const fresh = !this.recentlyReviewed(uid, id);
          if (!v.flagged && fresh) {
            const p = this.recentEvidence(uid);
            if (p.games >= 2) { const j = judge(p.evidence, rating, 'pattern', p.games); if (j.flagged) v = j; }
          }
          // Two accounts working together: checked for the winner of each game.
          const won = (row.result === '1-0' && c === 'w') || (row.result === '0-1' && c === 'b');
          const team = won && fresh ? this.collusion(id) : null;
          if (team) v = { flagged: true, reason: v.flagged ? `${v.reason} ${team}.` : `${team}.` };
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
  /** True if the player has a flag waiting for review, or one was cleared within their last 10 analysed games. */
  private recentlyReviewed(userId: number, exceptGame: string) {
    const open = this.store.db.prepare("SELECT 1 FROM analysis WHERE user_id = ? AND review_status = 'open' AND game_id != ? LIMIT 1").get(userId, exceptGame);
    if (open) return true;
    const last = this.store.db.prepare(`SELECT a.review_status FROM analysis a JOIN games g ON g.id = a.game_id WHERE a.user_id = ? AND a.game_id != ?
      ORDER BY g.ended_at DESC LIMIT 10`).all(userId, exceptGame) as { review_status: string }[];
    return last.some(r => r.review_status === 'cleared');
  }
  /** A player's fair-play evidence over their last 20 analysed games, added up. */
  recentEvidence(userId: number) {
    const rows = this.store.db.prepare(`SELECT a.details FROM analysis a JOIN games g ON g.id = a.game_id WHERE a.user_id = ?
      ORDER BY g.ended_at DESC LIMIT 20`).all(userId) as { details: string }[];
    let ev = EMPTY, games = 0;
    for (const r of rows) { const d = JSON.parse(r.details || '{}'); if (d.evidence) { ev = addEvidence(ev, d.evidence); games++; } }
    return { evidence: ev, games };
  }
  /** Rated games these two players have finished against each other in the last 24 hours. */
  private ratedGamesToday(a: number, b: number) {
    return (this.store.db.prepare(`SELECT COUNT(*) AS n FROM games WHERE rated = 1 AND result != 'aborted' AND ended_at > ?
      AND ((white_id = ? AND black_id = ?) OR (white_id = ? AND black_id = ?))`).get(this.t.now() - DAY_MS, a, b, b, a) as { n: number }).n;
  }
  /** Milliseconds until this player may queue again after too many aborts (0 = now). */
  abortCooldown(userId: number) {
    const now = this.t.now(), list = (this.aborts.get(userId) ?? []).filter(t => now - t < ABORT_WINDOW_MS);
    if (list.length < ABORT_LIMIT) return 0;
    return Math.max(0, list[list.length - 1] + ABORT_COOLDOWN_MS - now);
  }
  /**
   * Signs of two accounts working together, checked for the winner of each game: the same internet connection,
   * or a run of quick, one-sided results between the same pair (one account feeding wins or rating to another).
   */
  collusion(gameId: string): string | null {
    const g = this.store.db.prepare('SELECT * FROM games WHERE id = ?').get(gameId) as { white_id: number; black_id: number; result: string } | undefined;
    if (!g || (g.result !== '1-0' && g.result !== '0-1')) return null;
    const [win, lose] = g.result === '1-0' ? [g.white_id, g.black_id] : [g.black_id, g.white_id];
    const reasons: string[] = [];
    const shared = this.store.db.prepare(`SELECT COUNT(*) AS n FROM user_networks a JOIN user_networks b ON a.net = b.net
      WHERE a.user_id = ? AND b.user_id = ? AND a.last_seen > ? AND b.last_seen > ?`).get(win, lose, this.t.now() - 30 * DAY_MS, this.t.now() - 30 * DAY_MS) as { n: number };
    const recent = this.store.db.prepare(`SELECT white_id, result, reason, moves FROM games WHERE result != 'aborted' AND ended_at > ?
      AND ((white_id = ? AND black_id = ?) OR (white_id = ? AND black_id = ?)) ORDER BY ended_at DESC LIMIT 10`).all(this.t.now() - 7 * DAY_MS, win, lose, lose, win) as { white_id: number; result: string; reason: string; moves: string }[];
    const wins = recent.filter(r => (r.result === '1-0') === (r.white_id === win) && r.result !== '1/2-1/2');
    const quick = wins.filter(r => (r.reason === 'resignation' || r.reason === 'time') && r.moves.split(' ').length < 30);
    // Same connection alone is common (family, housemates, school Wi-Fi): it needs one-sided results to go with it.
    if (shared.n > 0 && recent.length >= 3 && wins.length >= recent.length * 0.8)
      reasons.push(`Both accounts have used the same internet connection, and this player won ${wins.length} of their last ${recent.length} games against each other: possibly one person with two accounts`);
    if (recent.length >= 4 && wins.length >= recent.length * 0.8 && quick.length >= 3)
      reasons.push(`Won ${wins.length} of the last ${recent.length} games against the same opponent this week, ${quick.length} of them by an early resignation or timeout: possible win-trading`);
    return reasons.length ? reasons.join('. ') : null;
  }
  /**
   * A camera or screen picture from a player in a live camera-checked match. Stored for fair-play review; a picture
   * that passed the browser's own check (camera not covered, one screen) also keeps the player in the game.
   */
  proctorSnap(user: User, gameId: string, kind: SnapKind, ok: boolean, note: string, data: Uint8Array): { status: number; error: string } | null {
    const g = this.games.get(gameId);
    if (!g || !g.camera) return { status: 404, error: 'Not a camera-checked game.' };
    const c = g.colorOf(user.id);
    if (!c) return { status: 403, error: 'You are not playing in this game.' };
    if (g.status !== 'started') return { status: 409, error: 'The game is over.' };
    const now = this.t.now(), key = `${user.id}:${kind}`;
    if (now - (this.snapAt.get(key) ?? 0) < SNAP_MIN_GAP_MS) return { status: 429, error: 'Too many pictures.' };
    this.snapAt.set(key, now);
    this.store.db.prepare('INSERT INTO proctor_snaps (game_id, user_id, kind, at, ply, ok, note, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(g.id, user.id, kind, now, g.moves.length, ok ? 1 : 0, note, data);
    if (ok) g.snap(c, kind);
    return null;
  }

  /** Resolves once the analysis queue is empty (used by tests). */
  async analysisIdle() { while (this.analysing || this.analysisQueue.length) await new Promise(r => setTimeout(r, 50)); }
}
