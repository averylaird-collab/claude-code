// The daily puzzle: one puzzle a day, the same for everyone, like Wordle. A new one starts at midnight in DAILY_TZ
// (US Central time by default). Each player's result is saved once per day, and solving on consecutive days builds a
// streak. It doesn't change the puzzle rating.
import type { DB } from './db.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Puzzle = [id: string, fen: string, moves: string, rating: number, themes: string];
const FIRST_DAY = '2026-12-10'; // daily puzzle #1
const tz = () => process.env.DAILY_TZ || 'America/Chicago';

let pool: Puzzle[] | null = null;
/** Puzzles fit for everyone: middling ratings, at least two moves to find. */
function candidates(): Puzzle[] {
  if (!pool) {
    const all = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'client', 'public', 'puzzles.json'), 'utf8')) as Puzzle[];
    pool = all.filter(p => p[3] >= 1000 && p[3] <= 1900 && p[2].split(' ').length >= 4).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }
  return pool;
}

/** The calendar day (YYYY-MM-DD) in the daily puzzle's time zone. */
export const dayKey = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
const dayIndex = (key: string) => Math.round((Date.parse(key + 'T00:00:00Z') - Date.parse(FIRST_DAY + 'T00:00:00Z')) / 86_400_000);
const shift = (key: string, days: number) => new Date(Date.parse(key + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

/** The puzzle for a day. Stepping through the list by a large prime means no repeats until every puzzle has had its day. */
export function puzzleFor(key: string): Puzzle {
  const list = candidates(), n = list.length;
  const i = ((dayIndex(key) * 7919) % n + n) % n;
  return list[i];
}

/** When the next daily puzzle starts (ms), found by searching for the moment the day changes. */
function nextStart(now: number): number {
  const today = dayKey(now);
  let lo = now, hi = now + 26 * 3_600_000;
  while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2); if (dayKey(mid) === today) lo = mid; else hi = mid; }
  return hi;
}

export interface DailyResult { solved: boolean; marks: string; at: number }

export class Daily {
  constructor(private db: DB) {}

  private streaks(userId: number, today: string): { streak: number; best: number } {
    const days = (this.db.prepare('SELECT day FROM daily_puzzle WHERE user_id = ? AND solved = 1 ORDER BY day').all(userId) as { day: string }[]).map(r => r.day);
    let best = 0, run = 0, prev: string | null = null;
    for (const d of days) { run = prev && shift(prev, 1) === d ? run + 1 : 1; best = Math.max(best, run); prev = d; }
    // The current streak is still alive if the last solved day is today or yesterday.
    const last = days.at(-1);
    const streak = last && (last === today || last === shift(today, -1)) ? run : 0;
    return { streak, best };
  }

  view(userId: number, now = Date.now()) {
    const day = dayKey(now);
    const row = this.db.prepare('SELECT solved, marks, at FROM daily_puzzle WHERE user_id = ? AND day = ?').get(userId, day) as { solved: number; marks: string; at: number } | undefined;
    const stats = this.db.prepare("SELECT COUNT(*) AS players, COALESCE(SUM(solved), 0) AS solved, COALESCE(SUM(solved = 1 AND marks NOT GLOB '*[rxy]*'), 0) AS clean FROM daily_puzzle WHERE day = ?").get(day) as { players: number; solved: number; clean: number };
    return {
      day, number: dayIndex(day) + 1, puzzle: puzzleFor(day), nextAt: nextStart(now),
      mine: row ? { solved: !!row.solved, marks: row.marks, at: row.at } : null,
      ...this.streaks(userId, day), stats,
    };
  }

  /**
   * Save today's result. Marks are one letter per move the player had to find: g = right first time, r = needed another
   * try, y = used a hint, x = solution shown. Only the first result each day counts.
   */
  submit(userId: number, day: string, solved: boolean, marks: string, now = Date.now()): 'ok' | 'stale' | 'bad' {
    if (day !== dayKey(now)) return 'stale';
    const need = Math.floor(puzzleFor(day)[2].split(' ').length / 2);
    if (!/^[gryx]+$/.test(marks) || marks.length !== need || (solved && marks.includes('x')) || (!solved && !marks.includes('x'))) return 'bad';
    this.db.prepare('INSERT OR IGNORE INTO daily_puzzle (user_id, day, solved, marks, at) VALUES (?, ?, ?, ?, ?)').run(userId, day, solved ? 1 : 0, marks, now);
    return 'ok';
  }
}
