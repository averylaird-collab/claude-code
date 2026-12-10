// One live game. The server is the only authority on moves, clocks and results.
import { Chess } from 'chess.js';
import { randomBytes } from 'node:crypto';
import { TIME_CONTROLS, CAMERA, type SnapKind, type GameClock, type Color, type GameView, type PlayerView, type TimeControl } from '../shared/protocol.ts';

export const FIRST_MOVE_MS = 30_000; // each side must make its first move within 30 s or the game is aborted

export interface Seat extends PlayerView {}
export type Result = NonNullable<GameView['result']>;
export interface Timers { now(): number; set(fn: () => void, ms: number): unknown; clear(h: unknown): void }
export const realTimers: Timers = { now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: h => clearTimeout(h as NodeJS.Timeout) };

export class LiveGame {
  readonly id = randomBytes(6).toString('base64url');
  readonly chess = new Chess();
  readonly moves: string[] = [];
  readonly sans: string[] = [];
  readonly tc: { limit: number; inc: number; perf: 'blitz' | 'rapid' };
  /** No clock at all (games against the computer only). */
  readonly untimed: boolean;
  /** Set for games against the computer: its level and which side it plays. */
  bot?: { level: number; color: Color };
  readonly startedAt: number;
  clocks: { w: number; b: number };
  lastMoveAt: number;
  status: 'started' | 'ended' = 'started';
  result?: Result;
  reason?: string;
  drawOffer: Color | null = null;
  ratingDiff?: { w: number; b: number };
  /** Rated unless it's against the computer, or these two players have already had their rated games for today. */
  rated: boolean;
  /** Milliseconds each move took, measured by the server (fair-play evidence). */
  readonly times: number[] = [];
  /** How many times each player left the game page while it was their move (reported by their browser). */
  readonly blurs = { w: 0, b: 0 };
  /** Who aborted the game, if a player did (or failed to make their first move). */
  abortedBy?: number;
  /** Camera-checked match: both players must keep sending camera and screen pictures. */
  camera = false;
  /** Arena tournament game: which arena (it scores there when it ends). */
  arena?: { id: string; name: string };
  /** Camera-checked matches: when each side last sent a good camera picture and screen picture (server time). */
  readonly seen = { w: { cam: 0, screen: 0 }, b: { cam: 0, screen: 0 } };
  private cameraWarned = '';
  private timer: unknown = null;

  constructor(
    readonly tcKey: GameClock,
    readonly white: Seat,
    readonly black: Seat,
    readonly source: 'queue' | 'friend' | 'bot' | 'arena',
    private readonly onChange: (g: LiveGame) => void,
    private readonly onEnd: (g: LiveGame) => void,
    private readonly t: Timers = realTimers,
  ) {
    this.untimed = tcKey === 'none';
    this.rated = source !== 'bot';
    this.tc = tcKey === 'none' ? { limit: 0, inc: 0, perf: 'rapid' } : TIME_CONTROLS[tcKey];
    this.clocks = { w: this.tc.limit * 1000, b: this.tc.limit * 1000 };
    this.startedAt = this.lastMoveAt = t.now();
    this.schedule();
  }

  get turn(): Color { return this.chess.turn(); }
  /** Clocks only start once both players have made their first move, as on Lichess. */
  get clockRunning() { return !this.untimed && this.status === 'started' && this.moves.length >= 2; }
  colorOf(userId: number): Color | null { return userId === this.white.id ? 'w' : userId === this.black.id ? 'b' : null; }
  hasPlayer(userId: number) { return this.colorOf(userId) !== null; }

  /** Milliseconds left for a side right now. */
  remaining(c: Color): number {
    if (this.clockRunning && this.turn === c) return Math.max(0, this.clocks[c] - (this.t.now() - this.lastMoveAt));
    return this.clocks[c];
  }

