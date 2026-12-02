"""Paper test of the crypto US-open breakout. Rule frozen from the backtest (breakout.py / robust.py), not tuned:

  Coins     BTC, ETH, SOL, equal weight. Weekdays only (same as the backtest).
  Range     high/low of the 5-minute bars from 9:30 to 10:00 ET (first 30 minutes).
  Entry     first 5-minute bar after 10:00 that CLOSES outside the range, at that close, in the breakout direction.
            One trade per coin per day. No entry on the last bar (15:55).
  Stop      other side of the range. If a bar opens past the stop, exit at that open, else at the stop.
  Exit      16:00 ET close if the stop was not hit.
  Costs     reported gross and at 2 / 5 / 10 bp round trip (fees + spread; check your venue's real fees).

Data
  yahoo    BTC-USD / ETH-USD / SOL-USD 5m bars (USD spot), available the same afternoon -> preliminary result.
  binance  USDT-M perp 5m bars from data.binance.vision (the backtest's own source), published the next day
           -> confirmed result. The summary uses binance when present, otherwise yahoo.

Usage
  python3 -I paper_breakout.py <ledger.json> [YYYY-MM-DD ...]
    With no dates: today's session (if it has ended) via yahoo, plus binance for every logged or missing
    weekday since START that does not have it yet.
"""
import csv, io, json, math, os, sys, time, urllib.request, zipfile, datetime as D, zoneinfo

NY = zoneinfo.ZoneInfo("America/New_York")
COINS = {"BTC": ("BTC-USD", "BTCUSDT"), "ETH": ("ETH-USD", "ETHUSDT"), "SOL": ("SOL-USD", "SOLUSDT")}
START = D.date(2026, 11, 2)          # first weekday after the backtest data ends (2026-10) = out of sample
W_MIN = 30
CA = "/root/.ccr/ca-bundle.crt"


def get(url):
    import ssl
    ctx = ssl.create_default_context(cafile=CA) if os.path.exists(CA) else None
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    for i in range(4):
        try:
            with urllib.request.urlopen(req, timeout=30, context=ctx) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return 404, b""
            err = e
        except Exception as e:
            err = e
        time.sleep(2 * (i + 1))
    raise err


def session_bars(day, bars):
    """bars: [(t, o, h, l, c)] -> 5m bars of day's 9:30-16:00 ET session keyed by minutes after 9:30."""
    o = D.datetime.combine(day, D.time(9, 30), NY).timestamp()
    out = {}
    for t, *ohlc in bars:
        m = (t - o) / 60
        if 0 <= m < 390 and m % 5 == 0:
            out[int(m)] = tuple(ohlc)
    return out


