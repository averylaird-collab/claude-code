// Floating "Feedback" button for testers, and the page where admins read what they sent.
import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { Chat } from './Icons.tsx';

const KINDS = [['bug', 'Something broke'], ['confusing', 'Confusing'], ['idea', 'Idea'], ['other', 'Other']] as const;
type Kind = (typeof KINDS)[number][0];

export function FeedbackButton() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind | null>(null);
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [err, setErr] = useState('');
  const close = () => { setOpen(false); setTimeout(() => { setState('idle'); setKind(null); setText(''); setErr(''); }, 200); };
  const send = async () => {
    if (!kind) return setErr('Pick one of the options above.');
    if (!text.trim()) return setErr('Write a few words about it.');
    setState('sending'); setErr('');
    try {
      await api('/feedback', { kind, message: text, page: location.hash || '#/play', device: `${navigator.userAgent} · ${innerWidth}×${innerHeight}` });
      setState('sent');
    } catch (x) { setErr((x as Error).message); setState('idle'); }
  };
  return (
    <>
      <button type="button" className="fab" onClick={() => setOpen(true)}><Chat />Feedback</button>
      {open && (
        <div className="scrim" onClick={close}>
          <div className="dlg" role="dialog" aria-label="Send feedback" onClick={e => e.stopPropagation()}>
            {state === 'sent' ? (
              <>
                <h3>Thank you</h3>
                <p className="sub">Your feedback went straight to the Stakemate team.</p>
                <div className="row"><button type="button" className="primary" onClick={close}>Done</button></div>
              </>
            ) : (
              <>
                <h3>Send feedback</h3>
                <p className="sub" style={{ margin: 0 }}>Tell us what broke, what confused you, or what you wish it did.</p>
                <div className="kinds" role="group" aria-label="Kind of feedback">
                  {KINDS.map(([k, label]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{label}</button>)}
                </div>
                <textarea aria-label="Your feedback" placeholder="What happened?" maxLength={2000} value={text} onChange={e => setText(e.target.value)} />
                {err && <p className="err" role="alert">{err}</p>}
                <div className="row">
                  <button type="button" onClick={close}>Cancel</button>
                  <button type="button" className="primary" disabled={state === 'sending'} onClick={send}>{state === 'sending' ? 'Sending…' : 'Send'}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

interface Item { id: number; username: string; kind: string; message: string; page: string | null; device: string | null; created_at: number; done: number }
const LABEL: Record<string, string> = Object.fromEntries(KINDS);

export function FeedbackPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<{ feedback: Item[] }>('/feedback').then(r => setItems(r.feedback)).catch(e => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, []);
  const mark = async (it: Item) => { await api(`/feedback/${it.id}/done`, { done: !it.done }).catch(() => {}); load(); };
  const copyAll = () => navigator.clipboard?.writeText((items ?? []).map(i => `[${LABEL[i.kind] ?? i.kind}] ${i.username} (${new Date(i.created_at).toLocaleString()}, ${i.page ?? ''}): ${i.message}`).join('\n\n'));
  const open = items?.filter(i => !i.done).length ?? 0;
  return (
    <section className="card">
      <h2>Tester feedback</h2>
      <p className="sub">{items ? `${open} new, ${items.length} in total.` : 'Loading…'} On the free plan this list resets when the site sleeps; every message is also kept in Render's Logs (search for FEEDBACK).</p>
      {err && <p className="err">{err}</p>}
      {items && items.length > 0 && <div className="row" style={{ marginBottom: 8 }}><button type="button" onClick={copyAll} style={{ flex: '0 1 auto' }}>Copy all</button></div>}
      {items?.length === 0 && <p className="note">Nothing yet. Testers can tap Feedback at the bottom right of any page.</p>}
      {items?.map(it => (
        <div key={it.id} className={'fb-item' + (it.done ? ' done' : '')}>
          <div className="fb-meta">
            <span className={'pill' + (it.kind === 'bug' && !it.done ? ' open' : '')}>{LABEL[it.kind] ?? it.kind}</span>
            <b style={{ color: 'var(--ink)' }}><a href={'#/u/' + it.username}>{it.username}</a></b>
            <span>{new Date(it.created_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
            {it.page && <span>on {it.page.replace('#/', '') || 'play'}</span>}
          </div>
          <p>{it.message}</p>
          <div className="fb-meta">
            <span title={it.device ?? ''}>{/iphone|ipad/i.test(it.device ?? '') ? 'iPhone/iPad' : /android/i.test(it.device ?? '') ? 'Android' : 'Computer'}{it.device ? ' · ' + (it.device.split(' · ')[1] ?? '') : ''}</span>
            <button type="button" className="linkbtn" onClick={() => mark(it)}>{it.done ? 'Mark as new' : 'Mark as handled'}</button>
          </div>
        </div>
      ))}
    </section>
  );
}
