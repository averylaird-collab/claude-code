"""Pick Prizemate's puzzles from the Lichess puzzle database (Creative Commons CC0: free for any use).

Usage: python3 scripts/make-puzzles.py lichess_db_puzzle.csv  (the full file, or any part of it)
Keeps well-liked, well-tested puzzles, spread evenly from beginner to expert, and writes client/public/puzzles.json.
Each puzzle: [id, fen, moves, rating, themes]. As in Lichess, the first move is the opponent's; the player answers.
"""
import csv, json, os, random, sys

PER_BUCKET, LOW, HIGH, STEP = 70, 400, 2800, 100
SKIP = {'short', 'long', 'veryLong', 'oneMove', 'opening', 'middlegame', 'endgame', 'master', 'masterVsMaster', 'superGM', 'crushing', 'advantage', 'equality'}
buckets: dict[int, list] = {}
with open(sys.argv[1], newline='', encoding='utf-8', errors='replace') as f:
    for row in csv.DictReader(f):
        try:
            rating, rd, pop, plays = int(row['Rating']), int(row['RatingDeviation']), int(row['Popularity']), int(row['NbPlays'])
        except (ValueError, KeyError, TypeError):
            continue  # a cut-off last line
        if not (LOW <= rating < HIGH) or rd > 80 or pop < 88 or plays < 800: continue
        moves = row['Moves'].split()
        if len(moves) < 2 or len(moves) > 8: continue
        themes = [t for t in row['Themes'].split() if t not in SKIP][:3]
        buckets.setdefault(rating // STEP, []).append([row['PuzzleId'], row['FEN'], row['Moves'], rating, ' '.join(themes)])
random.seed(64)
out = []
for b in sorted(buckets):
    rows = buckets[b]; random.shuffle(rows); out += rows[:PER_BUCKET]
out.sort(key=lambda p: p[3])
path = os.path.join(os.path.dirname(__file__), '..', 'client', 'public', 'puzzles.json')
with open(path, 'w') as f: json.dump(out, f, separators=(',', ':'))
print(len(out), 'puzzles,', os.path.getsize(path) // 1024, 'KB;', 'ratings', out[0][3], 'to', out[-1][3])
print({b * STEP: min(len(v), PER_BUCKET) for b, v in sorted(buckets.items())})
