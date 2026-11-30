"""Flatten the paper-test ledger into dashboard rows: one row per coin per weekday.
Usage: python3 -I export_rows.py <ledger.json> <out.json>
Output: {"rows": [...], "meta": [...]} with the rule script's own code in meta, read from disk."""
import json, os, sys

led = json.load(open(sys.argv[1]))
rows = []
for day, rec in sorted(led["days"].items()):
    for coin in ("BTC", "ETH", "SOL"):
        c = rec.get(coin, {})
        src = "binance" if "binance" in c else ("yahoo" if "yahoo" in c else None)
        t = c.get(src) if src else None
        if not t or "error" in t:
            rows.append({"date": day, "coin": coin, "source": src or "none", "status": "no data", "side": "",
                         "entry_time": "", "exit_time": "", "exit_reason": "", "entry": None, "exit": None,
                         "stop_bp": None, "gross_bp": None})
            continue
        traded = bool(t.get("side"))
        rows.append({"date": day, "coin": coin, "source": src, "status": "traded" if traded else "no breakout",
                     "side": t.get("side") or "", "entry_time": t.get("entry_time", ""), "exit_time": t.get("exit_time", ""),
                     "exit_reason": t.get("exit_reason", ""),
                     "entry": t.get("entry"), "exit": t.get("exit"),
                     "stop_bp": round(t["stop_bp"], 1) if traded else None,
                     "gross_bp": round(t["gross_bp"], 1) if traded else None})
here = os.path.dirname(os.path.abspath(__file__))
meta = [{"label": "paper_breakout.py", "value": open(os.path.join(here, "paper_breakout.py")).read(), "type": "code", "lang": "python"},
        {"label": "export_rows.py", "value": open(os.path.abspath(__file__)).read(), "type": "code", "lang": "python"},
        {"label": "Input", "value": "breakout-research/paper/ledger.json (Binance USDT-M perp 5m bars, Yahoo USD spot 5m bars for same-day results)"},
        {"label": "Ledger updated", "value": led.get("updated", "")}]
json.dump({"rows": rows, "meta": meta}, open(sys.argv[2], "w"))
print(len(rows), "rows")
