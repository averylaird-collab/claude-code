// Data access: users, sessions, ratings, games, friends.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { DB } from './db.ts';
import { START, PROVISIONAL_RD, type Glicko } from './glicko.ts';
import type { Perf, RatingView } from '../shared/protocol.ts';

export interface User { id: number; username: string; email: string; banned: number; created_at: number; deleted_at?: number | null; is_guest?: number }
/** Bump when the Terms or Privacy Policy change in a way players must accept again. */
export const TERMS_VERSION = '2026-12-10';
/** A suspended player can appeal once, within this many days. */
export const APPEAL_DAYS = 30;
export interface RatingRow extends Glicko { games: number; peak: number }

const SESSION_DAYS = 30;
export const RESET_MINUTES = 60;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,19}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class Store {
  constructor(readonly db: DB) {}

  private netKey?: string;
  /**
   * Remember that an account used an internet connection, for spotting one person playing two accounts against
   * each other. Only a keyed hash is stored, never the address, and entries older than 30 days are dropped.
   */
  noteNetwork(userId: number, ip: string | undefined) {
    if (!ip) return;
    if (!this.netKey) {
      const row = this.db.prepare("SELECT value FROM meta WHERE key = 'net_key'").get() as { value: string } | undefined;
      this.netKey = row?.value ?? randomBytes(32).toString('hex');
      if (!row) this.db.prepare("INSERT INTO meta (key, value) VALUES ('net_key', ?)").run(this.netKey);
    }
    // IPv6 homes get a whole block of addresses: use the first half, which identifies the connection.
    const addr = ip.replace(/^::ffff:/, ''), base = addr.includes(':') ? addr.split(':').slice(0, 4).join(':') : addr;
    const net = createHmac('sha256', this.netKey).update(base).digest('hex').slice(0, 24), now = Date.now();
    this.db.prepare(`INSERT INTO user_networks (user_id, net, last_seen) VALUES (?, ?, ?)
      ON CONFLICT (user_id, net) DO UPDATE SET last_seen = excluded.last_seen`).run(userId, net, now);
    this.db.prepare('DELETE FROM user_networks WHERE last_seen < ?').run(now - 30 * 864e5);
    // One account per person: an account on the same connection as a suspended player goes to a reviewer (never an
    // automatic ban: families and housemates share Wi-Fi).
    const me = this.db.prepare('SELECT banned FROM users WHERE id = ?').get(userId) as { banned: number } | undefined;
    if (me && !me.banned) {
      const suspended = this.db.prepare(`SELECT DISTINCT n.user_id AS id FROM user_networks n JOIN users u ON u.id = n.user_id
        WHERE n.net = ? AND n.user_id != ? AND u.banned = 1 AND u.deleted_at IS NULL`).all(net, userId) as { id: number }[];
      const add = this.db.prepare("INSERT OR IGNORE INTO account_alerts (user_id, other_id, kind, created_at) VALUES (?, ?, 'ban-evasion', ?)");
      for (const s of suspended) add.run(userId, s.id, now);
    }
  }

  async createUser(username: string, email: string, password: string): Promise<User> {
    const hash = await bcrypt.hash(password, 10);
    const now = Date.now();
    const r = this.db.prepare('INSERT INTO users (username, email, pass_hash, created_at, terms_version, terms_accepted_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(username, email.toLowerCase(), hash, now, TERMS_VERSION, now);
    return this.userById(Number(r.lastInsertRowid))!;
  }
  /** A guest account: no email or password, a made-up name like Guest-482913. Plays the computer and casual games. */
  createGuest(): User {
    const now = Date.now();
    for (let i = 0; i < 20; i++) {
      const n = randomBytes(4).readUInt32BE() % 900000 + 100000;
      try {
        const r = this.db.prepare("INSERT INTO users (username, email, pass_hash, created_at, terms_version, terms_accepted_at, is_guest) VALUES (?, ?, '!', ?, ?, ?, 1)")
          .run(`Guest-${n}`, `guest-${randomBytes(8).toString('hex')}@guest.invalid`, now, TERMS_VERSION, now);
        return this.userById(Number(r.lastInsertRowid))!;
      } catch { /* name taken: try another */ }
    }
    throw new Error('Could not make a guest name');
  }
  /** A guest signs up: same account (games kept), now with a real name, email and password. */
  async claimGuest(userId: number, username: string, email: string, password: string): Promise<User> {
    const hash = await bcrypt.hash(password, 10), now = Date.now();
    this.db.prepare('UPDATE users SET username = ?, email = ?, pass_hash = ?, is_guest = 0, terms_version = ?, terms_accepted_at = ? WHERE id = ? AND is_guest = 1')
      .run(username, email.toLowerCase(), hash, TERMS_VERSION, now, userId);
    return this.userById(userId)!;
  }
  /** Guests who never finished a game against a person are removed once their login has expired (30 days). */
  pruneGuests(now = Date.now()) {
    const old = this.db.prepare(`SELECT u.id FROM users u WHERE u.is_guest = 1 AND u.created_at < ?
      AND NOT EXISTS (SELECT 1 FROM games g WHERE g.white_id = u.id OR g.black_id = u.id)
      AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?)`).all(now - 864e5, now) as { id: number }[];
    let n = 0;
    for (const { id } of old) { try { this.db.prepare('DELETE FROM users WHERE id = ?').run(id); n++; } catch { this.deleteAccount(id); } }
    return n;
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
    this.db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM puzzle_attempts WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM puzzle_progress WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM daily_puzzle WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM arena_players WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM friends WHERE from_id = ? OR to_id = ?').run(userId, userId);
    this.db.prepare("UPDATE feedback SET device = NULL WHERE user_id = ?").run(userId);
    this.db.prepare('DELETE FROM user_networks WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM proctor_snaps WHERE user_id = ?').run(userId);
    this.db.prepare('UPDATE users SET camera_consent_at = NULL WHERE id = ?').run(userId);
  }
  /** Camera-checked matches need a one-time confirmation: 18 or older, and agrees to the recording. */
  cameraConsent(userId: number) { return !!(this.db.prepare('SELECT camera_consent_at AS t FROM users WHERE id = ?').get(userId) as { t: number | null } | undefined)?.t; }
  setCameraConsent(userId: number) { this.db.prepare('UPDATE users SET camera_consent_at = ? WHERE id = ?').run(Date.now(), userId); }
  /**
   * Delete camera pictures after 30 days, and the oldest ones first once they take more than maxBytes. Pictures of games
   * waiting for fair-play review are kept until the review is done; those behind a suspension are kept for 180 days.
   */
  pruneSnaps(now: number, maxBytes: number) {
    const day = 864e5;
    const protectedGames = `SELECT game_id FROM analysis WHERE review_status = 'open'
      UNION SELECT game_id FROM analysis WHERE review_status = 'banned' AND reviewed_at > ${now - 180 * day}`;
    this.db.prepare(`DELETE FROM proctor_snaps WHERE at < ? AND game_id NOT IN (${protectedGames})`).run(now - 30 * day);
    const total = (this.db.prepare('SELECT COALESCE(SUM(length(data)), 0) AS n FROM proctor_snaps').get() as { n: number }).n;
    if (total <= maxBytes) return;
    let over = total - maxBytes;
    const rows = this.db.prepare(`SELECT id, length(data) AS n FROM proctor_snaps WHERE game_id NOT IN (${protectedGames}) ORDER BY at`).all() as { id: number; n: number }[];
    const del = this.db.prepare('DELETE FROM proctor_snaps WHERE id = ?');
    for (const r of rows) { if (over <= 0) break; del.run(r.id); over -= r.n; }
  }
  async checkLogin(login: string, password: string): Promise<User | null> {
    const row = this.db.prepare('SELECT * FROM users WHERE username = ? OR email = ?').get(login, login.toLowerCase()) as (User & { pass_hash: string }) | undefined;
    if (!row || !(await bcrypt.compare(password, row.pass_hash))) return null;
    return this.userById(row.id);
  }
  userById(id: number): User | null {
    return (this.db.prepare('SELECT id, username, email, banned, created_at, deleted_at, is_guest FROM users WHERE id = ?').get(id) as User | undefined) ?? null;
  }
  userByName(name: string): User | null {
    return (this.db.prepare('SELECT id, username, email, banned, created_at, deleted_at, is_guest FROM users WHERE username = ?').get(name) as User | undefined) ?? null;
  }
  setBanned(id: number, banned: boolean) { this.db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(banned ? 1 : 0, id); }
  /** Suspend a player. The reason is shown to them; they can appeal once within APPEAL_DAYS. */
  suspend(id: number, reason: string, by: number | null, game: string | null = null, now = Date.now()) {
    this.db.prepare('UPDATE users SET banned = 1, banned_at = ?, ban_reason = ?, banned_by = ?, ban_game = ? WHERE id = ?').run(now, reason, by, game, id);
  }
  /** An appeal succeeded: the account plays again, and its fair-play bans count as cleared. */
  restore(id: number) {
    this.db.prepare('UPDATE users SET banned = 0 WHERE id = ?').run(id);
    this.db.prepare("UPDATE analysis SET review_status = 'cleared' WHERE user_id = ? AND review_status = 'banned'").run(id);
    this.db.prepare("UPDATE account_alerts SET status = 'dismissed' WHERE user_id = ? AND status = 'suspended'").run(id);
  }
  /** What a suspended player sees: why, when, and where their appeal stands. */
  suspension(id: number) {
    const u = this.db.prepare('SELECT banned, banned_at, ban_reason, ban_game FROM users WHERE id = ?').get(id) as
      { banned: number; banned_at: number | null; ban_reason: string | null; ban_game: string | null } | undefined;
    if (!u?.banned) return null;
    const at = u.banned_at ?? 0;
    const appeal = this.db.prepare('SELECT status, created_at, decided_at, note FROM appeals WHERE user_id = ? AND banned_at = ?').get(id, at) as
      { status: string; created_at: number; decided_at: number | null; note: string | null } | undefined;
    return { at, reason: u.ban_reason || 'Fair-play violation.', game: u.ban_game, appeal: appeal ?? null, appealUntil: at + APPEAL_DAYS * 864e5 };
  }
  /**
   * A player was suspended for cheating: give back the rating points their opponents lost to them in the last
   * 30 days (each game once). Returns how many opponents got points back.
   */
  refundVictims(cheaterId: number, now = Date.now()): number {
    const games = this.db.prepare(`SELECT id, white_id, black_id, perf, result, white_diff, black_diff FROM games
      WHERE rated = 1 AND refunded = 0 AND ended_at > ? AND (white_id = ? OR black_id = ?) AND result IN ('1-0', '0-1', '1/2-1/2')`)
      .all(now - 30 * 864e5, cheaterId, cheaterId) as { id: string; white_id: number; black_id: number; perf: Perf; result: string; white_diff: number; black_diff: number }[];
    const helped = new Set<number>();
    for (const g of games) {
      const victimIsWhite = g.black_id === cheaterId, victim = victimIsWhite ? g.white_id : g.black_id, lost = victimIsWhite ? g.white_diff : g.black_diff;
      if (lost < 0) {
        const r = this.rating(victim, g.perf);
        this.saveRating(victim, g.perf, { rating: r.rating - lost, rd: r.rd, vol: r.vol }, r.games, Math.max(r.peak, r.rating - lost));
        helped.add(victim);
      }
      this.db.prepare('UPDATE games SET refunded = 1 WHERE id = ?').run(g.id);
    }
    return helped.size;
  }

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
  /** Log a user out everywhere, optionally keeping one session (the one changing the password). */
  deleteSessions(userId: number, keep?: string) {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, keep ?? '');
  }
  async setPassword(userId: number, password: string) {
    this.db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(await bcrypt.hash(password, 10), userId);
  }
  userByEmail(email: string): User | null {
    return (this.db.prepare('SELECT id, username, email, banned, created_at, deleted_at, is_guest FROM users WHERE email = ? AND deleted_at IS NULL').get(email.trim().toLowerCase()) as User | undefined) ?? null;
  }
  /** Start a password reset. Returns the secret for the link (only its hash is stored), or null if one was sent
   *  in the last 2 minutes. Older unused links stop working. */
  createPasswordReset(userId: number, now = Date.now()): string | null {
    const last = this.db.prepare('SELECT MAX(created_at) AS t FROM password_resets WHERE user_id = ?').get(userId) as { t: number | null };
    if (last.t && now - last.t < 2 * 60_000) return null;
    this.db.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL').run(userId);
    this.db.prepare('DELETE FROM password_resets WHERE expires_at < ?').run(now - 864e5);
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(token), userId, now, now + RESET_MINUTES * 60_000);
    return token;
  }
  /** Is this reset link still good? Returns the account's username, or null. */
  checkPasswordReset(token: string, now = Date.now()): string | null {
    const row = this.db.prepare(`SELECT u.username FROM password_resets r JOIN users u ON u.id = r.user_id
      WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > ? AND u.deleted_at IS NULL`).get(sha256(token), now) as { username: string } | undefined;
    return row?.username ?? null;
  }
  /** Use a reset link: set the new password, end every login session, and make the link unusable. */
  async usePasswordReset(token: string, password: string, now = Date.now()): Promise<User | null> {
    const row = this.db.prepare(`SELECT r.user_id FROM password_resets r JOIN users u ON u.id = r.user_id
      WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > ? AND u.deleted_at IS NULL`).get(sha256(token), now) as { user_id: number } | undefined;
    if (!row) return null;
    // Claim the link first, so two requests at once can't both use it.
    if (this.db.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(now, sha256(token)).changes !== 1) return null;
    await this.setPassword(row.user_id, password);
    this.db.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL').run(row.user_id);
    this.deleteSessions(row.user_id);
    return this.userById(row.user_id);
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
        w.username AS white_name, b.username AS black_name, g.white_rating, g.black_rating, g.white_diff, g.black_diff, g.refunded,
        EXISTS (SELECT 1 FROM analysis a WHERE a.game_id = g.id AND a.review_status = 'open') AS under_review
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
