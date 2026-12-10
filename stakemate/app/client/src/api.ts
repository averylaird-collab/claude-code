import type { RatingView, Perf, TimeControl } from '../../shared/protocol.ts';

export interface Suspension { at: number; reason: string; game: string | null; appealUntil: number; appeal: { status: 'open' | 'upheld' | 'overturned'; created_at: number; decided_at: number | null; note: string | null } | null }
export interface Me { id: number; username: string; guest?: boolean; banned: boolean; admin: boolean; ratings: Record<Perf, RatingView>; suspension?: Suspension | null }
export interface GameRow {
  id: string; tc: TimeControl; perf: Perf; result: string; reason: string; source: string; ended_at: number;
  white_id: number; black_id: number; white_name: string; black_name: string;
  white_rating: number; black_rating: number; white_diff: number; black_diff: number; moves?: string;
  under_review?: number; refunded?: number;
}
export interface Profile extends Me { online: boolean; joined: number; games: GameRow[]; puzzles?: { rating: number; played: number; solved: number; best: number } }
export interface Friend { id: number; name: string; online?: boolean; playing?: boolean; blitz?: number }
export interface Friends { friends: Friend[]; incoming: Friend[]; outgoing: Friend[] }
export interface Flag {
  game_id: string; color: 'w' | 'b'; user_id: number; username: string; banned: number; moves_analyzed: number; acpl: number; top1_rate: number;
  flag_reason: string; review_status: string; tc: TimeControl; result: string; ended_at: number; white_name: string; black_name: string;
  rating: number; expectedAcpl: number; history: { games: number; acpl: number; top1: number; flags: number };
  details: { evidence?: { n: number }; z?: number; zTop1?: number; zLoss?: number; expTop1?: number | null; timing?: { moves: number; avgSecs: number; evenness: number } | null; pageLeaves?: number };
  recent: { games: number; z: number };
  camera?: number;
}
export interface Appeal {
  id: number; user_id: number; username: string; message: string; created_at: number; status: string; note: string | null;
  ban_reason: string | null; ban_game: string | null; banned_by_name: string | null; decided_by_name: string | null; decided_at: number | null;
  flags: { game_id: string; flag_reason: string; review_status: string; tc: string; ended_at: number }[];
}
export interface AccountAlert { id: number; user_id: number; username: string; other_name: string; other_reason: string | null; joined: number; created_at: number; banned: number }
export interface Snap { id: number; color: 'w' | 'b'; kind: 'cam' | 'screen'; at: number; ply: number; ok: number; note: string }
export interface CameraGame { id: string; tc: string; result: string; reason: string; ended_at: number; white_name: string; black_name: string; snaps: number }

export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }

export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const r = await fetch('/api' + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || `Something went wrong (${r.status}).`, r.status);
  return data as T;
}
