// Our own board: tap a piece, tap a square. Legal-move dots come from chess.js in the browser; the server checks every move again.
// Look and behaviour follow the player's settings: board colours, piece style, coordinates, hints, highlights, animation, auto-queen.
import { useMemo, useState, type CSSProperties } from 'react';
import { Chess, type Square } from 'chess.js';
import { BOARDS, PIECES, useSettings, type PieceStyle } from './settings.ts';

const GLYPH: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const FILES = 'abcdefgh';
export const glyph = (type: string) => GLYPH[type] + '︎';

/** One chess piece in the chosen style. */
export function Piece({ color, type, style, className = '', css }: { color: 'w' | 'b'; type: string; style: PieceStyle; className?: string; css?: CSSProperties }) {
  if (style === 'glyph') return <span className={`pc ${color} ${className}`} style={css}>{glyph(type)}</span>;
  const p = PIECES[style];
  return (
    <svg className={`pc svg ${className}`} viewBox="0 0 40 40" aria-hidden="true" style={{ ['--pl' as string]: p.light, ['--pd' as string]: p.dark, ...css }}>
      <use href={`/pieces/standard.svg#${color}${type}`} />
    </svg>
  );
}

interface Props {
  fen: string; orientation: 'w' | 'b'; lastMove?: string; canMove: boolean; onMove?(uci: string): void;
  /** Game review: an arrow for the better move (UCI), and a label in the corner of a square (e.g. a blunder's "??"). */
  arrow?: string; badge?: { sq: string; text: string; cls: string };
}

