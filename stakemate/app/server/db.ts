// SQLite storage using Node's built-in driver. Phase 1 only: the cash phase moves to PostgreSQL.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = DatabaseSync;

export function openDb(file = process.env.DB_FILE || 'data/stakemate.db'): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pass_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      banned INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ratings (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      perf TEXT NOT NULL,
      rating REAL NOT NULL, rd REAL NOT NULL, vol REAL NOT NULL,
      games INTEGER NOT NULL DEFAULT 0, peak REAL NOT NULL,
      PRIMARY KEY (user_id, perf)
    );
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      white_id INTEGER NOT NULL REFERENCES users(id),
      black_id INTEGER NOT NULL REFERENCES users(id),
      tc TEXT NOT NULL, perf TEXT NOT NULL, rated INTEGER NOT NULL, source TEXT NOT NULL,
      moves TEXT NOT NULL, result TEXT NOT NULL, reason TEXT NOT NULL,
      white_rating INTEGER NOT NULL, black_rating INTEGER NOT NULL,
      white_diff INTEGER NOT NULL DEFAULT 0, black_diff INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
      analysis_status TEXT NOT NULL DEFAULT 'pending'
    );
    CREATE INDEX IF NOT EXISTS games_white ON games(white_id, ended_at);
    CREATE INDEX IF NOT EXISTS games_black ON games(black_id, ended_at);
    CREATE TABLE IF NOT EXISTS analysis (
      game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      color TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      moves_analyzed INTEGER NOT NULL, acpl REAL NOT NULL, top1_rate REAL NOT NULL,
      flagged INTEGER NOT NULL, flag_reason TEXT NOT NULL DEFAULT '',
      review_status TEXT NOT NULL DEFAULT 'open',
      reviewed_by INTEGER, reviewed_at INTEGER,
      PRIMARY KEY (game_id, color)
    );
    CREATE TABLE IF NOT EXISTS friends (
      from_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (from_id, to_id)
    );
    CREATE TABLE IF NOT EXISTS puzzle_progress (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL, played INTEGER NOT NULL, solved INTEGER NOT NULL, streak INTEGER NOT NULL, best INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS arenas (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, tc TEXT NOT NULL,
      starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, status TEXT NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE TABLE IF NOT EXISTS arena_players (
      arena_id TEXT NOT NULL REFERENCES arenas(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      score INTEGER NOT NULL DEFAULT 0, games INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0,
      streak INTEGER NOT NULL DEFAULT 0, sheet TEXT NOT NULL DEFAULT '',
      paused INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL,
      PRIMARY KEY (arena_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS daily_puzzle (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      solved INTEGER NOT NULL,
      marks TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (user_id, day)
    );
    CREATE INDEX IF NOT EXISTS daily_by_day ON daily_puzzle(day);
    CREATE TABLE IF NOT EXISTS puzzle_attempts (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      puzzle_id TEXT NOT NULL,
      won INTEGER NOT NULL,
      rating_diff INTEGER NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (user_id, puzzle_id)
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id, created_at);
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      page TEXT,
      device TEXT,
      created_at INTEGER NOT NULL,
      done INTEGER NOT NULL DEFAULT 0
    );
    -- Fair play: which internet connections an account has used, stored only as a keyed hash (never the address).
    CREATE TABLE IF NOT EXISTS user_networks (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      net TEXT NOT NULL,
      last_seen INTEGER NOT NULL,
      PRIMARY KEY (user_id, net)
    );
    CREATE INDEX IF NOT EXISTS user_networks_net ON user_networks(net);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- Camera-checked matches: webcam and screen pictures taken during the game, for fair-play review only.
    CREATE TABLE IF NOT EXISTS proctor_snaps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      kind TEXT NOT NULL,         -- 'cam' or 'screen'
      at INTEGER NOT NULL,        -- server time
      ply INTEGER NOT NULL,       -- moves played so far
      ok INTEGER NOT NULL,        -- the browser's own check passed (camera not covered, no second screen)
      note TEXT NOT NULL DEFAULT '',
      data BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS proctor_game ON proctor_snaps(game_id, at);
    CREATE INDEX IF NOT EXISTS proctor_at ON proctor_snaps(at);
    -- A suspended player's one appeal per suspension, decided by a reviewer.
    CREATE TABLE IF NOT EXISTS appeals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      banned_at INTEGER NOT NULL,      -- which suspension it is about
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', -- open, upheld, overturned
      decided_by INTEGER, decided_at INTEGER, note TEXT,
      UNIQUE (user_id, banned_at)
    );
    -- Signs for a reviewer that are about an account rather than a game, e.g. a new account on a suspended player's connection.
    CREATE TABLE IF NOT EXISTS account_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      other_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', -- open, dismissed, suspended
      UNIQUE (user_id, other_id, kind)
    );
  `);
  // Columns added after launch (SQLite has no ADD COLUMN IF NOT EXISTS).
  const cols = new Set((db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map(c => c.name));
  if (!cols.has('terms_version')) db.exec('ALTER TABLE users ADD COLUMN terms_version TEXT');
  if (!cols.has('terms_accepted_at')) db.exec('ALTER TABLE users ADD COLUMN terms_accepted_at INTEGER');
  if (!cols.has('deleted_at')) db.exec('ALTER TABLE users ADD COLUMN deleted_at INTEGER');
  const addCols = (table: string, defs: Record<string, string>) => {
    const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name));
    for (const [name, def] of Object.entries(defs)) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  };
  // Seconds per move (server-measured) and how often each player left the game page on their own move.
  addCols('games', { times: "TEXT NOT NULL DEFAULT '[]'", white_blurs: 'INTEGER NOT NULL DEFAULT 0', black_blurs: 'INTEGER NOT NULL DEFAULT 0', refunded: 'INTEGER NOT NULL DEFAULT 0' });
  // Extra fair-play measurements, as JSON, shown to reviewers.
  addCols('analysis', { details: "TEXT NOT NULL DEFAULT '{}'" });
  addCols('games', { camera: 'INTEGER NOT NULL DEFAULT 0' });
  addCols('games', { review: 'TEXT' });
  addCols('games', { arena_id: 'TEXT' }); // the arena tournament a game was part of // game review for players (server/review.ts), JSON
  // When the player confirmed they are 18+ and agreed to camera recording.
  addCols('users', { camera_consent_at: 'INTEGER' });
  // The current suspension: when, why (shown to the player), who decided, and the game it was about.
  addCols('users', { is_guest: 'INTEGER NOT NULL DEFAULT 0' });
  addCols('users', { banned_at: 'INTEGER', ban_reason: 'TEXT', banned_by: 'INTEGER', ban_game: 'TEXT' });
  return db;
}
