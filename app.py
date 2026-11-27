import os
import time
import calendar
import threading
from collections import deque
from datetime import datetime

import requests
from dotenv import load_dotenv
from flask import Flask, render_template, request, jsonify

load_dotenv()

app = Flask(__name__)

API_KEY = os.getenv("TWELVE_DATA_API_KEY", "")
API_BASE_URL = os.getenv("TWELVE_DATA_BASE_URL", "https://api.twelvedata.com").rstrip("/")
# Free Twelve Data plan allows ~8 credits/minute. Set higher on a paid plan.
CREDITS_PER_MINUTE = int(os.getenv("TWELVE_DATA_CREDITS_PER_MIN", "8"))

DEFAULT_WATCHLIST = [
    "AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "TSLA",
    "META", "AMD", "NFLX", "JPM", "BTC/USD", "ETH/USD",
]
VALID_INTERVALS = {"1min", "5min", "15min", "30min", "1h", "1day", "1week"}

CACHE_TTL = {"quote": 300, "series": 900, "search": 3600}
_cache = {}              # key -> (timestamp, data)
_credit_times = deque()  # timestamps of recent provider calls (1 credit each)
_lock = threading.Lock()


class MarketDataError(Exception):
    """Safe-to-show error message."""


class RateLimited(MarketDataError):
    """Provider or local credit budget exhausted."""


def _reserve_credit():
    """Sliding 60-second window so we never exceed the plan's credit limit."""
    now = time.time()
    with _lock:
        while _credit_times and now - _credit_times[0] > 60:
            _credit_times.popleft()
        if len(_credit_times) >= CREDITS_PER_MINUTE:
            return False
        _credit_times.append(now)
        return True


def _td_get(endpoint, params):
    if not API_KEY:
        raise MarketDataError("Data currently unavailable: TWELVE_DATA_API_KEY is not configured.")
    if not _reserve_credit():
        raise RateLimited("rate limit reached for this minute.")

    try:
        resp = requests.get(f"{API_BASE_URL}/{endpoint}",
                            params={**params, "apikey": API_KEY}, timeout=10)
    except requests.RequestException as exc:
        raise MarketDataError(f"Data currently unavailable ({type(exc).__name__}).")

    try:
        data = resp.json()
    except ValueError:
        raise MarketDataError("Data currently unavailable (invalid response from provider).")

    if resp.status_code == 429 or (isinstance(data, dict) and data.get("code") == 429):
        raise RateLimited("rate limit reached at provider.")
    if isinstance(data, dict) and data.get("status") == "error":
        raise MarketDataError(f"Data currently unavailable: {data.get('message', 'provider error')}")
    return data


def _fetch(key, ttl, endpoint, params):
    """Return (data, stale). Uses fresh cache, else fetches; falls back to stale cache when rate limited."""
    now = time.time()
    entry = _cache.get(key)
    if entry and now - entry[0] < ttl:
        return entry[1], False
    try:
        data = _td_get(endpoint, params)
    except RateLimited:
        if entry:
            return entry[1], True
        raise
    _cache[key] = (now, data)
    return data, False