export function Board({ fen, orientation, lastMove, canMove, onMove, arrow, badge }: Props) {
  const s = useSettings();
  const chess = useMemo(() => { try { return new Chess(fen); } catch { return new Chess(); } }, [fen]);
  const [sel, setSel] = useState<Square | null>(null);
  const [promo, setPromo] = useState<{ from: Square; to: Square } | null>(null);
  const [prevFen, setPrevFen] = useState(fen);
  const [anim, setAnim] = useState<{ sq: string; dx: number; dy: number; key: string } | null>(null);

  const col = (file: number) => (orientation === 'w' ? file : 7 - file);
  const row = (rank: number) => (orientation === 'w' ? 7 - rank : rank);
  if (fen !== prevFen) {
    // Slide the piece only when this position really follows from the last one by `lastMove` (not when jumping through the move list).
    let next: typeof anim = null;
    if (s.animate && lastMove) {
      try {
        const c = new Chess(prevFen);
        c.move({ from: lastMove.slice(0, 2), to: lastMove.slice(2, 4), promotion: lastMove[4] });
        if (c.fen().split(' ')[0] === fen.split(' ')[0]) {
          const f = (sq: string) => [FILES.indexOf(sq[0]), Number(sq[1]) - 1];
          const [ff, fr] = f(lastMove.slice(0, 2)), [tf, tr] = f(lastMove.slice(2, 4));
          next = { sq: lastMove.slice(2, 4), dx: col(ff) - col(tf), dy: row(fr) - row(tr), key: fen };
        }
      } catch { /* not a continuation */ }
    }
    setPrevFen(fen); setSel(null); setPromo(null); setAnim(next);
  }

  const targets = useMemo(() => (sel ? chess.moves({ square: sel, verbose: true }) : []), [chess, sel]);
  const checkSq = chess.inCheck() ? chess.board().flat().find(p => p && p.type === 'k' && p.color === chess.turn())?.square : undefined;
  const mine = (sq: Square) => { const p = chess.get(sq); return !!p && p.color === chess.turn() && p.color === orientation; };

  const tap = (sq: Square) => {
    if (!canMove) return;
    const t = targets.find(m => m.to === sq);
    if (sel && t) {
      if (t.promotion) { if (s.autoQueen) { onMove?.(sel + sq + 'q'); setSel(null); } else setPromo({ from: sel, to: sq }); }
      else { onMove?.(sel + sq); setSel(null); }
      return;
    }
    setSel(mine(sq) && sel !== sq ? sq : null);
  };

  const rows = orientation === 'w' ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const cols = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const theme = BOARDS[s.board];
  return (
    <>
      <div className={'board' + (s.pieces === 'glyph' ? ' glyphs' : '')} role="grid" aria-label="Chessboard" style={{ ['--light' as string]: theme.light, ['--dark' as string]: theme.dark }}>
        {rows.map((r, ri) => cols.map((c, ci) => {
          const sq = (FILES[c] + (r + 1)) as Square, p = chess.get(sq), t = targets.find(m => m.to === sq);
          const isLast = s.lastMove && lastMove && (lastMove.slice(0, 2) === sq || lastMove.slice(2, 4) === sq);
          const cls = ['sq', (r + c) % 2 ? 'l' : 'd', isLast ? 'last' : '', sel === sq ? 'sel' : '', checkSq === sq ? 'chk' : ''].join(' ');
          const a = anim && anim.sq === sq ? anim : null;
          return (
            <button key={sq} type="button" className={cls} onClick={() => tap(sq)} aria-label={sq + (p ? ` ${p.color === 'w' ? 'white' : 'black'} ${p.type}` : '')}>
              {s.coords && ci === 0 && <span className="co r">{r + 1}</span>}
              {s.coords && ri === 7 && <span className="co f">{FILES[c]}</span>}
              {p && <Piece key={a ? a.key : 'p'} color={p.color} type={p.type} style={s.pieces} className={a ? 'anim' : ''} css={a ? { ['--dx' as string]: a.dx, ['--dy' as string]: a.dy } : undefined} />}
              {t && (s.hints || p) && <span className={'hint' + (p || t.isEnPassant() ? ' cap' : '') + (s.hints ? '' : ' faint')} />}
              {badge?.sq === sq && <span className={'badge ' + badge.cls} aria-label={badge.cls}>{badge.text}</span>}
            </button>
          );
        }))}
        {arrow && <Arrow uci={arrow} col={col} row={row} />}
      </div>
      {promo && (
        <div className="scrim" onClick={() => setPromo(null)}>
          <div className="dlg" role="dialog" aria-label="Promote pawn" onClick={e => e.stopPropagation()}>
            <h3>Promote to</h3>
            <div className="promo">
              {(['q', 'r', 'b', 'n'] as const).map(k => (
                <button key={k} type="button" aria-label={{ q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[k]}
                  onClick={() => { onMove?.(promo.from + promo.to + k); setPromo(null); setSel(null); }}>
                  <Piece color={orientation} type={k} style={s.pieces} />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** An arrow from one square to another, drawn over the board (8×8 units, one per square). */
function Arrow({ uci, col, row }: { uci: string; col(f: number): number; row(r: number): number }) {
  const at = (sq: string) => [col(FILES.indexOf(sq[0])) + 0.5, row(Number(sq[1]) - 1) + 0.5];
  const [x1, y1] = at(uci.slice(0, 2)), [x2, y2] = at(uci.slice(2, 4));
  const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len;
  const head = 0.42, ex = x2 - ux * head, ey = y2 - uy * head;
  return (
    <svg className="arrow" viewBox="0 0 8 8" aria-hidden="true">
      <line x1={x1 + ux * 0.18} y1={y1 + uy * 0.18} x2={ex} y2={ey} />
      <polygon points={`${x2},${y2} ${ex - uy * 0.3},${ey + ux * 0.3} ${ex + uy * 0.3},${ey - ux * 0.3}`} />
    </svg>
  );
}

/** A small, still board for previews (settings page). */
export function MiniBoard({ fen, size = 8 }: { fen: string; size?: number }) {
  const s = useSettings(), theme = BOARDS[s.board];
  const chess = useMemo(() => new Chess(fen), [fen]);
  const ranks = Array.from({ length: size }, (_, i) => 7 - i), files = Array.from({ length: size }, (_, i) => i);
  return (
    <div className={'board mini' + (s.pieces === 'glyph' ? ' glyphs' : '')} aria-hidden="true" style={{ gridTemplateColumns: `repeat(${size},minmax(0,1fr))`, gridTemplateRows: `repeat(${size},minmax(0,1fr))`, aspectRatio: '1', ['--light' as string]: theme.light, ['--dark' as string]: theme.dark }}>
      {ranks.map(r => files.map(f => {
        const sq = (FILES[f] + (r + 1)) as Square, p = chess.get(sq);
        return <div key={sq} className={'sq ' + ((r + f) % 2 ? 'l' : 'd')}>{p && <Piece color={p.color} type={p.type} style={s.pieces} />}</div>;
      }))}
    </div>
  );
}
