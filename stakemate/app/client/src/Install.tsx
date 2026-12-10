// "Put Prizemate on your home screen": a one-tap install on Android/Chrome, short instructions on iPhone.
import { useEffect, useState } from 'react';

interface InstallPrompt extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: InstallPrompt | null = null;
const listeners = new Set<() => void>();
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e as InstallPrompt; listeners.forEach(f => f()); });
addEventListener('appinstalled', () => { deferred = null; localStorage.setItem('sm.installHidden', '1'); listeners.forEach(f => f()); });

const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function InstallCard() {
  const [, rerender] = useState(0);
  const [hidden, setHidden] = useState(() => localStorage.getItem('sm.installHidden') === '1');
  useEffect(() => { const f = () => rerender(n => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  if (hidden || standalone() || (!deferred && !isIOS())) return null;
  const dismiss = () => { localStorage.setItem('sm.installHidden', '1'); setHidden(true); };
  return (
    <section className="card install">
      <img src="/icon-192.png" alt="" />
      <div>
        <b>Get the app</b>
        {deferred
          ? <p>Add Prizemate to your home screen. It opens full screen, like an app.</p>
          : <p>On iPhone: tap the <b style={{ display: 'inline', font: 'inherit', fontWeight: 600 }}>Share</b> button in Safari, then <b style={{ display: 'inline', font: 'inherit', fontWeight: 600 }}>Add to Home Screen</b>.</p>}
        <div className="row">
          {deferred && <button type="button" className="primary" onClick={async () => { await deferred!.prompt(); const c = await deferred!.userChoice; if (c.outcome === 'accepted') dismiss(); deferred = null; rerender(n => n + 1); }}>Install</button>}
          <button type="button" className="ghost" onClick={dismiss}>Not now</button>
        </div>
      </div>
    </section>
  );
}
