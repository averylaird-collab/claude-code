# Stakemate — phase 1 (free, rated play)

Phase 1 of the build plan: real accounts, live games on our own board, Glicko-2 ratings, rating-based matchmaking, friends and friend challenges, and Stockfish fair-play screening with a reviewer page. **No money yet.**

## Run it on your computer

You need [Node.js 22.5 or newer](https://nodejs.org). Stockfish is optional but needed for fair-play checks (`brew install stockfish` on a Mac, `sudo apt install stockfish` on Linux).

```sh
cd stakemate/app
npm install
ADMIN_USERNAMES=yourname npm run dev
```

Open http://localhost:5173. To play yourself, open a second browser (or a private window), sign up a second account, and press **Find an opponent** in both.

## Run it as a website

```sh
npm run build
ADMIN_USERNAMES=yourname npm start     # serves everything on port 3000
```

Or with Docker, which includes Stockfish:

```sh
docker build -t stakemate .
docker run -p 3000:3000 -v stakemate-data:/data -e ADMIN_USERNAMES=yourname stakemate
```

Any host that runs a Docker container with a disk attached works (for example Fly.io, Render or Railway). Put it behind HTTPS and set `PUBLIC_ORIGIN=https://your-domain` so only your site can open game connections.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `PORT` | 3000 | Web server port |
| `DB_FILE` | `data/stakemate.db` | Where accounts, games and ratings are stored (SQLite) |
| `ADMIN_USERNAMES` | none | Comma-separated usernames who can use the **Fair play** review page |
| `STOCKFISH_PATH` | auto-detected | Path to the Stockfish program |
| `ANALYSIS_DEPTH` | 12 | How deep Stockfish looks at each position after a game |
| `MAX_BAND` | 150 | Largest rating gap matchmaking will ever allow |
| `PUBLIC_ORIGIN` | none | In production, only accept game connections from this site |

## How it works

- `server/game.ts`: a live game. Clocks start after both first moves; no first move in 30 s aborts the game. The server checks every move with chess.js.
- `server/matchmaking.ts`: pairs players within 50 rating points, widening by 50 every 15 s, capped at `MAX_BAND`. Players queue at no lower than 100 below their peak rating (stops sandbagging).
- `server/glicko.ts`: Glicko-2 ratings, the system Lichess uses. A `?` after a rating means it is still settling.
- `server/analysis.ts`: after each game Stockfish measures each side's average centipawn loss and how often they played the engine's top move, skipping the opening and already-decided positions. `server/hub.ts` flags a game, or a pattern across a player's last 20 games, for human review. A flag never bans anyone by itself.
- `client/`: the React web app (Play, game board, Friends, Profile, Fair play review, Feedback).
- `server/bot.ts`: the computer opponent. Stockfish at ten levels (skill level, search depth and time limit rise with the level; levels 1 to 5 also mix in random moves so beginners can win). Computer games are never rated or saved, can be played with no clock, and use their own Stockfish process so they don't slow down fair-play checks.
- **Feedback:** every page has a Feedback button. Admins read messages on the Feedback page; each one is also written to the server log as a line starting `FEEDBACK`, so nothing is lost on hosts that wipe the database (such as Render's free plan).
- **Home screen:** the site has an app manifest and icons, so phones can add it to the home screen and open it full screen.

## Tests

```sh
npm test          # ratings, matchmaking, clocks, fair-play screen, and a full two-player game over the real server
npm run typecheck
```

## Known limits of phase 1

- Live games are kept in memory: restarting the server ends games in progress (finished games are saved).
- One server only; fine for a beta with friends, not for thousands of players.
- No email verification or password reset yet.
- The fair-play screen is a first version. Thresholds will need tuning on real games before cash play.
