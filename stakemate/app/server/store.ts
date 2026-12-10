// Data access: users, sessions, ratings, games, friends.
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { DB } from './db.ts';
import { START, PROVISIONAL_RD, type Glicko } from './glicko.ts';
import type { Perf, RatingView } from '../shared/protocol.ts';

export interface User { id: number; username: string; email: string; banned: number; created_at: number; deleted_at?: number | null }
/** Bump when the Terms or Privacy Policy change in a way players must accept again. */
export const TERMS_VERSION = '2026-12-10';
export interface RatingRow extends Glicko { games: number; peak: number }

const SESSION_DAYS = 30;
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,19}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class Store {
  constructor(readonly db: DB) {}

  async createUser(username: string, email: string, password: string): Promise<User> {
    const hash = await bcrypt.hash(password, 10);
    const now = Date.now();
    const r = this.db.prepare('INSERT INTO users (username, email, pass_hash, created_at, terms_version, terms_accepted_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(username, email.toLowerCase(), hash, now, TERMS_VERSION, now);
    return this.userById(Number(r.lastInsertRowid))!;
  }
  /** Check a user's password (for sensitive actions like deleting the account). */
  async checkPassword(userId: number, password: string) {
    const row = this.db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(userId) as { pass_hash: string } | undefined;
    return !!row && (await bcrypt.compare(password, row.pass_hash));
  }
  /** Delete an account: remove the name, email, password, sessions and friends. Finished games stay, shown under an anonymous name. */
  deleteAccount(userId: number) {
    const anon = `deleted-${userId}`;
    this.db.prepare("UPDATE users SET username = ?, email = ?, pass_hash = '!', deleted_at = ? WHERE id = ?").run(anon, `${anon}@deleted.invalid`, Date.now(), userId);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM friends WHERE from_id = ? OR to_id = ?').run(userId, userId);
    this.db.prepare("UPDATE feedback SET device = NULL WHERE user_id = ?").run(userId);
  }
  async checkLogin(login: string, password: string): Promise<User | null> {
    const row = this.db.prepare('SELECT * FROM users WHERE username = ? OR email = ?').get(login, login.toLowerCase()) as (User & { pass_hash: string }) | undefined;
    if (!row || !(await bcrypt.compare(password, row.pass_hash))) return null;
    return this.userById(row.id);
  }
  userById(id: number): User | null {
    return (this.db.prepare('SELECT id, username, email, banned, created_at FROM users WHERE id = ?').get(id) as User | undefined) ?? null;
  }
  userByName(name: string): User | null {
    return (this.db.prepare('SELECT id, username, email, banned, created_at FROM users WHERE username = ?').get(name) as User | undefined) ?? null;
  }
  setBanned(id: number, banned: boolean) { this.db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(banned ? 1 : 0, id); }

  createSession(userId: number): string {
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, Date.now() + SESSION_DAYS * 864e5);
    return token;
  }
  userForSession(token: string | undefined): User | null {
    if (!token) return null;
    const row = this.db.prepare('SELECT user_id FROM sessions WHERE token = ? AND expires_at > ?').get(token, Date.now()) as { user_id: number } | undefined;
    return row ? this.userById(row.user_id) : null;
  }
  deleteSession(token: string) { this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token); }

  rating(userId: number, perf: Perf): RatingRow {
    const row = this.db.prepare('SELECT rating, rd, vol, games, peak FROM ratings WHERE user_id = ? AND perf = ?').get(userId, perf) as RatingRow | undefined;
    return row ?? { ...START, games: 0, peak: START.rating };
  }
  saveRating(userId: number, perf: Perf, r: Glicko, games: number, peak: number) {
    this.db.prepare(`INSERT INTO ratings (user_id, perf, rating, rd, vol, games, peak) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, perf) DO UPDATE SET rating = excluded.rating, rd = excluded.rd, vol = excluded.vol, games = excluded.games, peak = excluded.peak`)
      .run(userId, perf, r.rating, r.rd, r.vol, games, peak);
  }
  ratingView(userId: number, perf: Perf): RatingView {
    const r = this.rating(userId, perf);
    return { rating: Math.round(r.rating), rd: Math.round(r.rd), games: r.games, provisional: r.rd >= PROVISIONAL_RD };
  }

  recentGames(userId: number, limit = 20) {
    return this.db.prepare(`SELECT g.id, g.tc, g.perf, g.result, g.reason, g.source, g.ended_at, g.white_id, g.black_id,
        w.username AS white_name, b.username AS black_name, g.white_rating, g.black_rating, g.white_diff, g.black_diff
      FROM games g JOIN users w ON w.id = g.white_id JOIN users b ON b.id = g.black_id
      WHERE g.white_id = ? OR g.black_id = ? ORDER BY g.ended_at DESC LIMIT ?`).all(userId, userId, limit);
  }

  // Friends: a row (from, to, 'pending') is a request; accepting turns it into 'accepted'.
  friendRows(userId: number) {
    return this.db.prepare(`SELECT f.from_id, f.to_id, f.status, u1.username AS from_name, u2.username AS to_name
      FROM friends f JOIN users u1 ON u1.id = f.from_id JOIN users u2 ON u2.id = f.to_id
      WHERE f.from_id = ? OR f.to_id = ?`).all(userId, userId) as { from_id: number; to_id: number; status: string; from_name: string; to_name: string }[];
  }
  friendIds(userId: number): number[] {
    return this.friendRows(userId).filter(r => r.status === 'accepted').map(r => (r.from_id === userId ? r.to_id : r.from_id));
  }
  areFriends(a: number, b: number) { return this.friendIds(a).includes(b); }
  requestFriend(from: number, to: number): 'requested' | 'accepted' | 'exists' {
    const reverse = this.db.prepare('SELECT status FROM friends WHERE from_id = ? AND to_id = ?').get(to, from) as { status: string } | undefined;
    if (reverse) {
      if (reverse.status === 'pending') { this.db.prepare("UPDATE friends SET status = 'accepted' WHERE from_id = ? AND to_id = ?").run(to, from); return 'accepted'; }
      return 'exists';
    }
    const r = this.db.prepare("INSERT OR IGNORE INTO friends (from_id, to_id, status, created_at) VALUES (?, ?, 'pending', ?)").run(from, to, Date.now());
    return r.changes ? 'requested' : 'exists';
  }
  acceptFriend(userId: number, fromId: number): boolean {
    return this.db.prepare("UPDATE friends SET status = 'accepted' WHERE from_id = ? AND to_id = ? AND status = 'pending'").run(fromId, userId).changes > 0;
  }
  removeFriend(a: number, b: number) {
    this.db.prepare('DELETE FROM friends WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').run(a, b, b, a);
  }
}