  move(userId: number, uci: string): string | null {
    if (this.status !== 'started') return 'The game is over.';
    const c = this.colorOf(userId);
    if (!c) return 'You are not playing in this game.';
    if (c !== this.turn) return 'It is not your turn.';
    if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return 'That move is not valid.';
    const now = this.t.now();
    if (this.clockRunning) {
      this.clocks[c] -= now - this.lastMoveAt;
      if (this.clocks[c] <= 0) { this.clocks[c] = 0; this.flag(c); return 'Your time ran out.'; }
    }
    let mv;
    try { mv = this.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined }); } catch { mv = null; }
    if (!mv) return 'That move is not legal.';
    if (this.moves.length >= 2) this.clocks[c] += this.tc.inc * 1000;
    this.moves.push(mv.lan); this.sans.push(mv.san);
    this.times.push(now - this.lastMoveAt);
    this.lastMoveAt = now;
    if (this.drawOffer && this.drawOffer !== c) this.drawOffer = null; // moving declines the opponent's offer
    if (this.chess.isCheckmate()) return this.end(c === 'w' ? '1-0' : '0-1', 'checkmate'), null;
    if (this.chess.isStalemate()) return this.end('1/2-1/2', 'stalemate'), null;
    if (this.chess.isInsufficientMaterial()) return this.end('1/2-1/2', 'insufficient material'), null;
    if (this.chess.isThreefoldRepetition()) return this.end('1/2-1/2', 'threefold repetition'), null;
    if (this.chess.isDraw()) return this.end('1/2-1/2', 'fifty-move rule'), null;
    this.schedule();
    this.onChange(this);
    return null;
  }

  resign(userId: number): string | null {
    const c = this.colorOf(userId);
    if (!c || this.status !== 'started') return 'Nothing to resign.';
    if (this.moves.length < 2) return this.abort(userId);
    this.end(c === 'w' ? '0-1' : '1-0', 'resignation');
    return null;
  }

  abort(userId: number): string | null {
    if (!this.hasPlayer(userId) || this.status !== 'started') return 'Nothing to abort.';
    if (this.moves.length >= 2) return 'Too late to abort: resign instead.';
    this.abortedBy = userId;
    this.end('aborted', 'aborted by a player');
    return null;
  }

  /** Offer a draw, or accept the opponent's standing offer. */
  draw(userId: number): string | null {
    const c = this.colorOf(userId);
    if (!c || this.status !== 'started') return 'No game to draw.';
    if (this.moves.length < 2) return 'Make a move first.';
    if (this.drawOffer && this.drawOffer !== c) { this.end('1/2-1/2', 'agreement'); return null; }
    this.drawOffer = c;
    this.onChange(this);
    return null;
  }

  private flag(c: Color) {
    const winner = c === 'w' ? 'b' : 'w';
    // A side that can't possibly mate draws instead of winning on time (FIDE rule, simplified to bare material).
    const pieces = this.chess.board().flat().filter(p => p && p.color === winner && p.type !== 'k');
    const canMate = pieces.some(p => p!.type !== 'b' && p!.type !== 'n') || pieces.length >= 2;
    this.end(canMate ? (winner === 'w' ? '1-0' : '0-1') : '1/2-1/2', 'time');
  }

  private schedule() {
    if (this.timer) this.t.clear(this.timer);
    this.timer = null;
    if (this.status !== 'started' || this.untimed) return;
    if (this.clockRunning) {
      const side = this.turn;
      this.timer = this.t.set(() => { if (this.status === 'started' && this.turn === side) { this.clocks[side] = 0; this.flag(side); } }, this.clocks[side] + 50);
    } else {
      const ply = this.moves.length;
      this.timer = this.t.set(() => {
        if (this.status !== 'started' || this.moves.length !== ply) return;
        this.abortedBy = (this.turn === 'w' ? this.white : this.black).id;
        this.end('aborted', 'no first move');
      }, FIRST_MOVE_MS);
    }
  }

  private end(result: Result, reason: string) {
    if (this.status === 'ended') return;
    if (this.clockRunning) { const c = this.turn; this.clocks[c] = this.remaining(c); }
    this.status = 'ended'; this.result = result; this.reason = reason; this.drawOffer = null;
    if (this.timer) this.t.clear(this.timer);
    this.onEnd(this);
    this.onChange(this);
  }

  /** The browser reports the page was hidden; it only counts while it's that player's move in a game still going. */
  blur(userId: number) {
    const c = this.colorOf(userId);
    if (c && this.status === 'started' && this.turn === c && this.moves.length >= 2 && this.blurs[c] < 1000) this.blurs[c]++;
  }

  /** Make this a camera-checked match; the grace period for the first pictures starts now. */
  requireCamera() {
    this.camera = true;
    const now = this.t.now();
    for (const c of ['w', 'b'] as const) this.seen[c] = { cam: now, screen: now };
  }
  /** A good picture arrived from this player (see Hub.proctorSnap). */
  snap(c: Color, kind: SnapKind) { this.seen[c][kind] = this.t.now(); }
  /** Milliseconds since this side's camera or screen last sent a good picture, whichever is older. */
  cameraLapse(c: Color) { return this.t.now() - Math.min(this.seen[c].cam, this.seen[c].screen); }
  /**
   * Camera-checked matches, run every second: warn when a side's pictures stop, and after CAMERA.forfeitAfterMs that side
   * loses (or the game is aborted if it hadn't really started). Like running out of time, but for the camera.
   */
  checkCamera() {
    if (!this.camera || this.status !== 'started') return;
    for (const c of [this.turn, this.turn === 'w' ? 'b' : 'w'] as const) {
      if (this.cameraLapse(c) <= CAMERA.forfeitAfterMs) continue;
      if (this.moves.length < 2) { this.abortedBy = (c === 'w' ? this.white : this.black).id; this.end('aborted', 'camera check failed'); }
      else this.end(c === 'w' ? '0-1' : '1-0', 'camera off');
      return;
    }
    const warned = (['w', 'b'] as const).filter(c => this.cameraLapse(c) > CAMERA.warnAfterMs).join('');
    if (warned !== this.cameraWarned) { this.cameraWarned = warned; this.onChange(this); }
  }
  private cameraOff() {
    if (!this.camera || this.status !== 'started') return undefined;
    const out: { w?: number; b?: number } = {};
    for (const c of ['w', 'b'] as const) if (this.cameraLapse(c) > CAMERA.warnAfterMs) out[c] = Math.min(this.seen[c].cam, this.seen[c].screen) + CAMERA.forfeitAfterMs;
    return out.w || out.b ? out : undefined;
  }

  /** End a game nobody has touched in a long time (untimed computer games left open). */
  abandon() { if (this.status === 'started') this.end('aborted', 'abandoned'); }

  /** Stop the clock timer without ending the game (server shutdown). */
  dispose() { if (this.timer) this.t.clear(this.timer); this.timer = null; }

  view(): GameView {
    return {
      id: this.id, tc: this.tcKey, perf: this.tc.perf, rated: this.rated, source: this.source, bot: this.bot, arena: this.arena,
      camera: this.camera || undefined, cameraOff: this.cameraOff(),
      white: this.white, black: this.black, fen: this.chess.fen(), moves: [...this.moves], sans: [...this.sans],
      clocks: { w: this.remaining('w'), b: this.remaining('b') }, clockRunning: this.clockRunning, turn: this.turn,
      serverNow: this.t.now(), status: this.status, result: this.result, reason: this.reason, drawOffer: this.drawOffer,
      ratingDiff: this.ratingDiff,
      firstMoveDeadline: this.status === 'started' && !this.untimed && !this.clockRunning ? this.lastMoveAt + FIRST_MOVE_MS : undefined,
    };
  }
}
