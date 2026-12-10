# Prizemate — phase 1 (free, rated play)

(Formerly Stakemate. The folder, database file and Docker names still say `stakemate` so existing setups keep working.)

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
| `SIGNUP_LIMIT` | 8 | New accounts allowed per connection per hour |
| `PROCTOR_MAX_MB` | 200 | Most space camera-match pictures may use; the oldest are deleted first (pictures under review are kept) |
| `RESEND_API_KEY` | none | Key for [Resend](https://resend.com), used to send password reset emails. Without it, the email (with its reset link) is written to the server log instead, so the owner can pass it on by hand |
| `EMAIL_FROM` | `Prizemate <onboarding@resend.dev>` | Sender of those emails. Resend's test sender can only email the Resend account's own address; to email players, verify a domain you own in Resend and use an address on it |
| `PUBLIC_URL` | `RENDER_EXTERNAL_URL` | The site's address, used in links inside emails. Render sets `RENDER_EXTERNAL_URL` itself; set this if you add your own domain |
| `CONTACT_EMAIL` | none | Email address shown on the Terms and Privacy pages. Without it, those pages point people to the Feedback button |

## How it works

- `server/game.ts`: a live game. Clocks start after both first moves; no first move in 30 s aborts the game. The server checks every move with chess.js.
- `server/matchmaking.ts`: pairs players within 50 rating points, widening by 50 every 15 s, capped at `MAX_BAND`. Players queue at no lower than 100 below their peak rating (stops sandbagging).
- `server/glicko.ts`: Glicko-2 ratings, the system Lichess uses. A `?` after a rating means it is still settling.
- **Fair play** (`server/analysis.ts`, `server/fairplay.ts`): after each rated game Stockfish looks at every position (top 3 moves, depth 12). For each move it records whether the player found the top move, how much winning chance they gave away, and how clear the best move was. A model fitted on real human games (`server/fairplay-model.json`) says what an honest player of that rating would do; the difference becomes an *evidence score* (0 = typical). One game flags at 3.0, the player's last 20 games added together at 3.5. Players with fewer than 10 rated games are judged as at least 1900, so a strong newcomer isn't mistaken for a cheater. A player isn't flagged again for a pattern while a flag is open or soon after a reviewer cleared them. The original blatant-engine rule stays as a backstop. Suspending a cheater gives their opponents back the rating they lost to them in the last 30 days. Reviewers also see think times and how often the player left the game page on their move. A flag never bans anyone by itself.
- **Collusion and abuse:** only 3 rated games a day between the same two players; the winner of each game is checked for sharing an internet connection with the loser (stored as a keyed hash, never the address) and for a run of quick one-sided wins (win-trading). Aborting 3 queue games within an hour pauses matchmaking for 10 minutes. Sign-ups are limited per connection (`SIGNUP_LIMIT`, default 8 an hour). A bad or oversized message closes only that connection.
- **Camera-checked matches (optional, computer only, 18+):** players turn on their webcam and share their entire screen (no second monitor, checked with `screen.isExtended` where the browser supports it) and confirm consent once. They are matched only with other camera players, or challenge a friend with the camera switch on. During the game the browser sends a small camera picture and a screen picture every 10 s, plus a screen picture when the player leaves the page (`POST /api/proctor/:gameId/snap`, JPEG only, players of that game only, at most one per kind every 2 s). A side with no good pictures for 20 s is warned (both players see it); at 45 s it loses, or the game is aborted before the first two moves. Pictures are stored in SQLite (`proctor_snaps`), shown to reviewers on the Fair play page (**Camera-checked games**, and a link from any flag), deleted after 30 days or when over `PROCTOR_MAX_MB`, kept while a game is under review and for 180 days after a suspension, and deleted with the account. No sound, no face recognition. When cash matches arrive, require it from `CAMERA.highStakesUsd` ($100) in `shared/protocol.ts`.
- **Guests:** "Play as a guest" (`POST /api/guest`, at most `GUEST_LIMIT` (20) per connection per hour) makes an account named like `Guest-482913` with no email or password. Guests play the computer and casual games only: casual queue entries never pair with rated ones, may pair across 400 points, and never change ratings. Registered players can pick Rated or Casual on the Play page. Guests can't use friends, camera matches or appeals. `#/join` (`POST /api/guest/claim`) turns a guest into a real account and keeps its games. Logging out ends a guest account; guests with no games against people are deleted once their login expires.
- **Puzzles (`#/puzzles`):** 1,432 puzzles from the Lichess puzzle database (CC0), picked by `scripts/make-puzzles.py` (well-liked, well-tested, 70 per 100 rating points from about 550 to 2700) into `client/public/puzzles.json`. As in Lichess, the first move is the opponent's; any checkmating move also counts. Puzzle rating, streak and recently seen puzzles are saved to the account (`server/puzzles.ts`, tables `puzzle_progress` and `puzzle_attempts`), separate from game ratings. The server scores each try from the puzzle's own rating, so the score can't be faked, and a repeat try of a puzzle doesn't count. Progress kept in the browser by older versions (`sm.puzzles`) is imported once into an account with none. Guests keep theirs when they create an account; deleting an account removes it. Hint and Show solution are there.
- **Game review:** every finished game against a person (rated or casual) already goes through Stockfish for fair play; the same pass (top 3 moves in every position) now also makes a review (`server/review.ts`, saved as JSON in `games.review`). Each move gets a label from the drop in winning chances (best, great = the only good move, excellent, good, inaccuracy ≥5 points, mistake ≥10, blunder ≥20), with the better move where there was one, and each side gets an accuracy score (Lichess's formula). The game page shows an evaluation bar and graph, labels in the move list and on the board, an arrow for the better move, Previous/Next mistake, and "Find a better move" to retry your own mistakes. Games analysed before reviews existed get one at startup (last 30 days) without touching their fair-play results. Computer games aren't reviewed.
- **Daily puzzle (`#/daily`):** one puzzle a day, the same for everyone (`server/daily.ts`), from the middle of the puzzle list (rated 1000–1900, at least two moves to find), stepping through it so no puzzle repeats for years. A new one starts at midnight in `DAILY_TZ` (default `America/Chicago`). Each player's result is saved once a day (`daily_puzzle`) as a mark per move (right first time, needed another try, used a hint, solution shown); solving on consecutive days builds a streak. The result can be shared as coloured squares. It doesn't change the puzzle rating. A card on the Play page shows today's position and your streak.
- **Arena tournaments (`#/arena`):** Lichess-style arenas (`server/arena.ts`). One is scheduled every hour on the hour, 30 minutes long, alternating 3+2 and 5+0 (set `ARENA_SCHEDULE=off` to stop that); admins can also start one now or in a few minutes from the Arena page. Players who join are paired again 2.5 seconds after each game (neighbours in the standings, avoiding an immediate rematch when someone else is free) until 20 seconds before the end. Win 2, draw 1; after two wins in a row a player is on fire and wins count double; draws in the first 10 moves score nothing; a player who doesn't make their first move is paused. Arena games are normal rated games (fair play applies); guests can watch but not join. Standings update live over the WebSocket. Leaving the site, looking for a normal game or starting a computer game pauses your arena.
- **While you wait:** the searching dialog offers puzzles (you keep your place in line; a bar on every other page shows the search and a way to stop) or a computer game sent with `keepQueue: true`, which also keeps your place and is ended (`abandoned`) when the match is found. Not offered for camera matches.
- **Sounds:** the default **Tabletop** set uses the move, capture, castle, check and promotion sounds from JDSherbert's [Tabletop Games SFX Pack](https://jdsherbert.itch.io/tabletop-games-sfx-pack), trimmed and mixed by `scripts/make-tabletop-sounds.py` into `client/public/sounds/tabletop/` (credited on the Terms page; the raw pack isn't stored here, and its terms don't allow handing out the sounds on their own), with Wood's start, end and low-time sounds. The **Wood** set is made from scratch by `scripts/make-sounds.py` (modal synthesis, no recordings; run it to change them) into `client/public/sounds/*.wav`: three move variants, capture, castle, check, promotion, game start, game end and a low-time tick (your clock under 10 s). **Soft** is the earlier set, made in the browser. Players pick in Settings and can try each sound there.
- **Passwords:** "Forgot your password?" on the login page emails a one-time link (`POST /api/password/forgot`, same answer whether or not the address has an account, at most one email per account every 2 minutes). Only a SHA-256 hash of the link is stored; it works once, for 60 minutes, and using it logs the account out everywhere else. Settings has **Change password** (needs the current one; other devices are logged out).
- **Suspensions and appeals:** suspending a flagged player stores a reason they see (plus an optional reviewer note), the date, the reviewer and the game. A suspended player can still log in, sees the notice on the Play page and can appeal once within 30 days (`POST /api/appeal`). Reviewers see appeals at the top of the Fair play page; when more than one reviewer is set in `ADMIN_USERNAMES`, the one who suspended the player can't decide the appeal. Overturning restores the account and marks its bans as cleared. A flagged game shows "Under fair-play review" to both players until it is decided. One account per person: an account that uses the same connection as a suspended player appears under **Possible second accounts** for a reviewer (never an automatic ban). The cash version's ID checks and money holds are in the build plan.
- **Re-tuning the model** (`tools/`): `fairplay-sim.ts real` annotates real games (any Lichess-format NDJSON export with clocks), `fairplay-sim.ts gen` plays simulated honest players and six kinds of cheater, `fairplay-fit.py` fits the model, and `fairplay-eval.ts` reports false flags on real games and how often each cheater type is caught. Once Prizemate has its own games, refit on those.
- `client/`: the React web app (Play, game board, Friends, Profile, Fair play review, Feedback).
- `server/bot.ts`: the computer opponent. Stockfish at ten levels (skill level, search depth and time limit rise with the level; levels 1 to 5 also mix in random moves so beginners can win). Computer games are never rated or saved, can be played with no clock, and use their own Stockfish process so they don't slow down fair-play checks.
- **Feedback:** every page has a Feedback button. Admins read messages on the Feedback page; each one is also written to the server log as a line starting `FEEDBACK`, so nothing is lost on hosts that wipe the database (such as Render's free plan).
- **Player settings** (`client/src/settings.ts`, Settings page): light, dark or automatic theme; six board colours; three piece styles; coordinates, legal-move dots, last-move highlight, slide animation, sounds, auto-queen and resign confirmation. Saved in the browser, per device.
- **Legal pages** (`client/src/Legal.tsx`): Terms of Service, Privacy Policy and Fair Play rules, linked from every page's footer. Sign-up requires ticking "I'm at least 13 and agree to the Terms and Privacy Policy"; the server stores which terms version each player accepted. These are a plain-language first draft for the free beta and should be reviewed by a lawyer before any paid feature.
- **Deleting an account** (Settings → Delete account, needs the password): the username, email, password, sessions and friends list are removed; finished games stay under an anonymous `deleted-N` name so opponents' histories and ratings still make sense.
- **Home screen:** the site has an app manifest and icons, so phones can add it to the home screen and open it full screen.

## Credits and licences

- Chess pieces: Cburnett and Rfc1394 via Wikimedia Commons, as prepared by cm-chessboard, recoloured. CC BY-SA 3.0 (`client/public/pieces/standard.svg` stays under that licence).
- Stockfish: GPLv3. It runs as a separate program on the server and is not shipped to browsers.
- chess.js: BSD-2-Clause. Instrument Serif and Inter Tight fonts: SIL Open Font License, bundled with the site (no Google Fonts requests).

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
