// Puzzle progress saved to the account: rating, counts and streaks. The server keeps the score, using each puzzle's
// own rating from client/public/puzzles.json, and counts only the first try at each puzzle.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from './db.ts';

export const PUZZLE_START = 1200;
export interface PuzzleProgress { rating: number; played: number; solved: number; streak: number; best: number; seen: string[] }

let ratings: Map<string, number> | null = null;
/** Each puzzle's rating, by id. */
export function puzzleRatings(): Map<string, number> {
  if (!ratings) {
    const list = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'client', 'public', 'puzzles.json'), 'utf8')) as [string, string, string, number, string][];
    ratings = new Map(list.map(p => [p[0], p[3]]));
  }
  return ratings;
}

export class Puzzles {
  constructor(private db: DB) {}

  progress(userId: number): PuzzleProgress {
    const row = this.db.prepare('SELECT rating, played, solved, streak, best FROM puzzle_progress WHERE user_id = ?').get(userId) as Omit<PuzzleProgress, 'seen'> | undefined;
    const seen = (this.db.prepare('SELECT puzzle_id FROM puzzle_attempts WHERE user_id = ? ORDER BY at DESC LIMIT 400').all(userId) as { puzzle_id: string }[]).map(r => r.puzzle_id).reverse();
    return { ...(row ?? { rating: PUZZLE_START, played: 0, solved: 0, streak: 0, best: 0 }), seen };
  }

  /** Score one try. Returns null for an unknown puzzle; a repeat try doesn't move the rating (counted: false). */
  result(userId: number, puzzleId: string, won: boolean, now = Date.now()): { progress: PuzzleProgress; change: number; counted: boolean } | null {
    const pr = puzzleRatings().get(puzzleId);
    if (pr === undefined) return null;
    if (this.db.prepare('SELECT 1 FROM puzzle_attempts WHERE user_id = ? AND puzzle_id = ?').get(userId, puzzleId)) {
      this.db.prepare('UPDATE puzzle_attempts SET at = ? WHERE user_id = ? AND puzzle_id = ?').run(now, userId, puzzleId);
      return { progress: this.progress(userId), change: 0, counted: false };
    }
    const p = this.progress(userId);
    const k = p.played < 10 ? 60 : 30;
    const change = Math.round(k * ((won ? 1 : 0) - 1 / (1 + 10 ** ((pr - p.rating) / 400))));
    const rating = Math.max(400, p.rating + change), streak = won ? p.streak + 1 : 0;
    this.db.prepare(`INSERT INTO puzzle_progress (user_id, rating, played, solved, streak, best, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, played = excluded.played, solved = excluded.solved, streak = excluded.streak, best = excluded.best, updated_at = excluded.updated_at`)
      .run(userId, rating, p.played + 1, p.solved + (won ? 1 : 0), streak, Math.max(p.best, streak), now);
    this.db.prepare('INSERT INTO puzzle_attempts (user_id, puzzle_id, won, rating_diff, at) VALUES (?, ?, ?, ?, ?)').run(userId, puzzleId, won ? 1 : 0, rating - p.rating, now);
    return { progress: this.progress(userId), change: rating - p.rating, counted: true };
  }

  /** Bring over progress that was saved in the browser before accounts kept it. Only into an account with none yet. */
  importLocal(userId: number, v: Partial<PuzzleProgress>, now = Date.now()): boolean {
    if (this.progress(userId).played > 0) return false;
    const int = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : lo);
    const played = int(v.played, 0, 100_000);
    if (!played) return false;
    const solved = Math.min(played, int(v.solved, 0, 100_000)), best = Math.min(solved, int(v.best, 0, 100_000)), streak = Math.min(best, int(v.streak, 0, 100_000));
    this.db.prepare('INSERT OR IGNORE INTO puzzle_progress (user_id, rating, played, solved, streak, best, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(userId, int(v.rating, 400, 3000), played, solved, streak, best, now);
    const known = puzzleRatings(), add = this.db.prepare('INSERT OR IGNORE INTO puzzle_attempts (user_id, puzzle_id, won, rating_diff, at) VALUES (?, ?, 0, 0, ?)');
    for (const [i, id] of (Array.isArray(v.seen) ? v.seen.slice(-400) : []).entries()) if (typeof id === 'string' && known.has(id)) add.run(userId, id, now - 400 + i);
    return true;
  }
}
