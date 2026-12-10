"""Fit the honest-player model used by server/fairplay.ts from annotated real games (made by fairplay-sim.ts "real").

    python3 tools/fairplay-fit.py annotated-real.ndjson [--half train] > server/fairplay-model.json

The model gives, for a player of a given rating facing a position where the best move is clear by `gap` centipawns:
the chance of playing Stockfish's top move (logistic regression), and the usual centipawn loss (linear regression,
with its spread per gap band). --half train fits on half of the games (split by game id) so the other half can be
used to measure false flags fairly. Thresholds below were chosen with tools/fairplay-eval.ts.
"""
import json, sys, math, zlib
from collections import defaultdict

# Losses and gaps are in thousandths of winning chances (Stockfish centipawns turned into a win probability), so a
# slip in a won position counts for less than the same slip in a balanced one, and won positions can still be judged.
OPENING, DECIDED, LOSS_CAP = 10, 1000, 300
GAPS = [0, 10, 25, 50, 100, 200, 400, 10**9]
THRESHOLDS = {'flagGame': 3.0, 'flagPattern': 3.5, 'minGameMoves': 12, 'minPatternMoves': 30}

def win(cp): return 1000 / (1 + math.exp(-0.004 * cp))
def facts(rec, color):
    pos, moves, out = rec['pos'], rec['moves'], []
    for i in range(0 if color == 'w' else 1, len(moves), 2):
        if i < OPENING or i + 1 >= len(pos) or not pos[i] or not pos[i + 1]: continue
        best = pos[i][0]['cp']
        if abs(best) >= DECIDED or len(pos[i]) < 2: continue
        k = next((j for j, l in enumerate(pos[i]) if l['uci'] == moves[i]), None)
        played = pos[i][k]['cp'] if k is not None else -pos[i + 1][0]['cp']
        out.append((max(0.0, win(best) - win(played)), k == 0, win(best) - win(pos[i][1]['cp'])))
    return out

def gbin(g):
    for i in range(len(GAPS) - 1):
        if g < GAPS[i + 1]: return i
    return len(GAPS) - 2
def feats(rating, gap):
    r = (rating - 1500) / 500; x = [0.0] * (len(GAPS) - 1); x[gbin(gap)] = 1.0
    return x + [r, r * (1.0 if gap < 50 else 0.0)]

def train(X, y, logistic, iters=600, lr=0.5):
    w = [0.0] * len(X[0])
    for _ in range(iters):
        g = [0.0] * len(w)
        for x, t in zip(X, y):
            z = sum(a * b for a, b in zip(w, x))
            p = 1 / (1 + math.exp(-max(-30, min(30, z)))) if logistic else z
            for j in range(len(w)): g[j] += (p - t) * x[j]
        w = [a - lr * gj / len(X) for a, gj in zip(w, g)]
    return w

def in_half(game_id, half):
    if not half: return True
    even = zlib.crc32(game_id.encode()) % 2 == 0
    return even if half == 'train' else not even

def main():
    half = sys.argv[sys.argv.index('--half') + 1] if '--half' in sys.argv else None
    X, top1, loss, games = [], [], [], []
    for line in open(sys.argv[1]):
        rec = json.loads(line)
        if not in_half(rec['id'], half): continue
        for c, s in (('w', 'white'), ('b', 'black')):
            fs = facts(rec, c); games.append((rec[s]['rating'], fs))
            for l, t, gap in fs:
                X.append(feats(rec[s]['rating'], gap)); top1.append(1 if t else 0); loss.append(min(l, LOSS_CAP) / 100)
    wt = train(X, top1, True)
    wl = train(X, loss, False, lr=0.3)
    res = defaultdict(list)
    for x, t in zip(X, loss): res[x.index(1.0)].append((t - sum(a * b for a, b in zip(wl, x))) ** 2)
    var = [sum(res[i]) / len(res[i]) if res[i] else 1.0 for i in range(len(GAPS) - 1)]
    # Real players vary more than the per-move model assumes (ratings are rough, form varies, the two measures
    # overlap). Scale scores so honest players' per-game scores have a spread of 1.
    zs = []
    for rating, fs in games:
        if len(fs) < 10: continue
        M = E = V = L = EL = VL = 0.0
        for l, t, gap in fs:
            x = feats(rating, gap); p = 1 / (1 + math.exp(-sum(a * b for a, b in zip(wt, x))))
            M += t; E += p; V += p * (1 - p); L += min(l, LOSS_CAP) / 100; EL += max(0.0, sum(a * b for a, b in zip(wl, x))); VL += var[gbin(gap)]
        zs.append(((M - E) / math.sqrt(V) + (EL - L) / math.sqrt(VL)) / math.sqrt(2))
    mean = sum(zs) / len(zs); scale = math.sqrt(sum((z - mean) ** 2 for z in zs) / len(zs))
    model = {'note': f'Fitted on {len(X)} judged moves from real games' + (f' ({half} half)' if half else ''),
             'gaps': GAPS[:-1] + [1e9], 'top1': [round(v, 4) for v in wt], 'loss': [round(v, 4) for v in wl], 'lossVar': [round(v, 4) for v in var],
             'lossCap': LOSS_CAP, 'opening': OPENING, 'decided': DECIDED, 'zScale': round(max(1.0, scale), 3), **THRESHOLDS}
    print(json.dumps(model, indent=2))

main()
