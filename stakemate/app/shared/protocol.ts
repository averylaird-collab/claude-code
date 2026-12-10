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

export interface RatingView { rating: number; rd: number; games: number; provisional: boolean }
export interface PlayerView { id: number; name: string; rating: number; provisional: boolean }

export interface GameView {
  id: string;
  tc: GameClock;
  perf: Perf;
  rated: boolean;
  source: 'queue' | 'friend' | 'bot';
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

export interface ChallengeView { id: string; from: { id: number; name: string }; to: { id: number; name: string }; tc: TimeControl; expiresAt: number }

export type ClientMsg =
  | { t: 'queue'; tc: TimeControl }
  | { t: 'bot'; level: number; tc: GameClock; color: Color | 'random' }
  | { t: 'unqueue' }
  | { t: 'move'; gameId: string; uci: string }
  | { t: 'resign'; gameId: string }
  | { t: 'draw'; gameId: string }
  | { t: 'abort'; gameId: string }
  | { t: 'blur'; gameId: string }
  | { t: 'watch'; gameId: string }
  | { t: 'challenge'; to: number; tc: TimeControl }
  | { t: 'challenge-accept'; id: string }
  | { t: 'challenge-decline'; id: string }
  | { t: 'challenge-cancel'; id: string };

export type ServerMsg =
  | { t: 'hello'; userId: number; activeGameId: string | null }
  | { t: 'queue'; status: 'searching'; tc: TimeControl; band: number; waitedMs: number }
  | { t: 'queue'; status: 'idle' }
  | { t: 'game'; game: GameView }
  | { t: 'challenge'; challenge: ChallengeView }
  | { t: 'challenge-update'; id: string; status: 'accepted' | 'declined' | 'cancelled' | 'expired' }
  | { t: 'presence'; userId: number; online: boolean }
  | { t: 'error'; message: string };
