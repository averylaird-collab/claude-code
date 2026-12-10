// Rating-band matchmaking: start within 50 points, widen by 50 every 15 seconds, never beyond MAX_BAND.
import type { TimeControl } from '../shared/protocol.ts';

export interface QueueEntry { userId: number; tc: TimeControl; rating: number; joinedAt: number; camera?: boolean; casual?: boolean }

/** Casual games don't change ratings, so they may pair across a wider gap. */
export const CASUAL_BAND = 400;

export const START_BAND = 50, BAND_STEP = 50, STEP_MS = 15_000;
export const maxBand = () => Number(process.env.MAX_BAND) || 150;
export const bandFor = (waitedMs: number) => Math.min(maxBand(), START_BAND + BAND_STEP * Math.floor(waitedMs / STEP_MS));

export class MatchQueue {
  private entries = new Map<number, QueueEntry>();

  join(e: QueueEntry) { this.entries.set(e.userId, e); }
  leave(userId: number) { return this.entries.delete(userId); }
  has(userId: number) { return this.entries.has(userId); }
  get(userId: number) { return this.entries.get(userId); }
  all() { return [...this.entries.values()]; }

  /** Pair everyone who can be paired now, oldest first. Both players must accept the gap. */
  pairs(now: number): [QueueEntry, QueueEntry][] {
    const waiting = this.all().sort((a, b) => a.joinedAt - b.joinedAt);
    const used = new Set<number>(), out: [QueueEntry, QueueEntry][] = [];
    for (const a of waiting) {
      if (used.has(a.userId)) continue;
      let best: QueueEntry | null = null;
      for (const b of waiting) {
        if (b.userId === a.userId || used.has(b.userId) || b.tc !== a.tc || !!b.camera !== !!a.camera || !!b.casual !== !!a.casual) continue;
        const gap = Math.abs(a.rating - b.rating);
        const band = Math.min(bandFor(now - a.joinedAt), bandFor(now - b.joinedAt)) * (a.casual ? CASUAL_BAND / maxBand() : 1);
        if (gap > band) continue;
        if (!best || gap < Math.abs(a.rating - best.rating)) best = b;
      }
      if (best) { used.add(a.userId); used.add(best.userId); out.push([a, best]); }
    }
    for (const [a, b] of out) { this.entries.delete(a.userId); this.entries.delete(b.userId); }
    return out;
  }
}
