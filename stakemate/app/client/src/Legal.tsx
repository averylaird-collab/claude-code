// Terms of Service, Privacy Policy and Fair Play rules. Public pages: readable without an account.
import { useEffect, useState, type ReactNode } from 'react';

const UPDATED = 'December 10, 2026';

function useContact() {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => { fetch('/api/config').then(r => r.json()).then(c => setEmail(c.contactEmail)).catch(() => {}); }, []);
  return email
    ? <>email us at <a href={'mailto:' + email}>{email}</a>, or use the Feedback button on any page after you log in</>
    : <>use the Feedback button on any page after you log in</>;
}

function Doc({ title, intro, children }: { title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <article className="card legal">
      <p className="eyebrow">Last updated {UPDATED}</p>
      <h1>{title}</h1>
      <p className="lead">{intro}</p>
      {children}
      <nav className="legal-nav" aria-label="Legal pages">
        <a href="#/terms">Terms of Service</a><a href="#/privacy">Privacy Policy</a><a href="#/fair-play">Fair Play rules</a>
      </nav>
    </article>
  );
}

export function Terms() {
  const contact = useContact();
  return (
    <Doc title="Terms of Service" intro={<>These terms are the agreement between you and Prizemate when you use the Prizemate website or app. Please read them. By creating an account, you agree to them.</>}>
      <h2>1. What Prizemate is</h2>
      <p>Prizemate is an online chess site in a free beta. You can play rated games against other people, challenge friends and play against a computer opponent.</p>
      <p><b>There is no real money on Prizemate today.</b> You can't deposit money, pay entry fees, place bets or win prizes. If we add paid features later, they will come with their own terms, will be for adults only (18 or older), and may not be offered everywhere.</p>

      <h2>2. Who can use Prizemate</h2>
      <ul>
        <li>You must be at least 13 years old. If you are under 18, you should have a parent's or guardian's permission.</li>
        <li>One account per person. Don't create extra accounts, share your account or let someone else play on it. If your account is suspended, don't open a new one: appeal instead. New accounts linked to a suspended player are closed too.</li>
        <li>Give a real email address and keep your password private. You are responsible for what happens on your account.</li>
        <li>You can play as a guest without an account. Guests play the computer and casual (unrated) games, and these terms and the Fair Play rules apply to them too. A guest account can't be recovered once you leave it or lose your login cookie.</li>
        <li>Camera-checked matches are for players 18 or older only.</li>
      </ul>

      <h2>3. Fair play</h2>
      <p>Your games must be played by you alone, without help from chess engines, other software or other people. Our <a href="#/fair-play">Fair Play rules</a> explain what isn't allowed and how we check games. They are part of these terms.</p>
      <p><b>Camera-checked matches</b> are optional. If you choose one, you agree to keep your webcam on, share your entire screen and use one screen only for the whole game, and to pictures of your camera and screen being taken and kept as our <a href="#/privacy">Privacy Policy</a> describes. If your camera or screen sharing is off for 45 seconds, you lose the game (or it is cancelled if it hasn't really started). When cash matches arrive, larger ones will require this.</p>

      <h2>4. How to behave</h2>
      <p>Don't:</p>
      <ul>
        <li>harass, threaten or abuse other players, or post hateful or sexual content;</li>
        <li>choose a username that is offensive or pretends to be someone else;</li>
        <li>hack, overload or interfere with Prizemate, or use bots or scripts to play or to collect data;</li>
        <li>take advantage of bugs (please report them with the Feedback button instead);</li>
        <li>buy, sell or trade accounts.</li>
      </ul>

      <h2>5. Your games and feedback</h2>
      <p>Other players can see your username, ratings, online status and the games you play, including every move. If you send us feedback or ideas, you let us use them to improve Prizemate without owing you anything.</p>

      <h2>6. This is a beta</h2>
      <p>Prizemate is still being built. Features may change or disappear, things may break, and the site may go offline. During the beta we may need to reset ratings or delete accounts and game history. Please don't rely on Prizemate to keep anything important.</p>

      <h2>7. Ending your account</h2>
      <p>You can delete your account at any time in Settings. We may warn, suspend or close accounts that break these terms or the Fair Play rules, or that put other players or Prizemate at risk. If we suspend your account, we tell you why when you log in, and you can appeal once within 30 days, as the <a href="#/fair-play">Fair Play rules</a> explain.</p>

      <h2>8. No guarantees</h2>
      <p>Prizemate is provided "as is" and "as available." To the extent the law allows, we make no promises about it, including that it will be available, error-free or fit for a particular purpose.</p>

      <h2>9. Limits on our responsibility</h2>
      <p>To the extent the law allows, Prizemate is not responsible for indirect or consequential losses, or for lost data, ratings or games. Our total responsibility for any claim is limited to what you paid us to use Prizemate in the 12 months before the claim. During the free beta, that is nothing. Some places don't allow some of these limits, so they may not all apply to you.</p>

      <h2>10. Changes to these terms</h2>
      <p>We may update these terms. If a change is important, we'll tell you on the site, and we may ask you to accept the new terms. If you keep using Prizemate after a change, you accept it.</p>

      <h2>11. Which law applies</h2>
      <p>These terms are governed by the laws of the State of Texas, USA, without regard to its conflict-of-law rules.</p>

      <h2>12. Contact</h2>
      <p>For questions about these terms, {contact}.</p>

      <h2>Credits</h2>
      <ul className="small">
        <li>Computer opponent and game analysis: <a href="https://stockfishchess.org" target="_blank" rel="noreferrer">Stockfish</a> (GNU GPL v3), running on our servers.</li>
        <li>Chess rules: <a href="https://github.com/jhlywa/chess.js" target="_blank" rel="noreferrer">chess.js</a> (BSD 2-Clause).</li>
        <li>Classic and Ivory piece images: by <a href="https://en.wikipedia.org/wiki/User:Cburnett" target="_blank" rel="noreferrer">Cburnett</a> and <a href="https://en.wikipedia.org/wiki/User:Rfc1394" target="_blank" rel="noreferrer">Rfc1394</a> from Wikimedia Commons, via <a href="https://github.com/shaack/cm-chessboard" target="_blank" rel="noreferrer">cm-chessboard</a>; recoloured by Prizemate. Licensed <a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noreferrer">CC BY-SA 3.0</a>.</li>
        <li>Fonts: Instrument Serif and Inter Tight (SIL Open Font License).</li>
        <li>Puzzles: the <a href="https://database.lichess.org/#puzzles" target="_blank" rel="noreferrer">Lichess puzzle database</a> (Creative Commons CC0).</li>
        <li>Tabletop game sounds: <a href="https://jdsherbert.itch.io/tabletop-games-sfx-pack" target="_blank" rel="noreferrer">Tabletop Games SFX Pack by JDSherbert</a>. Wood and Soft sounds: made for Prizemate.</li>
      </ul>
    </Doc>
  );
}

export function Privacy() {
  const contact = useContact();
  return (
    <Doc title="Privacy Policy" intro={<>This policy explains what information Prizemate collects, why, and what choices you have. The short version: we collect only what we need to run the site, we don't sell your information, and there are no ads or trackers.</>}>
      <h2>What we collect</h2>
      <ul>
        <li><b>Account details:</b> your username, email address and password. Your password is stored only in scrambled form (a bcrypt hash), so we can't read it.</li>
        <li><b>Guest accounts:</b> if you play as a guest, we make up a name for you (like Guest-482913) and keep your games and a login cookie, but no email or password. Leaving the guest account ends it; a guest account with no games against people is deleted once its login expires after 30 days. Creating an account from a guest keeps its games.</li>
        <li><b>Games and activity:</b> the games you play (every move, the clock, the result), your ratings, your friends list and the challenges you send or receive; and your puzzle results (which puzzles you tried, whether you solved them, your puzzle rating, and your daily puzzle results and streak).</li>
        <li><b>Fair-play data:</b> the results of computer analysis of your rated games (accuracy figures, any flags and our reviewers' decisions); how long you took over each move; and how many times your game page was hidden or lost focus while it was your move in a rated game (your browser tells us the count, not what else you were doing).</li>
        <li><b>Camera-checked matches (only if you choose one):</b> during the game, your browser sends us a small picture from your webcam and a picture of your whole screen every 10 seconds, plus a screen picture when you leave the game page. Pictures show whatever your camera and screen show, so keep private things off your screen. We also record whether your camera looked covered and whether a second monitor was connected. We don't record sound, and we don't use face recognition or create face scans or other biometric data.</li>
        <li><b>Connection codes:</b> to spot one person playing two accounts against each other, we keep a scrambled code made from the internet connection (IP address) you sign in and play from. The code can't be turned back into your address. We also use it to spot a suspended player opening a new account. Codes older than 30 days are deleted.</li>
        <li><b>Password resets:</b> when you ask to reset your password, we keep a scrambled copy of the one-time link and when it was made. Links stop working after 1 hour or once used.</li>
        <li><b>Suspensions and appeals:</b> if your account is suspended, we keep the reason, the date and the reviewer's decision, and anything you write in an appeal.</li>
        <li><b>Feedback:</b> anything you send with the Feedback button, plus the page you were on and your browser and screen size, to help us fix problems.</li>
        <li><b>Technical data:</b> your IP address is used briefly to limit repeated login and sign-up attempts; we keep the address itself in memory only, not in our database. Our hosting provider may keep server logs that include IP addresses for a limited time.</li>
        <li><b>One cookie:</b> a login cookie that keeps you signed in. It is needed for the site to work. We don't use advertising or tracking cookies.</li>
      </ul>
      <p>Your settings (theme, board colours, pieces, sounds) are saved only in your browser on your device. They are not sent to us.</p>

      <h2>How we use it</h2>
      <ul>
        <li>to run Prizemate: your account, live games, matchmaking, ratings and friends;</li>
        <li>to keep games fair and the site safe, including checking games for engine use and preventing abuse;</li>
        <li>to fix problems and improve Prizemate using your feedback;</li>
        <li>to send you a password reset email when you ask for one;</li>
        <li>to contact you about your account, if we ever need to.</li>
      </ul>

      <h2>What we don't do</h2>
      <p>We don't sell or rent your personal information. We don't show ads. We don't use third-party analytics or tracking tools.</p>

      <h2>Who can see your information</h2>
      <ul>
        <li><b>Other players</b> can see your username, ratings (including your puzzle rating), online status, game history and the moves of your games.</li>
        <li><b>Nobody else</b> can see your email address or password, except the email service below.</li>
        <li><b>Camera pictures</b> can be seen only by Prizemate's fair-play reviewers. Your opponent can't see them, and we never publish them.</li>
        <li><b>Our hosting provider</b> (Render, in the United States) stores and processes data for us so the site can run. Fonts and chess pieces are served from our own site, not loaded from other companies.</li>
        <li><b>Our email service</b> (Resend, in the United States) receives your email address and username only to deliver emails you ask for, such as a password reset link.</li>
        <li>We may share information if the law requires it, or to protect players or Prizemate from harm or fraud.</li>
      </ul>

      <h2>How long we keep it</h2>
      <p>We keep your information while your account exists. When you delete your account, we remove your username, email address, password, login sessions, connection codes and friends list. Your finished games and ratings stay, shown under an anonymous name like "deleted-42", so other players' game histories stay correct. Feedback you sent is kept without your device details. Camera pictures are deleted after 30 days, or sooner if storage runs low; pictures from a game that is being reviewed are kept until the review is finished, and pictures that led to a suspension are kept for up to 180 days in case of an appeal. Deleting your account deletes your camera pictures straight away. During the beta, data may also be deleted when we reset the site.</p>

      <h2>Keeping it safe</h2>
      <p>Passwords are hashed, the login cookie can't be read by scripts on the page, and the live site uses an encrypted connection (HTTPS). No system is perfectly secure, so please use a password you don't use anywhere else.</p>

      <h2>Children</h2>
      <p>Prizemate is not for children under 13. If we learn that a child under 13 has created an account, we will delete it. If you are a parent and think your child has an account, please contact us.</p>

      <h2>Your choices</h2>
      <ul>
        <li>You can delete your account at any time in Settings.</li>
        <li>To see the information we have about you, or to correct it, contact us.</li>
        <li>Depending on where you live, you may have other privacy rights. Contact us and we'll help.</li>
      </ul>

      <h2>Changes</h2>
      <p>We'll update this policy when what we collect or how we use it changes, and we'll tell you on the site about important changes.</p>

      <h2>Contact</h2>
      <p>For privacy questions or requests, {contact}.</p>
    </Doc>
  );
}

export function FairPlay() {
  const contact = useContact();
  return (
    <Doc title="Fair Play rules" intro={<>Prizemate only works if every game is a fair fight between two people. These rules apply to every rated game and friend challenge.</>}>
      <h2>Not allowed</h2>
      <ul>
        <li>Using a chess engine, chess app, analysis board or any software for advice during your games, on any device.</li>
        <li>Getting help from another person during a game.</li>
        <li>Using opening books, databases or notes while playing.</li>
        <li>Having more than one account, or letting someone else play on yours.</li>
        <li>Losing on purpose to lower your rating ("sandbagging").</li>
        <li>In arenas: losing or drawing on purpose to help another player's score, or arranging results with them.</li>
        <li>Arranging results with other players, or deliberately losing to a friend.</li>
        <li>Exploiting bugs to win games or change ratings.</li>
      </ul>

      <h2>How we check</h2>
      <p>After every rated game and friend challenge, Prizemate analyses both players' moves with the Stockfish chess engine. For each move we know how clear the best move was, and we compare how often you found it, and how much you gave away, with what honest players of your rating do in the same kind of position. The evidence adds up across your recent games, so occasional engine use shows up over time even when no single game looks unusual.</p>
      <p>We also look at how long each move took, whether your game page was hidden or left while it was your move, and signs of two accounts working together (such as the same internet connection, or a run of quick, one-sided results between the same players).</p>
      <p>Anything unusual is sent to a person for review. <b>A computer flag alone never bans anyone.</b> Reviewers look at the games and the player's history before deciding. No check is perfect, and we keep improving them.</p>
      <p>Games against the computer opponent are just for fun and aren't checked.</p>

      <h2>Camera-checked matches</h2>
      <p>For a stronger check, you can choose a camera-checked match (computer only, 18 or older). Both players:</p>
      <ul>
        <li>keep their webcam on, showing their face, for the whole game;</li>
        <li>share their entire screen (not a window or tab), with no second monitor connected;</li>
        <li>keep the camera uncovered and the room light enough to see them.</li>
      </ul>
      <p>A picture of each player's camera and screen is taken every 10 seconds, and of the screen whenever they leave the game page. Reviewers look at them alongside the move analysis. If a player's camera or screen sharing is off for 45 seconds, they lose the game, just like running out of time; before the first two moves, the game is cancelled instead. When cash matches arrive, matches of $100 or more will require a camera check.</p>

      <h2>Limits that keep games fair</h2>
      <ul>
        <li>Only 3 games a day against the same opponent count for rating. Further games that day are casual.</li>
        <li>If you abort several games in a row before they start, you'll have to wait a few minutes before looking for a new game.</li>
        <li>After a loss, matchmaking still pairs you near your best recent rating, so losing on purpose doesn't get you easier opponents.</li>
      </ul>

      <h2>What happens if you break the rules</h2>
      <p>Depending on what happened, we may warn you, reset your rating, suspend your account or close it for good. Suspended players can't play games, but can still log in to see why and to appeal. Rating points that opponents lost to a suspended cheater in the last 30 days are given back to them.</p>
      <p>While a reviewer looks at a game, both players see that it is under review. Ratings stand until a decision is made.</p>

      <h2>Appeals</h2>
      <p>If your account is suspended, you can appeal once, within 30 days, from the notice you see when you log in. Tell us what happened. A different reviewer from the one who suspended you reads every appeal, with the same evidence, usually within 7 days. If they overturn the suspension, your account is restored straight away; if they keep it, that decision is final.</p>
      <p>Opening a new account while suspended isn't allowed. A new account that uses the same internet connection as a suspended player is sent to a reviewer (never banned automatically, since families share Wi-Fi), and closed if it belongs to the same person.</p>

      <h2>Reporting</h2>
      <p>To report a player you think is cheating, {contact}.</p>
    </Doc>
  );
}

export function Footer() {
  return (
    <footer className="site-footer">
      <span>© 2026 Prizemate</span>
      <a href="#/terms">Terms</a><a href="#/privacy">Privacy</a><a href="#/fair-play">Fair play</a>
    </footer>
  );
}
