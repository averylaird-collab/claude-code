"""Can the crypto US-open breakout clear higher fees? Variants of the 30-minute rule, all declared BEFORE running.

Base: BTC/ETH/SOL, range 9:30-10:00 ET, entry on the first 5m close outside it, stop at the other side,
exit 16:00 ET. Variants (each changes one thing):
  tp1      take profit at 1R (R = entry-to-stop distance). If stop and target fall in the same bar, count the stop.
  tp2      take profit at 2R.
  be1      move the stop to entry once price has gone +1R in our favour (checked on the bar's close).
  narrow   trade only if today's range width (bp) is below the median of that coin's previous 20 ranges.
  wide     the complement of narrow.
  with_on  trade only breakouts in the direction of the overnight move (9:30 open vs previous 16:00 close).
  against  the complement of with_on.
  early    only entries at or before 12:00 ET.
  hold     exit at the next weekday's 9:30 open instead of 16:00 (stop stays live overnight).
Win rate and gross bp per trade are reported; the breakeven fee is the gross bp per trade.
Robustness: per-day basket t after 5bp, separately for the first and second half of days.
Usage: python3 -I variants.py <data root with bin/>"""
import csv, glob, math, sys, statistics as S, datetime as D, zoneinfo
from collections import defaultdict

ROOT = sys.argv[1]; NY = zoneinfo.ZoneInfo("America/New_York")
COINS = ("BTCUSDT", "ETHUSDT", "SOLUSDT")


def load(sym):
    bars = []
    for f in sorted(glob.glob(f"{ROOT}/bin/{sym}-5m-*.csv")):
        for r in csv.reader(open(f)):
            if r[0] == "open_time":
                continue
            t = int(r[0]); t = t // 1000000 if t > 10**14 else t // 1000
            bars.append((t, float(r[1]), float(r[2]), float(r[3]), float(r[4])))
    bars.sort()
    return bars


def by_day(bars):
    idx = {b[0]: i for i, b in enumerate(bars)}
    days = defaultdict(list)
    for i, b in enumerate(bars):
        d = D.datetime.fromtimestamp(b[0], NY)
        if d.weekday() < 5:
            m = (d.hour * 60 + d.minute) - (9 * 60 + 30)
            if 0 <= m < 390:
                days[d.date()].append((m, i))
    return days, idx


def simulate(bars, days, variant):
    out = []; prev_close = {}; widths = []
    keys = sorted(days)
    for di, day in enumerate(keys):
        sess = days[day]
        if len(sess) < 70 or sess[0][0] != 0:
            continue
        rng = [bars[i] for m, i in sess if m < 30]; rest = [(m, i) for m, i in sess if m >= 30]
        hi = max(b[2] for b in rng); lo = min(b[3] for b in rng); op = rng[0][1]
        width = (hi - lo) / op * 1e4
        med = S.median(widths[-20:]) if len(widths) >= 20 else None
        widths.append(width)
        pc = prev_close.get("c"); prev_close["c"] = bars[sess[-1][1]][4]
        if variant in ("narrow", "wide") and (med is None or (width < med) != (variant == "narrow")):
            continue
        for k in range(len(rest) - 1):
            m, i = rest[k]; c = bars[i][4]
            if not (c > hi or c < lo):
                continue
            d = 1 if c > hi else -1
            if variant == "early" and m + 5 > 150:
                break
            if variant in ("with_on", "against"):
                if pc is None:
                    break
                on = 1 if op > pc else -1
                if (on == d) != (variant == "with_on"):
                    break
            stop = lo if d > 0 else hi; R = abs(c - stop)
            tp = c + d * R * (1 if variant == "tp1" else 2) if variant in ("tp1", "tp2") else None
            if variant == "hold":
                nxt = keys[di + 1] if di + 1 < len(keys) else None
                if nxt is None or not days[nxt] or days[nxt][0][0] != 0:
                    break
                end_i = days[nxt][0][1]; path = range(i + 1, end_i)
                ex = bars[end_i][1]
            else:
                path = [j for _, j in rest[k + 1:]]; ex = bars[rest[-1][1]][4]
            for j in path:
                o, h, l, cc = bars[j][1:]
                if (d > 0 and l <= stop) or (d < 0 and h >= stop):
                    ex = (min(o, stop) if d > 0 else max(o, stop)); break
                if tp is not None and ((d > 0 and h >= tp) or (d < 0 and l <= tp)):
                    ex = (max(o, tp) if d > 0 else min(o, tp)); break
                if variant == "be1" and d * (cc - c) >= R:
                    stop = c
            out.append((day, d * (ex / c - 1) * 1e4))
            break
    return out


def tstat(xs):
    if len(xs) < 3:
        return float("nan")
    m = sum(xs) / len(xs); sd = math.sqrt(sum((x - m) ** 2 for x in xs) / (len(xs) - 1)) or 1e-9
    return m / (sd / math.sqrt(len(xs)))


if __name__ == "__main__":
    data = {}
    for s in COINS:
        b = load(s); dd, _ = by_day(b); data[s] = (b, dd)
    print(f"{'variant':8s} {'trades':>6s} {'win':>5s} {'gross bp/trade':>14s} {'basket bp/day':>13s} "
          f"{'t@5bp':>6s} {'1st half':>8s} {'2nd half':>8s} {'t@10bp':>6s}")
    for v in ("base", "tp1", "tp2", "be1", "narrow", "wide", "with_on", "against", "early", "hold"):
        tr = []; byd = defaultdict(list)
        for s in COINS:
            for day, r in simulate(*data[s], v):
                tr.append(r); byd[day].append(r)
        days = sorted(byd); daily = [sum(byd[d]) / len(byd[d]) for d in days]
        h = len(daily) // 2
        f = lambda xs, c: tstat([x - c for x in xs])
        print(f"{v:8s} {len(tr):6d} {sum(r > 0 for r in tr) / len(tr):5.0%} {sum(tr) / len(tr):+14.1f} "
              f"{sum(daily) / len(daily):+13.1f} {f(daily, 5):+6.2f} {f(daily[:h], 5):+8.2f} {f(daily[h:], 5):+8.2f} {f(daily, 10):+6.2f}")
