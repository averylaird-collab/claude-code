// Types shared by the server and the browser app.

export type Perf = 'blitz' | 'rapid';
export type Color = 'w' | 'b';

export const TIME_CONTROLS = {
  '3+2': { limit: 180, inc: 2, perf: 'blitz' },
  '5+0': { limit: 300, inc: 0, perf: 'blitz' },
  '10+0': { limit: 600, inc: 0, perf: 'rapid' },
} as const satisfies Record<string, { limit: number; inc: number; perf: Perf }>;
export type TimeControl = keyof typeof TIME_CONTROLS;
export const isTimeControl = (v: unknown): v is TimeControl => typeof v === 'string' && v in TIME_CONTROLS;
/** A game's clock: one of the time controls, or 'none' (only for games against the computer). */
export type GameClock = TimeControl | 'none';
export const BOT_LEVELS = 10;

/**
 * Camera-checked matches: both players keep their webcam on and share their whole screen, and the browser sends
 * a picture of each every few seconds for fair-play review. Free to try now; cash matches of highStakesUsd or more
 * will require it.
 */
export const CAMERA = { snapEveryMs: 10_000, warnAfterMs: 20_000, forfeitAfterMs: 45_000, highStakesUsd: 100 } as const;
export type SnapKind = 'cam' | 'screen';

export interface RatingView { rating: number; rd: number; games: number; provisional: boolean }
export interface PlayerView { id: number; name: string; rating: number; provisional: boolean }

export interface GameView {
  id: string;
  tc: GameClock;
  perf: Perf;
  rated: boolean;
  source: 'queue' | 'friend' | 'bot' | 'arena';
  arena?: { id: string; name: string }; // set for arena tournament games
  camera?: boolean; // camera-checked match
  /** Camera-checked matches: a side whose pictures have stopped, and when (server time) they lose unless they resume. */
  cameraOff?: { w?: number; b?: number };
  bot?: { level: number; color: Color }; // set for games against the computer
  white: PlayerView;
  black: PlayerView;
  fen: string;
  moves: string[]; // UCI, e.g. "e2e4"
  sans: string[];
  clocks: { w: number; b: number }; // milliseconds left, as of serverNow
  clockRunning: boolean;
  turn: Color;
  serverNow: number;
  status: 'started' | 'ended';
  result?: '1-0' | '0-1' | '1/2-1/2' | 'aborted';
  reason?: string;
  drawOffer: Color | null;
  ratingDiff?: { w: number; b: number };
  firstMoveDeadline?: number; // epoch ms: abort if the side to move hasn't made its first move
}

/** Arena tournaments (server/arena.ts). */
export interface ArenaStanding {
  rank: number; userId: number; name: string; rating: number; score: number; games: number; wins: number; draws: number; losses: number;
  fire: boolean; sheet: string; active: boolean; paused: boolean;
}
export interface ArenaView {
  id: string; name: string; tc: TimeControl; startsAt: number; endsAt: number; status: 'created' | 'started' | 'finished'; serverNow: number;
  players: number; playing: number; standings: ArenaStanding[];
}

export interface ChallengeView { id: string; from: { id: number; name: string }; to: { id: number; name: string }; tc: TimeControl; camera?: boolean; expiresAt: number }

export type ClientMsg =
  | { t: 'queue'; tc: TimeControl; camera?: boolean; casual?: boolean }
  | { t: 'bot'; level: number; tc: GameClock; color: Color | 'random'; keepQueue?: boolean }
  | { t: 'unqueue' }
  | { t: 'move'; gameId: string; uci: string }
  | { t: 'resign'; gameId: string }
  | { t: 'draw'; gameId: string }
  | { t: 'abort'; gameId: string }
  | { t: 'blur'; gameId: string }
  | { t: 'watch'; gameId: string }
  | { t: 'challenge'; to: number; tc: TimeControl; camera?: boolean }
  | { t: 'challenge-accept'; id: string }
  | { t: 'challenge-decline'; id: string }
  | { t: 'challenge-cancel'; id: string }
  | { t: 'arena-join'; id: string }
  | { t: 'arena-pause'; id: string }
  | { t: 'arena-watch'; id: string; on: boolean };

export type ServerMsg =
  | { t: 'hello'; userId: number; activeGameId: string | null }
  | { t: 'queue'; status: 'searching'; tc: TimeControl; camera?: boolean; casual?: boolean; band: number; waitedMs: number }
  | { t: 'queue'; status: 'idle' }
  | { t: 'game'; game: GameView }
  | { t: 'challenge'; challenge: ChallengeView }
  | { t: 'challenge-update'; id: string; status: 'accepted' | 'declined' | 'cancelled' | 'expired' }
  | { t: 'presence'; userId: number; online: boolean }
  | { t: 'arena'; arena: ArenaView }
  | { t: 'error'; message: string };
