// HTTP routes and the WebSocket endpoint.
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { openDb, type DB } from './db.ts';
import { Store, USERNAME_RE, EMAIL_RE, APPEAL_DAYS, RESET_MINUTES, type User } from './store.ts';
import { sendMail, resetEmail, publicUrl } from './mail.ts';
import { Puzzles } from './puzzles.ts';
import { Daily } from './daily.ts';
import { Hub } from './hub.ts';
import type { ArenaRow } from './arena.ts';
import { isTimeControl } from '../shared/protocol.ts';
import { expectedAcpl } from './analysis.ts';
import { scores } from './fairplay.ts';

const COOKIE = 'sm_session';
const prod = () => process.env.NODE_ENV === 'production';
const admins = () => (process.env.ADMIN_USERNAMES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
export const isAdmin = (u: User | null) => !!u && admins().includes(u.username.toLowerCase());

function readCookie(header: string | undefined, name: string) {
  for (const part of (header || '').split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return decodeURIComponent(v.join('=')); }
  return undefined;
}

/** Tiny fixed-window limiter, per IP and route group. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'x', now = Date.now(), h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++h.n > max) return void res.status(429).json({ error: 'Too many attempts. Please wait a while and try again.' });
    next();
  };
}

export interface App { server: Server; hub: Hub; store: Store; db: DB; close(): Promise<void> }

export function createApp(dbFile?: string): App {
  const db = openDb(dbFile), store = new Store(db), hub = new Hub(store);
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));

  const userOf = (req: Request) => store.userForSession(readCookie(req.headers.cookie, COOKIE));
  const auth = (req: Request, res: Response, next: NextFunction) => {
    const u = userOf(req); if (!u) return void res.status(401).json({ error: 'Please log in.' });
    (req as Request & { user: User }).user = u; next();
  };
  const me = (req: Request) => (req as Request & { user: User }).user;
  /** Friends, camera matches and appeals need a real account, not a guest one. */
  const member = (req: Request, res: Response, next: NextFunction) => {
    if (me(req).is_guest) return void res.status(403).json({ error: 'Create a free account to use this.' });
    next();
  };
  const setSession = (res: Response, userId: number) => (store.noteNetwork(userId, res.req.ip), res.cookie(COOKIE, store.createSession(userId), { httpOnly: true, sameSite: 'lax', secure: prod(), maxAge: 30 * 864e5, path: '/' }));
  const profile = (u: User) => ({ id: u.id, username: u.username, guest: !!u.is_guest, banned: !!u.banned, admin: isAdmin(u), suspension: store.suspension(u.id),
    ratings: { blitz: store.ratingView(u.id, 'blitz'), rapid: store.ratingView(u.id, 'rapid') } });

  // ----- accounts -----
  const authLimit = limiter(10, 60_000);
  // New accounts per connection per hour: enough for friends sharing Wi-Fi, too few for a farm of second accounts.
  const signupLimit = limiter(Number(process.env.SIGNUP_LIMIT) || 8, 60 * 60_000);
  // Play without an account: a guest gets a made-up name and can play the computer and casual games.
  const guestLimit = limiter(Number(process.env.GUEST_LIMIT) || 20, 60 * 60_000);
  app.post('/api/guest', authLimit, guestLimit, (req, res) => {
    if (req.body?.agree !== true) return void res.status(400).json({ error: 'Please confirm you are at least 13 and agree to the Terms and Privacy Policy.' });
    const u = store.createGuest();
    setSession(res, u.id); res.json(profile(u));
  });
  // A guest creates a real account and keeps their games.
  app.post('/api/guest/claim', auth, authLimit, async (req, res) => {
    if (!me(req).is_guest) return void res.status(400).json({ error: 'You already have an account.' });
    const { username, email, password, agree } = req.body ?? {};
    if (agree !== true) return void res.status(400).json({ error: 'Please confirm you are at least 13 and agree to the Terms and Privacy Policy.' });
    if (typeof username !== 'string' || !USERNAME_RE.test(username) || /^guest-/i.test(username)) return void res.status(400).json({ error: "Usernames are 3 to 20 letters, numbers, _ or -, starting with a letter or number, and can't start with \"Guest-\"." });
    if (typeof email !== 'string' || !EMAIL_RE.test(email) || email.length > 200) return void res.status(400).json({ error: 'Enter a valid email address.' });
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) return void res.status(400).json({ error: 'Passwords need at least 8 characters.' });
    if (store.userByName(username)) return void res.status(409).json({ error: 'That username is taken.' });
    try { res.json(profile(await store.claimGuest(me(req).id, username, email, password))); }
    catch { res.status(409).json({ error: 'An account with that email already exists.' }); }
  });
  app.post('/api/signup', authLimit, signupLimit, async (req, res) => {
    const { username, email, password, agree } = req.body ?? {};
    if (agree !== true) return void res.status(400).json({ error: 'Please confirm you are at least 13 and agree to the Terms and Privacy Policy.' });
    if (typeof username !== 'string' || !USERNAME_RE.test(username) || /^guest-/i.test(username)) return void res.status(400).json({ error: "Usernames are 3 to 20 letters, numbers, _ or -, starting with a letter or number, and can't start with \"Guest-\"." });
    if (typeof email !== 'string' || !EMAIL_RE.test(email) || email.length > 200) return void res.status(400).json({ error: 'Enter a valid email address.' });
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) return void res.status(400).json({ error: 'Passwords need at least 8 characters.' });
    if (store.userByName(username)) return void res.status(409).json({ error: 'That username is taken.' });
    try {
      const u = await store.createUser(username, email, password);
      setSession(res, u.id); res.json(profile(u));
    } catch { res.status(409).json({ error: 'An account with that email already exists.' }); }
  });
  app.post('/api/login', authLimit, async (req, res) => {
    const { login, password } = req.body ?? {};
    if (typeof login !== 'string' || typeof password !== 'string') return void res.status(400).json({ error: 'Enter your username or email and password.' });
    const u = await store.checkLogin(login.trim(), password);
    if (!u) return void res.status(401).json({ error: 'Wrong username, email or password.' });
    setSession(res, u.id); res.json(profile(u));
  });
  app.post('/api/logout', (req, res) => {
    const t = readCookie(req.headers.cookie, COOKIE);
    // A guest can't log back in, so leaving ends the guest account (its finished games stay, under an anonymous name).
    const u = userOf(req);
    if (u?.is_guest) { hub.removeUser(u.id); store.deleteAccount(u.id); }
    else if (t) store.deleteSession(t);
    res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true });
  });
  app.get('/api/me', auth, (req, res) => res.json(profile(me(req))));

  // ----- passwords -----
  const goodPassword = (p: unknown): p is string => typeof p === 'string' && p.length >= 8 && p.length <= 200;
  const forgotLimit = limiter(5, 15 * 60_000);
  // Always the same answer, whether or not the email has an account, so this can't be used to find out who plays here.
  app.post('/api/password/forgot', forgotLimit, (req, res) => {
    const { email } = req.body ?? {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim()) || email.length > 200) return void res.status(400).json({ error: 'Enter the email address on your account.' });
    const u = store.userByEmail(email);
    const token = u && store.createPasswordReset(u.id);
    if (u && token) {
      const link = `${publicUrl()}/#/reset/${token}`;
      // Not awaited: answering at once keeps the reply time the same for addresses with and without an account.
      sendMail({ to: u.email, ...resetEmail(u.username, link) }).catch(e => console.error('Password reset email failed:', (e as Error).message));
    }
    res.json({ ok: true, minutes: RESET_MINUTES });
  });
  app.get('/api/password/reset/:token', forgotLimit, (req, res) => {
    const username = store.checkPasswordReset(req.params.token);
    if (!username) return void res.status(410).json({ error: 'This reset link has expired or was already used. Ask for a new one from the login page.' });
    res.json({ username });
  });
  app.post('/api/password/reset', authLimit, async (req, res) => {
    const { token, password } = req.body ?? {};
    if (!goodPassword(password)) return void res.status(400).json({ error: 'Passwords need at least 8 characters.' });
    const u = typeof token === 'string' ? await store.usePasswordReset(token, password) : null;
    if (!u) return void res.status(410).json({ error: 'This reset link has expired or was already used. Ask for a new one from the login page.' });
    setSession(res, u.id); res.json(profile(u));
  });
  app.post('/api/password/change', auth, authLimit, async (req, res) => {
    const { current, password } = req.body ?? {};
    if (typeof current !== 'string' || !(await store.checkPassword(me(req).id, current))) return void res.status(403).json({ error: 'Your current password is wrong.' });
    if (!goodPassword(password)) return void res.status(400).json({ error: 'Passwords need at least 8 characters.' });
    await store.setPassword(me(req).id, password);
    store.deleteSessions(me(req).id, readCookie(req.headers.cookie, COOKIE));
    res.json({ ok: true });
  });
  // Public settings the legal pages need.
  app.get('/api/config', (_req, res) => res.json({ contactEmail: process.env.CONTACT_EMAIL || null }));
  app.post('/api/account/delete', auth, authLimit, async (req, res) => {
    const u = me(req);
    if (typeof req.body?.password !== 'string' || !(await store.checkPassword(u.id, req.body.password))) return void res.status(401).json({ error: 'That password is not right.' });
    hub.removeUser(u.id);
    store.deleteAccount(u.id);
    res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true });
  });

  // ----- profiles and games -----
  // ----- puzzles: progress saved to the account -----
  const puzzles = new Puzzles(db);
  app.get('/api/puzzles/progress', auth, (req, res) => res.json(puzzles.progress(me(req).id)));
  app.post('/api/puzzles/result', auth, limiter(120, 60_000), (req, res) => {
    const { id, won } = req.body ?? {};
    const r = typeof id === 'string' && typeof won === 'boolean' ? puzzles.result(me(req).id, id, won) : null;
    if (!r) return void res.status(400).json({ error: 'Unknown puzzle.' });
    res.json(r);
  });
  // ----- arena tournaments -----
  app.get('/api/arenas', auth, (req, res) => {
    hub.arenas.ensureScheduled();
    const list = (rows: ArenaRow[]) => rows.map(a => hub.arenas.view(a.id, 3)!);
    res.json({ open: list(hub.arenas.open()), recent: list(hub.arenas.recent()), mine: hub.arenas.activeFor(me(req).id) });
  });
  app.get('/api/arenas/:id', auth, (req, res) => {
    const v = hub.arenas.view(String(req.params.id));
    if (!v) return void res.status(404).json({ error: 'Arena not found.' });
    res.json(v);
  });
  // ----- the daily puzzle -----
  const daily = new Daily(db);
  app.get('/api/daily', auth, (req, res) => res.json(daily.view(me(req).id)));
  app.post('/api/daily', auth, limiter(20, 60_000), (req, res) => {
    const { day, solved, marks } = req.body ?? {};
    const r = typeof day === 'string' && typeof solved === 'boolean' && typeof marks === 'string' ? daily.submit(me(req).id, day, solved, marks) : 'bad';
    if (r === 'stale') return void res.status(409).json({ error: "A new daily puzzle has started. Here's today's." });
    if (r === 'bad') return void res.status(400).json({ error: 'That result doesn\'t fit the puzzle.' });
    res.json(daily.view(me(req).id));
  });
  app.post('/api/puzzles/import', auth, limiter(5, 60_000), (req, res) => {
    puzzles.importLocal(me(req).id, req.body ?? {});
    res.json(puzzles.progress(me(req).id));
  });

  app.get('/api/users/:name', auth, (req, res) => {
    const u = store.userByName(String(req.params.name));
    if (!u) return void res.status(404).json({ error: 'No player with that name.' });
    res.json({ ...profile(u), admin: undefined, suspension: undefined, deleted: !!u.deleted_at, online: hub.isOnline(u.id), joined: u.created_at, games: store.recentGames(u.id),
      puzzles: (({ rating, played, solved, best }) => ({ rating, played, solved, best }))(puzzles.progress(u.id)) });
  });
  app.get('/api/games/:id', auth, (req, res) => {
    const live = hub.games.get(String(req.params.id));
    // A finished game stays in memory for a minute; once it's saved, answer with the saved copy (it has the review status).
    if (live && (live.status === 'started' || live.source === 'bot')) return void res.json({ live: true, game: live.view() });
    const g = db.prepare(`SELECT g.*, w.username AS white_name, b.username AS black_name FROM games g
      JOIN users w ON w.id = g.white_id JOIN users b ON b.id = g.black_id WHERE g.id = ?`).get(String(req.params.id));
    if (!g) return live ? void res.json({ live: true, game: live.view() }) : void res.status(404).json({ error: 'Game not found.' });
    const underReview = !!db.prepare("SELECT 1 FROM analysis WHERE game_id = ? AND review_status = 'open'").get(String(req.params.id));
    const row = g as { review?: string | null; analysis_status?: string };
    // The game review (server/review.ts) once Stockfish has been through the game; until then, whether one is coming.
    const review = row.review ? JSON.parse(row.review) : null;
    res.json({ live: false, game: { ...g, review, review_pending: !review && row.analysis_status !== 'skipped' ? 1 : 0, under_review: underReview ? 1 : 0 } });
  });

  // ----- friends -----
  app.get('/api/friends', auth, member, (req, res) => {
    const uid = me(req).id, rows = store.friendRows(uid);
    const other = (r: (typeof rows)[number]) => (r.from_id === uid ? { id: r.to_id, name: r.to_name } : { id: r.from_id, name: r.from_name });
    res.json({
      friends: rows.filter(r => r.status === 'accepted').map(r => { const o = other(r); return { ...o, online: hub.isOnline(o.id), playing: !!hub.activeGame(o.id), blitz: store.ratingView(o.id, 'blitz').rating }; }),
      incoming: rows.filter(r => r.status === 'pending' && r.to_id === uid).map(other),
      outgoing: rows.filter(r => r.status === 'pending' && r.from_id === uid).map(other),
    });
  });
  app.post('/api/friends', auth, member, limiter(30, 60_000), (req, res) => {
    const target = typeof req.body?.username === 'string' ? store.userByName(req.body.username.trim()) : null;
    if (!target || target.deleted_at || target.is_guest) return void res.status(404).json({ error: 'No player with that username.' });
    if (target.id === me(req).id) return void res.status(400).json({ error: "You can't add yourself." });
    res.json({ status: store.requestFriend(me(req).id, target.id) });
  });
  app.post('/api/friends/:id/accept', auth, member, (req, res) => res.json({ ok: store.acceptFriend(me(req).id, Number(req.params.id)) }));
  app.delete('/api/friends/:id', auth, (req, res) => { store.removeFriend(me(req).id, Number(req.params.id)); res.json({ ok: true }); });

  // ----- site stats for the lobby -----
  app.get('/api/stats', auth, (_req, res) => res.json(hub.stats()));

  // ----- tester feedback -----
  const KINDS = ['bug', 'idea', 'confusing', 'other'];
  app.post('/api/feedback', auth, limiter(10, 60_000), (req, res) => {
    const { kind, message, page, device } = req.body ?? {};
    if (!KINDS.includes(kind)) return void res.status(400).json({ error: 'Pick what kind of feedback this is.' });
    if (typeof message !== 'string' || !message.trim() || message.length > 2000) return void res.status(400).json({ error: 'Write a message (up to 2,000 characters).' });
    const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : null);
    db.prepare('INSERT INTO feedback (user_id, kind, message, page, device, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(me(req).id, kind, message.trim(), clip(page, 200), clip(device, 300), Date.now());
    // Also written to the server log, so it survives on hosts that wipe the database (Render's free plan).
    console.log(`FEEDBACK [${kind}] from ${me(req).username} on ${clip(page, 200) ?? '?'}: ${message.trim().replace(/\s+/g, ' ')}`);
    res.json({ ok: true });
  });

  // ----- fair-play review (admins only) -----
  const admin = (req: Request, res: Response, next: NextFunction) => (isAdmin(me(req)) ? next() : void res.status(403).json({ error: 'Reviewers only.' }));
  // Admins can start an arena whenever they like (for a test night with friends), as well as the hourly ones.
  app.post('/api/arenas', auth, admin, (req, res) => {
    const { tc, minutes, startsIn } = req.body ?? {};
    if (!isTimeControl(tc) || ![15, 30, 45, 60].includes(minutes) || ![0, 2, 5, 10, 15, 30].includes(startsIn)) return void res.status(400).json({ error: 'Pick a clock, a length and a start time.' });
    const a = hub.arenas.create({ tc, minutes, startsAt: Date.now() + startsIn * 60_000, by: me(req).id });
    res.json(hub.arenas.view(a.id));
  });

  app.get('/api/review', auth, admin, (_req, res) => {
    const flags = db.prepare(`SELECT a.*, u.username, u.banned, g.tc, g.result, g.ended_at, g.white_rating, g.black_rating, g.moves, g.camera,
        w.username AS white_name, b.username AS black_name
      FROM analysis a JOIN users u ON u.id = a.user_id JOIN games g ON g.id = a.game_id JOIN users w ON w.id = g.white_id JOIN users b ON b.id = g.black_id
      WHERE a.flagged = 1 ORDER BY (a.review_status = 'open') DESC, g.ended_at DESC LIMIT 100`).all() as Record<string, unknown>[];
    // Each flagged player's record across their last 20 analysed games, so one lucky game isn't judged alone.
    const history = db.prepare(`SELECT COUNT(*) AS games, AVG(acpl) AS acpl, AVG(top1_rate) AS top1, SUM(flagged) AS flags
      FROM (SELECT a.* FROM analysis a JOIN games g ON g.id = a.game_id WHERE a.user_id = ? AND a.moves_analyzed >= 10 ORDER BY g.ended_at DESC LIMIT 20)`);
    res.json({ flags: flags.map(f => {
      const recent = hub.recentEvidence(f.user_id as number);
      return { ...f, rating: f.color === 'w' ? f.white_rating : f.black_rating, details: JSON.parse(String(f.details || '{}')),
        expectedAcpl: Math.round(expectedAcpl(Number(f.color === 'w' ? f.white_rating : f.black_rating))), history: history.get(f.user_id as number),
        recent: { games: recent.games, z: Math.round(scores(recent.evidence).z * 10) / 10 } };
    }) });
  });
  app.post('/api/review/:gameId/:color', auth, admin, (req, res) => {
    const { action } = req.body ?? {};
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    if (!['clear', 'ban'].includes(action)) return void res.status(400).json({ error: 'Choose clear or ban.' });
    const row = db.prepare('SELECT user_id, flag_reason FROM analysis WHERE game_id = ? AND color = ? AND flagged = 1').get(String(req.params.gameId), String(req.params.color)) as { user_id: number; flag_reason: string } | undefined;
    if (!row) return void res.status(404).json({ error: 'Flag not found.' });
    db.prepare('UPDATE analysis SET review_status = ?, reviewed_by = ?, reviewed_at = ? WHERE game_id = ? AND color = ?')
      .run(action === 'ban' ? 'banned' : 'cleared', me(req).id, Date.now(), String(req.params.gameId), String(req.params.color));
    let refunded = 0;
    if (action === 'ban') {
      const team = /internet connection|win-trading/.test(row.flag_reason);
      const reason = (team ? 'Fair-play violation: working with another account to win games or rating.' : 'Fair-play violation: help from a chess engine or another person during your games.') + (note ? ` ${note}` : '');
      store.suspend(row.user_id, reason, me(req).id, String(req.params.gameId));
      hub.queue.leave(row.user_id); refunded = store.refundVictims(row.user_id);
    }
    res.json({ ok: true, refunded });
  });

  // ----- suspensions and appeals -----
  app.post('/api/appeal', auth, member, limiter(5, 60 * 60_000), (req, res) => {
    const s = store.suspension(me(req).id);
    if (!s) return void res.status(400).json({ error: 'Your account is not suspended.' });
    if (s.appeal) return void res.status(409).json({ error: 'You have already appealed this suspension.' });
    if (Date.now() > s.appealUntil) return void res.status(400).json({ error: `Appeals must be sent within ${APPEAL_DAYS} days of the suspension.` });
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (message.length < 20 || message.length > 2000) return void res.status(400).json({ error: 'Explain what happened in 20 to 2,000 characters.' });
    db.prepare('INSERT INTO appeals (user_id, banned_at, message, created_at) VALUES (?, ?, ?, ?)').run(me(req).id, s.at, message, Date.now());
    res.json({ ok: true });
  });
  app.get('/api/appeals', auth, admin, (_req, res) => {
    const rows = db.prepare(`SELECT a.*, u.username, u.ban_reason, u.ban_game, u.banned_by, r.username AS banned_by_name, d.username AS decided_by_name
      FROM appeals a JOIN users u ON u.id = a.user_id LEFT JOIN users r ON r.id = u.banned_by LEFT JOIN users d ON d.id = a.decided_by
      ORDER BY (a.status = 'open') DESC, a.created_at DESC LIMIT 100`).all() as ({ user_id: number } & Record<string, unknown>)[];
    const flags = db.prepare(`SELECT a.game_id, a.flag_reason, a.review_status, g.tc, g.ended_at FROM analysis a JOIN games g ON g.id = a.game_id
      WHERE a.user_id = ? AND a.flagged = 1 ORDER BY g.ended_at DESC LIMIT 10`);
    res.json({ appeals: rows.map(r => ({ ...r, flags: flags.all(r.user_id) })) });
  });
  app.post('/api/appeals/:id', auth, admin, (req, res) => {
    const { action } = req.body ?? {};
    if (!['overturn', 'uphold'].includes(action)) return void res.status(400).json({ error: 'Choose overturn or uphold.' });
    const a = db.prepare(`SELECT a.*, u.banned_by FROM appeals a JOIN users u ON u.id = a.user_id WHERE a.id = ?`).get(Number(req.params.id)) as
      { id: number; user_id: number; status: string; banned_by: number | null } | undefined;
    if (!a) return void res.status(404).json({ error: 'Appeal not found.' });
    if (a.status !== 'open') return void res.status(409).json({ error: 'This appeal has already been decided.' });
    // A fresh pair of eyes: whoever suspended the player doesn't decide the appeal, unless they are the only reviewer.
    if (a.banned_by === me(req).id && admins().length > 1) return void res.status(403).json({ error: 'A different reviewer must decide this appeal.' });
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 1000) : '';
    db.prepare('UPDATE appeals SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?')
      .run(action === 'overturn' ? 'overturned' : 'upheld', me(req).id, Date.now(), note || null, a.id);
    if (action === 'overturn') store.restore(a.user_id);
    res.json({ ok: true });
  });
  // Accounts that may belong to a suspended player (same internet connection).
  app.get('/api/alerts', auth, admin, (_req, res) => {
    res.json({ alerts: db.prepare(`SELECT al.*, u.username, u.banned, u.created_at AS joined, o.username AS other_name, o.ban_reason AS other_reason
      FROM account_alerts al JOIN users u ON u.id = al.user_id JOIN users o ON o.id = al.other_id
      WHERE al.status = 'open' AND u.deleted_at IS NULL ORDER BY al.created_at DESC LIMIT 100`).all() });
  });
  app.post('/api/alerts/:id', auth, admin, (req, res) => {
    const { action } = req.body ?? {};
    if (!['suspend', 'dismiss'].includes(action)) return void res.status(400).json({ error: 'Choose suspend or dismiss.' });
    const al = db.prepare('SELECT al.*, o.username AS other_name FROM account_alerts al JOIN users o ON o.id = al.other_id WHERE al.id = ?').get(Number(req.params.id)) as
      { id: number; user_id: number; other_name: string } | undefined;
    if (!al) return void res.status(404).json({ error: 'Alert not found.' });
    db.prepare('UPDATE account_alerts SET status = ? WHERE id = ?').run(action === 'suspend' ? 'suspended' : 'dismissed', al.id);
    if (action === 'suspend') {
      store.suspend(al.user_id, 'One account per person: this looks like a second account of a suspended player. If it isn\'t, appeal and tell us who you are.', me(req).id);
      hub.queue.leave(al.user_id);
    }
    res.json({ ok: true });
  });

  // ----- camera-checked matches -----
  app.post('/api/proctor/consent', auth, member, (req, res) => {
    if (req.body?.adult !== true || req.body?.agree !== true) return void res.status(400).json({ error: 'Confirm you are 18 or older and agree to the camera recording.' });
    store.setCameraConsent(me(req).id); res.json({ ok: true });
  });
  // One JPEG picture of the player's camera or screen, taken by their browser during the game.
  app.post('/api/proctor/:gameId/snap', express.raw({ type: 'image/jpeg', limit: '400kb' }), auth, (req, res) => {
    const kind = req.query.kind, data = req.body;
    if (kind !== 'cam' && kind !== 'screen') return void res.status(400).json({ error: 'Unknown picture.' });
    if (!Buffer.isBuffer(data) || data.length < 100 || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) return void res.status(400).json({ error: 'Send a JPEG picture.' });
    const note = typeof req.query.note === 'string' ? req.query.note.slice(0, 80) : '';
    const err = hub.proctorSnap(me(req), String(req.params.gameId), kind, req.query.ok === '1', note, data);
    if (err) return void res.status(err.status).json({ error: err.error });
    res.json({ ok: true });
  });
  // Reviewers: recent camera-checked games, the pictures of one game, and one picture.
  app.get('/api/proctor', auth, admin, (_req, res) => {
    res.json({ games: db.prepare(`SELECT g.id, g.tc, g.result, g.reason, g.ended_at, w.username AS white_name, b.username AS black_name,
        (SELECT COUNT(*) FROM proctor_snaps s WHERE s.game_id = g.id) AS snaps
      FROM games g JOIN users w ON w.id = g.white_id JOIN users b ON b.id = g.black_id WHERE g.camera = 1 ORDER BY g.ended_at DESC LIMIT 50`).all() });
  });
  app.get('/api/proctor/snap/:id', auth, admin, (req, res) => {
    const row = db.prepare('SELECT data FROM proctor_snaps WHERE id = ?').get(Number(req.params.id)) as { data: Uint8Array } | undefined;
    if (!row) return void res.status(404).json({ error: 'Picture not found (pictures are deleted after 30 days).' });
    res.set({ 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' }).send(Buffer.from(row.data));
  });
  app.get('/api/proctor/:gameId', auth, admin, (req, res) => {
    const id = String(req.params.gameId);
    const g = db.prepare(`SELECT g.id, g.tc, g.result, g.reason, g.moves, g.started_at, g.ended_at, g.white_id, g.black_id, g.white_rating, g.black_rating,
        w.username AS white_name, b.username AS black_name FROM games g JOIN users w ON w.id = g.white_id JOIN users b ON b.id = g.black_id WHERE g.id = ?`).get(id) as
      { white_id: number } & Record<string, unknown> | undefined;
    const live = hub.games.get(id);
    if (!g && !live) return void res.status(404).json({ error: 'Game not found.' });
    const whiteId = g ? g.white_id : live!.white.id;
    const snaps = (db.prepare('SELECT id, user_id, kind, at, ply, ok, note FROM proctor_snaps WHERE game_id = ? ORDER BY at').all(id) as { user_id: number }[])
      .map(s => ({ ...s, color: s.user_id === whiteId ? 'w' : 'b' }));
    res.json({ game: g ?? { id, live: true, white_name: live!.white.name, black_name: live!.black.name, tc: live!.tcKey, moves: live!.moves.join(' '), started_at: live!.startedAt }, snaps });
  });

  app.get('/api/feedback', auth, admin, (_req, res) => {
    res.json({ feedback: db.prepare(`SELECT f.*, u.username FROM feedback f JOIN users u ON u.id = f.user_id ORDER BY f.done, f.created_at DESC LIMIT 500`).all() });
  });
  app.post('/api/feedback/:id/done', auth, admin, (req, res) => {
    db.prepare('UPDATE feedback SET done = ? WHERE id = ?').run(req.body?.done === false ? 0 : 1, Number(req.params.id));
    res.json({ ok: true });
  });

  // ----- the built browser app -----
  const dist = join(import.meta.dirname, '..', 'client', 'dist');
  if (existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|ws).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
  }

  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  // Heartbeat: ping every 25 s so hosting proxies don't drop quiet connections, and close ones that stopped answering.
  const alive = new WeakMap<object, boolean>();
  wss.on('connection', ws => { alive.set(ws, true); ws.on('pong', () => alive.set(ws, true)); });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) { if (alive.get(ws) === false) { ws.terminate(); continue; } alive.set(ws, false); ws.ping(); }
  }, 25_000);
  heartbeat.unref();
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws') return socket.destroy();
    if (prod() && process.env.PUBLIC_ORIGIN && req.headers.origin !== process.env.PUBLIC_ORIGIN) return socket.destroy();
    const user = store.userForSession(readCookie(req.headers.cookie, COOKIE));
    if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    // Same rule as Express's 'trust proxy 1': the address added by the host's proxy, else the direct connection.
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',').map(x => x.trim()).filter(Boolean);
    store.noteNetwork(user.id, prod() && fwd.length ? fwd[fwd.length - 1] : req.socket.remoteAddress);
    wss.handleUpgrade(req, socket, head, ws => { wss.emit('connection', ws, req); hub.connect(user, ws); });
  });

  return {
    server, hub, store, db,
    close: async () => { clearInterval(heartbeat); for (const c of wss.clients) c.terminate(); await hub.close(); await new Promise(r => server.close(r)); db.close(); },
  };
}