def _num(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _normalize_quote(d):
    if not isinstance(d, dict) or "close" not in d:
        return {"available": False}
    wk = d.get("fifty_two_week") or {}
    return {
        "available": True,
        "symbol": d.get("symbol"),
        "name": d.get("name"),
        "exchange": d.get("exchange"),
        "price": _num(d.get("close")),
        "change": _num(d.get("change")),
        "percent_change": _num(d.get("percent_change")),
        "open": _num(d.get("open")),
        "high": _num(d.get("high")),
        "low": _num(d.get("low")),
        "previous_close": _num(d.get("previous_close")),
        "volume": _num(d.get("volume")),
        "average_volume": _num(d.get("average_volume")),
        "fifty_two_week_high": _num(wk.get("high")),
        "fifty_two_week_low": _num(wk.get("low")),
        "market_open": d.get("is_market_open"),
        "timestamp": d.get("timestamp"),
    }


def _to_time(dt_str):
    """Daily bars: 'YYYY-MM-DD'. Intraday: unix seconds (exchange-local time treated as UTC)."""
    if " " in dt_str:
        return calendar.timegm(datetime.strptime(dt_str, "%Y-%m-%d %H:%M:%S").timetuple())
    return dt_str


def _json_error(message, status):
    return jsonify(ok=False, error=message), status


@app.route("/")
def dashboard():
    return render_template("dashboard.html",
                           default_watchlist=DEFAULT_WATCHLIST,
                           api_configured=bool(API_KEY))


@app.get("/api/market/quote/<path:symbol>")
def quote(symbol):
    try:
        raw, stale = _fetch(f"quote:{symbol}", CACHE_TTL["quote"], "quote", {"symbol": symbol})
    except MarketDataError as exc:
        return _json_error(str(exc), 503)
    data = _normalize_quote(raw)
    data["stale"] = stale
    return jsonify(ok=True, data=data)


@app.get("/api/market/watchlist")
def watchlist():
    symbols = [s.strip() for s in request.args.get("symbols", "").split(",") if s.strip()][:20]
    if not symbols:
        return _json_error("No symbols given.", 400)

    # One cached request per symbol, so only expired symbols use credits.
    out = {}
    for s in symbols:
        try:
            raw, stale = _fetch(f"quote:{s}", CACHE_TTL["quote"], "quote", {"symbol": s})
            item = _normalize_quote(raw)
            item["stale"] = stale
        except MarketDataError as exc:
            item = {"available": False, "error": str(exc)}
        out[s] = item
    return jsonify(ok=True, data=out)


@app.get("/api/market/history/<path:symbol>")
def history(symbol):
    interval = request.args.get("interval", "1day")
    if interval not in VALID_INTERVALS:
        return _json_error("Unsupported interval.", 400)
    size = min(max(request.args.get("outputsize", default=300, type=int) or 300, 10), 5000)

    try:
        raw, stale = _fetch(f"ts:{symbol}:{interval}:{size}", CACHE_TTL["series"], "time_series",
                            {"symbol": symbol, "interval": interval, "outputsize": size})
    except MarketDataError as exc:
        return _json_error(str(exc), 503)

    candles = []
    for v in raw.get("values") or []:
        o, h, l, c = _num(v.get("open")), _num(v.get("high")), _num(v.get("low")), _num(v.get("close"))
        if None in (o, h, l, c):
            continue
        candles.append({
            "time": _to_time(v["datetime"]),
            "open": o, "high": h, "low": l, "close": c,
            "volume": _num(v.get("volume")) or 0,
        })
    candles.sort(key=lambda x: x["time"])  # provider sends newest first

    if not candles:
        return _json_error("Data currently unavailable: no historical data returned.", 503)
    return jsonify(ok=True, data={"symbol": symbol, "interval": interval,
                                  "stale": stale, "candles": candles})


@app.get("/api/market/search")
def search():
    q = request.args.get("q", "").strip()
    if not q:
        return jsonify(ok=True, data=[])
    try:
        raw, _ = _fetch(f"search:{q.lower()}", CACHE_TTL["search"], "symbol_search", {"symbol": q})
    except MarketDataError as exc:
        return _json_error(str(exc), 503)
    results = [{
        "symbol": r.get("symbol"),
        "name": r.get("instrument_name"),
        "exchange": r.get("exchange"),
        "type": r.get("instrument_type"),
        "country": r.get("country"),
    } for r in (raw.get("data") or [])[:10]]
    return jsonify(ok=True, data=results)


@app.errorhandler(404)
def not_found(_):
    return _json_error("Not found.", 404)


if __name__ == "__main__":
    app.run(debug=os.getenv("FLASK_DEBUG") == "1", port=int(os.getenv("PORT", 5000)))