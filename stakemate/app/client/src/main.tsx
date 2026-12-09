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

// Hash routes: #/play, #/game/<id>, #/friends, #/u/<name>, #/review
import { go } from './nav.ts';
function useRoute() {
  const read = () => location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const [r, setR] = useState(read);
  useEffect(() => { const f = () => { setR(read()); window.scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return r;
}

const Logo = () => (
  <svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="19" fill="#f4efe3" /><path d="M20 8a5 5 0 0 1 3.2 8.8c2.3 1.4 3.4 3.6 3.4 6.2h-3l1.6 6H14.8l1.6-6h-3c0-2.6 1.1-4.8 3.4-6.2A5 5 0 0 1 20 8z" fill="#1f4d34" /><rect x="11" y="30" width="18" height="3.5" rx="1.75" fill="#c2402a" /></svg>
);

function Shell({ me, setMe }: { me: Me; setMe(m: Me | null): void }) {
  const [page, arg] = useRoute();
  const live = useLive();
  const refreshMe = () => api<Me>('/me').then(setMe).catch(() => {});
  const incoming = live.challenges.filter(c => c.to.id === me.id).length;
  const nav = (p: string, label: string, badge = 0) => (
    <a href={'#/' + p} aria-current={page === p || (!page && p === 'play') ? 'page' : undefined}>{label}{badge > 0 && <span className="pill open" style={{ marginLeft: 6 }}>{badge}</span>}</a>
  );
  return (
    <>
      <header className="top">
        <a className="brand" href="#/play" style={{ color: 'inherit', textDecoration: 'none' }}><Logo />Stakemate</a>
        <nav aria-label="Main">
          {nav('play', 'Play')}{nav('friends', 'Friends', incoming)}{nav('u', 'Profile')}{me.admin && nav('review', 'Fair play')}
        </nav>
        <div className="bal">
          <b title="Your blitz rating">{me.ratings.blitz.rating}{me.ratings.blitz.provisional ? '?' : ''}</b>
          <button type="button" className="ghost" style={{ background: 'transparent', borderColor: 'rgba(244,239,227,.4)' }}
            onClick={async () => { await api('/logout', {}); setMe(null); }}>Log out</button>
        </div>
      </header>
      {!live.connected && <div className="offline" role="status">Connecting to the game server…</div>}
      <div className="banner"><b>Free beta.</b> Ratings only, no money yet. Every game is checked by Stockfish for fair play.</div>
      {live.activeGameId && page !== 'game' && (
        <div className="banner" style={{ background: 'var(--green)', color: 'var(--onGreen)' }}>
          You have a game in progress. <a href={'#/game/' + live.activeGameId} style={{ color: 'inherit', fontWeight: 700 }}>Back to the board</a>
        </div>
      )}
      <main>
        {page === 'game' && arg ? <GamePage id={arg} me={me} onEnd={refreshMe} />
          : page === 'friends' ? <FriendsPage me={me} />
          : page === 'u' ? <ProfilePage name={arg || me.username} me={me} />
          : page === 'review' && me.admin ? <ReviewPage />
          : <Play me={me} />}
      </main>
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
