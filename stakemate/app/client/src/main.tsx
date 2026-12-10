import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { api, type Me } from './api.ts';
import { LiveProvider, useLive } from './live.tsx';
import { Auth } from './Auth.tsx';
import { Play } from './Play.tsx';
import { GamePage } from './Game.tsx';
import { FriendsPage } from './Friends.tsx';
import { ProfilePage } from './Profile.tsx';
import { ReviewPage } from './Review.tsx';
import { FeedbackButton, FeedbackPage } from './Feedback.tsx';
import { Logo } from './Icons.tsx';

// Hash routes: #/play, #/game/<id>, #/friends, #/u/<name>, #/review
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
    <a href={'#/' + p} aria-current={page === p || (!page && p === 'play') ? 'page' : undefined}>{label}{badge > 0 && <span className="pill open" style={{ marginLeft: 6 }}>{badge}</span>}</a>
  );
  const inGame = page === 'game' && !!arg && live.activeGameId === arg;
  return (
    <>
      <header className="top">
        <a className="brand" href="#/play"><Logo />Stakemate</a>
        <nav aria-label="Main">
          {nav('play', 'Play')}{nav('friends', 'Friends', incoming)}{nav('u', 'Profile')}
          {me.admin && nav('review', 'Fair play')}{me.admin && nav('feedback', 'Feedback')}
        </nav>
        <div className="bal">
          <span className="chip" title="Your blitz rating"><span>Blitz</span><b>{me.ratings.blitz.rating}</b></span>
          <button type="button" className="ghost" onClick={async () => { await api('/logout', {}); setMe(null); }}>Log out</button>
        </div>
      </header>
      {!live.connected && <div className="offline" role="status">Connecting to the game server…</div>}
      {live.activeGameId && page !== 'game'
        ? <div className="banner live">You have a game in progress. <a href={'#/game/' + live.activeGameId}>Back to the board</a></div>
        : <div className="banner"><span><b>Free beta</b> · ratings only, no money yet</span></div>}
      <main>
        {page === 'game' && arg ? <GamePage id={arg} me={me} onEnd={refreshMe} />
          : page === 'friends' ? <FriendsPage me={me} />
          : page === 'u' ? <ProfilePage name={arg || me.username} me={me} />
          : page === 'review' && me.admin ? <ReviewPage />
          : page === 'feedback' && me.admin ? <FeedbackPage />
          : <Play me={me} />}
      </main>
      {!inGame && <FeedbackButton />}
      {live.error && <div className="toast" role="alert" onClick={live.clearError}>{live.error}</div>}
    </>
  );
}

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => { api<Me>('/me').then(setMe).catch(() => setMe(null)); }, []);
  if (me === undefined) return null;
  if (!me) return <Auth onIn={setMe} />;
  return (
    <LiveProvider userId={me.id} onGameStart={id => go('game/' + id)}>
      <Shell me={me} setMe={setMe} />
    </LiveProvider>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
