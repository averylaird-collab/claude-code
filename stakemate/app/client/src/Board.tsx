// Our own board: tap a piece, tap a square. Legal-move dots come from chess.js in the browser; the server checks every move again.
import { useMemo, useState } from 'react';
import { Chess, type Square } from 'chess.js';

const GLYPH: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const FILES = 'abcdefgh';
export const glyph = (type: string) => GLYPH[type] + '︎';

interface Props { fen: string; orientation: 'w' | 'b'; lastMove?: string; canMove: boolean; onMove?(uci: string): void }

export function Board({ fen, orientation, lastMove, canMove, onMove }: Props) {
  const chess = useMemo(() => { try { return new Chess(fen); } catch { return new Chess(); } }, [fen]);
  const [sel, setSel] = useState<Square | null>(null);
  const [promo, setPromo] = useState<{ from: Square; to: Square } | null>(null);
  const [prevFen, setPrevFen] = useState(fen);
  if (fen !== prevFen) { setPrevFen(fen); setSel(null); setPromo(null); }

  const targets = useMemo(() => (sel ? chess.moves({ square: sel, verbose: true }) : []), [chess, sel]);
  const checkSq = chess.inCheck() ? chess.board().flat().find(p => p && p.type === 'k' && p.color === chess.turn())?.square : undefined;
  const mine = (sq: Square) => { const p = chess.get(sq); return !!p && p.color === chess.turn() && p.color === orientation; };

  const tap = (sq: Square) => {
    if (!canMove) return;
    const t = targets.find(m => m.to === sq);
    if (sel && t) {
      if (t.promotion) setPromo({ from: sel, to: sq });
      else { onMove?.(sel + sq); setSel(null); }
      return;
    }
    setSel(mine(sq) && sel !== sq ? sq : null);
  };

  const rows = orientation === 'w' ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const cols = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  return (
    <>
      <div className="board" role="grid" aria-label="Chessboard">
        {rows.map((r, ri) => cols.map((c, ci) => {
          const sq = (FILES[c] + (r + 1)) as Square, p = chess.get(sq), t = targets.find(m => m.to === sq);
          const cls = ['sq', (r + c) % 2 ? 'l' : 'd', lastMove && (lastMove.slice(0, 2) === sq || lastMove.slice(2, 4) === sq) ? 'last' : '', sel === sq ? 'sel' : '', checkSq === sq ? 'chk' : ''].join(' ');
          return (
            <button key={sq} type="button" className={cls} onClick={() => tap(sq)} aria-label={sq + (p ? ` ${p.color === 'w' ? 'white' : 'black'} ${p.type}` : '')}>
              {ci === 0 && <span className="co r">{r + 1}</span>}
              {ri === 7 && <span className="co f">{FILES[c]}</span>}
              {p && <span className={'pc ' + p.color}>{glyph(p.type)}</span>}
              {t && <span className={'hint' + (p || t.isEnPassant() ? ' cap' : '')} />}
            </button>
          );
        }))}
      </div>
      {promo && (
        <div className="scrim" onClick={() => setPromo(null)}>
          <div className="dlg" role="dialog" aria-label="Promote pawn" onClick={e => e.stopPropagation()}>
            <h3>Promote to</h3>
            <div className="promo">
              {(['q', 'r', 'b', 'n'] as const).map(k => (
                <button key={k} type="button" aria-label={{ q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' }[k]}
                  onClick={() => { onMove?.(promo.from + promo.to + k); setPromo(null); setSel(null); }}>
                  <span className={orientation === 'w' ? '' : ''}>{glyph(k)}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
