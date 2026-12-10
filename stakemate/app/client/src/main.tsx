import { StrictMode, useEffect, useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import '@fontsource/inter-tight/400.css';
import '@fontsource/inter-tight/500.css';
import '@fontsource/inter-tight/600.css';
import '@fontsource/inter-tight/700.css';
import './style.css';
import './settings.ts'; // applies the saved light/dark choice before the first paint
import { api, type Me } from './api.ts';
import { LiveProvider, useLive } from './live.tsx';
import { Auth, ResetPassword, ClaimAccount } from './Auth.tsx';
import { PuzzlesPage } from './Puzzles.tsx';
import { ArenaPage } from './Arena.tsx';
import { QueueBar } from './Play.tsx';
import { Play } from './Play.tsx';
import { GamePage } from './Game.tsx';
import { FriendsPage } from './Friends.tsx';
import { ProfilePage } from './Profile.tsx';
import { ReviewPage } from './Review.tsx';
import { CameraReview } from './CameraReview.tsx';
import { FeedbackButton, FeedbackPage } from './Feedback.tsx';
import { Logo, Gear } from './Icons.tsx';
import { SettingsPage } from './Settings.tsx';
import { Terms, Privacy, FairPlay, Footer } from './Legal.tsx';

const LEGAL: Record<string, () => ReactElement> = { terms: Terms, privacy: Privacy, 'fair-play': FairPlay };

// Hash routes: #/play, #/game/<id>, #/arena, #/arena/<id>, #/puzzles, #/daily, #/friends, #/u/<name>, #/settings, #/review, #/feedback, and the public #/terms, #/privacy, #/fair-play
import { go } from './nav.ts';
function useRoute() {
  const read = () => location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const [r, setR] = useState(read);
  useEffect(() => { const f = () => { setR(read()); window.scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return r;
}

function Shell({ me, setMe }: { me: Me; setMe(m: Me | null): void }) {
  const [page, arg] = useRoute();
  const live = useLive();
  const refreshMe = () => api<Me>('/me').then(setMe).catch(() => {});
  const incoming = live.challenges.filter(c => c.to.id === me.id).length;
  const nav = (p: string, label: string, badge = 0) => (
    <a href={'#/' + p} aria-current={page === p || (!page && p === 'play') || (p === 'puzzles' && page === 'daily') ? 'page' : undefined}>{label}{badge > 0 && <span className="pill open" style={{ marginLeft: 6 }}>{badge}</span>}</a>
  );
  const inGame = page === 'game' && !!arg && live.activeGameId === arg;
  return (
    <>
      <header className="top">
        <a className="brand" href="#/play"><Logo />Prizemate</a>
        <nav aria-label="Main">
          {nav('play', 'Play')}{nav('arena', 'Arena')}{nav('puzzles', 'Puzzles')}{!me.guest && nav('friends', 'Friends', incoming)}{nav('u', 'Profile')}
          {me.admin && nav('review', 'Fair play')}{me.admin && nav('feedback', 'Feedback')}
        </nav>
        <div className="bal">
          {me.guest
            ? <a className="chip join-chip" href="#/join"><b>Create account</b></a>
            : <span className="chip" title="Your blitz rating"><span>Blitz</span><b>{me.ratings.blitz.rating}</b></span>}
          <a className={'gear' + (page === 'settings' ? ' on' : '')} href="#/settings" aria-label="Settings" title="Settings"><Gear /></a>
        </div>
      </header>
      {!live.connected && <div className="offline" role="status">Connecting to the game server…</div>}
      {live.activeGameId && page !== 'game'
        ? <div className="banner live">You have a game in progress. <a href={'#/game/' + live.activeGameId}>Back to the board</a></div>
        : <div className="banner"><span><b>Free beta</b> · {me.guest ? <>playing as a guest · <a href="#/join">save your progress</a></> : 'ratings only, no money yet'}</span></div>}
      {page !== 'play' && page !== '' && <QueueBar />}
      <main>
        {page === 'game' && arg ? <GamePage id={arg} me={me} onEnd={refreshMe} />
          : page === 'puzzles' ? <PuzzlesPage key="puzzles" />
          : page === 'daily' ? <PuzzlesPage key="daily" daily />
          : page === 'arena' ? <ArenaPage key={arg || 'list'} id={arg} me={me} />
          : page === 'join' ? <ClaimAccount me={me} onIn={m => { setMe(m); location.hash = '#/play'; }} />
          : page === 'friends' ? (me.guest ? <ClaimAccount me={me} onIn={m => { setMe(m); location.hash = '#/friends'; }} /> : <FriendsPage me={me} />)
          : page === 'u' ? <ProfilePage name={arg || me.username} me={me} />
          : page === 'review' && me.admin ? <ReviewPage />
          : page === 'camera' && arg && me.admin ? <CameraReview id={arg} />
          : page === 'feedback' && me.admin ? <FeedbackPage />
          : page === 'settings' ? <SettingsPage me={me} onSignedOut={() => { setMe(null); location.hash = '#/play'; }} />
          : LEGAL[page] ? (() => { const L = LEGAL[page]; return <L />; })()
          : <Play me={me} onMe={refreshMe} />}
      </main>
      {!inGame && <Footer />}
      {!inGame && <FeedbackButton />}
      {live.error && <div className="toast" role="alert" onClick={live.clearError}>{live.error}</div>}
    </>
  );
}

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => { api<Me>('/me').then(setMe).catch(() => setMe(null)); }, []);
  const [page, arg] = useRoute();
  if (me === undefined) return null;
  // A reset link works whether or not someone is logged in on this device.
  if (page === 'reset') return <><ResetPassword token={arg ?? ''} onIn={m => { setMe(m); location.hash = '#/play'; }} /><Footer /></>;
  if (!me) {
    // Legal pages are public, so people can read them before signing up.
    const L = LEGAL[page];
    if (L) return <><header className="top"><a className="brand" href="#/"><Logo />Prizemate</a><a href="#/" className="chip" style={{ textDecoration: 'none' }}><b>Sign up or log in</b></a></header><main><L /></main><Footer /></>;
    return <><Auth onIn={setMe} /><Footer /></>;
  }
  return (
    <LiveProvider userId={me.id} onGameStart={id => go('game/' + id)}>
      <Shell me={me} setMe={setMe} />
    </LiveProvider>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
