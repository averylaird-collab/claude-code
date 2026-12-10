// Game review after a finished game: accuracy for each player, a label for every move (best, mistake, blunder…), the
// evaluation bar and graph, the better move on the board, and "find a better move" for your own mistakes.
// The analysis comes from the Stockfish pass the server runs on every finished game (server/review.ts).
import { useEffect, useState } from 'react';
import { api } from './api.ts';

export type MoveClass = 'great' | 'best' | 'excellent' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';
export interface ReviewMove { c: MoveClass; best?: string; bestSan?: string; good?: string[] }
export interface Review {
  v: 1; evals: number[]; moves: ReviewMove[];
  accuracy: { w: number; b: number }; counts: Record<'w' | 'b', Record<MoveClass, number>>;
}

/** How each label looks: the mark shown after the move, its name, and a short line for the move note. */
export const CLS: Record<MoveClass, { mark: string; name: string; line: string }> = {
  great: { mark: '!', name: 'Great', line: 'the only good move here' },
  best: { mark: '★', name: 'Best', line: 'the best move' },
  excellent: { mark: '', name: 'Excellent', line: 'almost as good as the best move' },
  good: { mark: '', name: 'Good', line: 'a solid move' },
  inaccuracy: { mark: '?!', name: 'Inaccuracy', line: 'an inaccuracy' },
  mistake: { mark: '?', name: 'Mistake', line: 'a mistake' },
  blunder: { mark: '??', name: 'Blunder', line: 'a blunder' },
};
const ORDER: MoveClass[] = ['great', 'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder'];
export const isError = (c?: MoveClass) => c === 'inaccuracy' || c === 'mistake' || c === 'blunder';

/** Load the review of a saved game, checking again every few seconds while Stockfish is still working on it. */
export function useReview(id: string, active: boolean): { review: Review | null; waiting: boolean } {
  const [review, setReview] = useState<Review | null>(null);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    setReview(null); setWaiting(false);
    if (!active) return;
    let stop = false, tries = 0, timer: ReturnType<typeof setTimeout>;
    const check = () => api<{ live: boolean; game: { review?: Review | null; review_pending?: number } }>('/games/' + id).then(r => {
      if (stop) return;
      if (!r.live && r.game.review) { setReview(r.game.review); setWaiting(false); return; }
      const pending = r.live || !!r.game.review_pending;
      setWaiting(pending);
      if (pending && ++tries < 90) timer = setTimeout(check, 4000);
    }).catch(() => { if (!stop && ++tries < 90) timer = setTimeout(check, 6000); });
    check();
    return () => { stop = true; clearTimeout(timer); };
  }, [id, active]);
  return { review, waiting };
}

const pct = (cp: number) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const fmtEval = (cp: number) => (Math.abs(cp) >= 1000 ? (cp > 0 ? 'M' : '-M') : (cp > 0 ? '+' : '') + (cp / 100).toFixed(1));

/** The bar beside the board: how much White's share of the winning chances is, flipped when you play Black. */
export function EvalBar({ cp, orientation }: { cp: number; orientation: 'w' | 'b' }) {
  const white = pct(cp);
  return (
    <div className={'evalbar' + (orientation === 'b' ? ' flip' : '')} role="img" aria-label={`Evaluation ${fmtEval(cp)}`}>
      <i style={{ height: white + '%' }} />
      <span className={cp >= 0 ? 'wside' : 'bside'}>{fmtEval(cp)}</span>
    </div>
  );
}

/** The whole game's evaluation as a graph; click anywhere to jump to that move. */
export function EvalGraph({ review, at, onPick }: { review: Review; at: number; onPick(ply: number): void }) {
  const n = review.evals.length - 1, W = 300, H = 64;
  const x = (i: number) => (n ? (i / n) * W : 0), y = (cp: number) => H - (pct(cp) / 100) * H;
  const line = review.evals.map((cp, i) => `${x(i).toFixed(1)},${y(cp).toFixed(1)}`).join(' ');
  const dots = review.moves.map((m, i) => (m.c === 'mistake' || m.c === 'blunder' ? { i: i + 1, c: m.c } : null)).filter(Boolean) as { i: number; c: MoveClass }[];
  return (
    <svg className="evalgraph" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="slider" aria-label="Evaluation through the game"
      aria-valuemin={0} aria-valuemax={n} aria-valuenow={at}
      onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onPick(Math.round(((e.clientX - r.left) / r.width) * n)); }}>
      <polygon className="w" points={`0,${H} ${line} ${W},${H}`} />
      <line className="mid" x1="0" y1={H / 2} x2={W} y2={H / 2} />
      <line className="at" x1={x(at)} y1="0" x2={x(at)} y2={H} />
      {dots.map(d => <circle key={d.i} className={d.c} cx={x(d.i)} cy={y(review.evals[d.i])} r="2.6" />)}
    </svg>
  );
}

/** Accuracy for both players and how many moves of each kind they played. */
export function ReviewSummary({ review, names, me }: { review: Review; names: { w: string; b: string }; me: 'w' | 'b' | null }) {
  const sides = me === 'b' ? (['b', 'w'] as const) : (['w', 'b'] as const);
  return (
    <div className="rv-sum">
      <div className="rv-acc">
        {sides.map(s => (
          <div key={s} className={'acc ' + s}>
            <small>{names[s]}{me === s ? ' (you)' : ''}</small>
            <b>{review.accuracy[s].toFixed(1)}</b><span>accuracy</span>
          </div>
        ))}
      </div>
      <table className="rv-counts">
        <tbody>
          {ORDER.map(c => (
            <tr key={c} className={c}>
              <td>{review.counts[sides[0]][c]}</td>
              <th><i className={'mk ' + c}>{CLS[c].mark || '·'}</i>{CLS[c].name}</th>
              <td>{review.counts[sides[1]][c]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