def yahoo(sym, day):
    st, raw = get(f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?interval=5m&range=5d")
    r = json.loads(raw)["chart"]["result"][0]; q = r["indicators"]["quote"][0]
    bars = [(t, o, h, l, c) for t, o, h, l, c in zip(r["timestamp"], q["open"], q["high"], q["low"], q["close"])
            if None not in (o, h, l, c)]
    return session_bars(day, bars)


def binance(sym, day):
    st, raw = get(f"https://data.binance.vision/data/futures/um/daily/klines/{sym}/5m/{sym}-5m-{day}.zip")
    if st == 404:
        return None
    z = zipfile.ZipFile(io.BytesIO(raw))
    bars = []
    for r in csv.reader(io.TextIOWrapper(z.open(z.namelist()[0]))):
        if r[0] == "open_time":
            continue
        t = int(r[0]); t = t // 1000000 if t > 10**14 else t // 1000
        bars.append((t, float(r[1]), float(r[2]), float(r[3]), float(r[4])))
    return session_bars(day, bars)


def hm(day, m):
    return (D.datetime.combine(day, D.time(9, 30), NY) + D.timedelta(minutes=m)).strftime("%H:%M")


def trade(day, bars):
    """Apply the frozen rule. Returns a dict describing the day (traded or not), or None if data is incomplete."""
    rng = [bars.get(m) for m in range(0, W_MIN, 5)]
    rest_keys = list(range(W_MIN, 390, 5))
    missing = sum(bars.get(m) is None for m in range(0, 390, 5))
    if any(b is None for b in rng) or missing > 6:
        return None
    hi = max(b[1] for b in rng); lo = min(b[2] for b in rng)
    rest = [(m, bars[m]) for m in rest_keys if m in bars]
    base = {"range_hi": hi, "range_lo": lo, "missing_bars": missing}
    for k in range(len(rest) - 1):
        m, (o, h, l, c) = rest[k]
        if c > hi or c < lo:
            d = 1 if c > hi else -1
            stop = lo if d > 0 else hi
            ex, ex_m, why = rest[-1][1][3], rest[-1][0] + 5, "close"
            for m2, (o2, h2, l2, c2) in rest[k + 1:]:
                if d > 0 and l2 <= stop:
                    ex, ex_m, why = min(o2, stop), m2, "stop"; break
                if d < 0 and h2 >= stop:
                    ex, ex_m, why = max(o2, stop), m2, "stop"; break
            return {**base, "side": "long" if d > 0 else "short", "entry_time": hm(day, m + 5), "entry": c,
                    "stop": stop, "stop_bp": abs(c - stop) / c * 1e4, "exit_time": hm(day, ex_m), "exit": ex,
                    "exit_reason": why, "gross_bp": d * (ex / c - 1) * 1e4}
    return {**base, "side": None}


def weekdays(a, b):
    d = a
    while d <= b:
        if d.weekday() < 5:
            yield d
        d += D.timedelta(days=1)


def main():
    path = sys.argv[1]
    led = json.load(open(path)) if os.path.exists(path) else {"rule": __doc__.split("Data")[0].strip(), "days": {}}
    now = D.datetime.now(NY); today = now.date()
    session_over = now >= D.datetime.combine(today, D.time(16, 5), NY)
    dates = [D.date.fromisoformat(x) for x in sys.argv[2:]] or list(weekdays(START, today))
    for day in dates:
        if day.weekday() >= 5 or (day == today and not session_over) or day > today:
            continue
        rec = led["days"].setdefault(str(day), {})
        for coin, (ysym, bsym) in COINS.items():
            c = rec.setdefault(coin, {})
            if "binance" not in c:
                b = binance(bsym, day)
                if b is not None:
                    c["binance"] = trade(day, b) or {"error": "incomplete data"}
            if "binance" not in c and "yahoo" not in c and (today - day).days <= 5:
                c["yahoo"] = trade(day, yahoo(ysym, day)) or {"error": "incomplete data"}
        if not any(rec.values()):
            del led["days"][str(day)]
    led["updated"] = now.strftime("%Y-%m-%d %H:%M ET")
    json.dump(led, open(path, "w"), indent=1, sort_keys=True)
    summary(led)


def summary(led):
    daily = []
    for day, rec in sorted(led["days"].items()):
        rs = []
        for coin, c in rec.items():
            t = c.get("binance") or c.get("yahoo")
            if t and t.get("side"):
                rs.append(t["gross_bp"])
        if rs:
            daily.append((day, sum(rs) / len(rs), len(rs)))
    print(f"paper days with trades: {len(daily)}  trades: {sum(n for *_, n in daily)}")
    for cost in (0, 2, 5, 10):
        xs = [r - cost for _, r, _ in daily]
        if len(xs) >= 2:
            m = sum(xs) / len(xs); sd = math.sqrt(sum((x - m) ** 2 for x in xs) / (len(xs) - 1)) or 1e-9
            print(f"  cost {cost:2d}bp: avg {m:+7.2f} bp/day  total {sum(xs):+8.1f} bp  t {m / (sd / math.sqrt(len(xs))):+.2f}")


if __name__ == "__main__":
    main()
