# StockPulse

![StockPulse dashboard](docs/screenshot.png)

A dark, trading-terminal style stock dashboard built with Flask. It shows live
quotes, historical candlestick charts, a market watchlist, and symbol search,
powered by the [Twelve Data](https://twelvedata.com/) API.

> **Status: first slice.** Authentication, a database, portfolio, alerts,
> paper trading, news, and financial statements are not implemented yet.
> See [Roadmap](#roadmap).

---

## Features

- **Main chart:** candlestick, line, and area modes; volume bars; SMA 20;
  time ranges 1D to MAX; reset zoom.
- **Quote header:** price, change, percent change, open, high, low, previous
  close, volume, average volume, 52-week high and low, and market open/closed
  status.
- **Market watch sidebar:** default symbols, add and remove, sort by A–Z,
  price, or % change. The watchlist is stored in browser localStorage. If a
  refresh fails, the sidebar shows the reason and keeps the last known prices.
- **Global search:** company names, tickers, ETFs, indices, and crypto, with
  Enter to select the top result.
- **API protection:** a local credit limiter for the free plan, per-symbol
  caching, and stale-data fallback when rate-limited.

The app shows only data from the provider. When data is unavailable, the UI
says so rather than displaying made-up numbers.

---

## Project structure

```
stockpulse/
├── app.py                    # Flask app: routes, Twelve Data client, cache, rate limiter
├── requirements.txt
├── .env.example              # Template for environment variables
├── .gitignore
├── README.md
├── docs/
│   └── screenshot.jpg        # Image shown above (add your own)
├── templates/
│   └── dashboard.html        # Single-page dashboard
└── static/
    ├── css/
    │   └── style.css         # Dark terminal theme
    └── js/
        └── dashboard.js      # Charts, watchlist, search, polling
```

---

## Requirements

- Python 3.10 or newer
- A Twelve Data API key (the free tier works, with limits)
- Internet access from the machine running the app

---

## Setup

### 1. Get the code

```bash
cd stockpulse
```

### 2. Create a virtual environment

macOS / Linux:

```bash
python3 -m venv venv
source venv/bin/activate
```

Windows (PowerShell):

```powershell
python -m venv venv
venv\Scripts\Activate.ps1
```

### 3. Install dependencies

```bash
pip install -r requirements.txt
```

### 4. Configure environment variables

```bash
cp .env.example .env
```

Edit `.env`:

```ini
TWELVE_DATA_API_KEY=your_real_key_here
TWELVE_DATA_BASE_URL=https://api.twelvedata.com
TWELVE_DATA_CREDITS_PER_MIN=8
FLASK_DEBUG=0
PORT=5000
```

| Variable | Purpose |
| --- | --- |
| `TWELVE_DATA_API_KEY` | Your Twelve Data key. Required. Never commit it. |
| `TWELVE_DATA_BASE_URL` | API base URL. Leave the default unless the provider changes it. |
| `TWELVE_DATA_CREDITS_PER_MIN` | Maximum provider calls per rolling minute. The free plan is about 8. Raise it on a paid plan. |
| `FLASK_DEBUG` | `1` enables debug mode for development only. Keep `0` otherwise. |
| `PORT` | Port to serve on. Default `5000`. |

### 5. Run

```bash
python app.py
```

Open <http://localhost:5000>.

Restart the app after editing `.env`.

---

## Running in production

Do not use the built-in development server in production. Use Gunicorn:

```bash
gunicorn -w 1 -b 0.0.0.0:8000 app:app
```

Notes for production:

- Use **one worker** while the cache and rate limiter are in memory. Each
  worker keeps its own cache and credit counter, so several workers can exceed
  the provider limit. Move these to Redis to scale out (see [Roadmap](#roadmap)).
- Put the app behind a reverse proxy (Nginx or Caddy) that terminates HTTPS.
- Set `FLASK_DEBUG=0`.
- Keep `.env` on the server only, with restricted file permissions.

---

## API endpoints

Responses use the form `{"ok": true, "data": ...}` or
`{"ok": false, "error": "..."}`.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/` | Dashboard page |
| GET | `/api/market/quote/<symbol>` | One quote. Includes `stale: true` when served from cache during rate limiting. |
| GET | `/api/market/watchlist?symbols=AAPL,MSFT` | Quotes for several symbols, keyed by symbol (up to 20). A symbol that fails has `available: false` and an `error` message. |
| GET | `/api/market/history/<symbol>?interval=1day&outputsize=252` | OHLCV candles, oldest first. Intervals: `1min`, `5min`, `15min`, `30min`, `1h`, `1day`, `1week`. Includes `stale` when cached. |
| GET | `/api/market/search?q=apple` | Symbol search, up to 10 results. |

Symbols containing `/` (for example `BTC/USD`) work in the path. The frontend
encodes them.

Example:

```bash
curl "http://localhost:5000/api/market/quote/AAPL"
```

---

## How rate limiting works

The Twelve Data free plan allows roughly 8 API credits per minute. StockPulse:

1. **Counts its own calls** in a rolling 60-second window and refuses any call
   that would exceed `TWELVE_DATA_CREDITS_PER_MIN`.
2. **Caches results:** quotes for 5 minutes, historical candles for 15 minutes,
   and search results for 1 hour. Repeated page loads don't use extra credits.
3. **Falls back to stale data.** If a call is rate-limited and an older cached
   value exists, the app returns it with `stale: true`.
4. **Reports the limit** when no cached value exists. The error appears in the
   watchlist sidebar or the chart status line.

The app's counter resets on a rolling basis, so the limit clears about a minute
after the oldest call in the window. The provider may also enforce a daily
credit cap that the app cannot see. If errors continue after a minute, check
your usage on the Twelve Data dashboard.

The dashboard refreshes the quote header and watchlist every 60 seconds. Because
quotes are cached for 5 minutes, most refreshes make no provider calls.

---

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| "TWELVE_DATA_API_KEY is not configured" | `.env` is missing, misnamed, or not in the folder where you run `app.py`. |
| "rate limit reached" | Wait about a minute. Reduce the number of watched symbols, or use a higher plan and set `TWELVE_DATA_CREDITS_PER_MIN`. If it persists, check the daily cap on your dashboard. |
| Invalid key or authentication error from the provider | The key is wrong or expired. Copy it again from the Twelve Data dashboard. |
| Watchlist rows show "—" or "unavailable" | Usually rate limiting or an unsupported symbol. Hover over the row to see the reason, or call the quote endpoint directly. |
| Chart says "no historical data returned" | The symbol may not be supported on your plan, or the interval and range returned no data. |
| Header shows "API KEY MISSING" | Same as the first row. Restart `app.py` after editing `.env`. |
| Changes to `app.py` have no effect | Restart the Python process. Flask does not reload automatically when `FLASK_DEBUG=0`. |
| Screenshot does not show in this README | Place the file at `docs/screenshot.jpg`. The name is case-sensitive. |

To check the API directly, open this in your browser while the app is running:

```
http://localhost:5000/api/market/quote/AAPL
```

---

## Security notes

- The API key is read on the server from the environment and is never sent to
  the browser.
- `.env` is listed in `.gitignore`. Do not commit it.
- Input is limited: watchlist requests take up to 20 symbols, history output
  size is capped, and intervals are checked against an allowlist.
- The frontend escapes provider text before inserting it into the page.
- The current version has no login and stores no user data on the server, so
  CSRF protection is not needed yet. Add Flask-WTF and Flask-Login before
  adding any form that changes server data.

---

## Roadmap

- [ ] SQLAlchemy models and migrations (SQLite first)
- [ ] Authentication (Flask-Login) and per-user watchlists stored in the database
- [ ] Portfolio: holdings, cost basis, unrealized P/L, allocation
- [ ] Price and percentage alerts with history
- [ ] Paper-trading simulator (simulation only, no broker connection)
- [ ] Financial statements, earnings, and cash flow panels (depends on plan)
- [ ] Market news module
- [ ] Indicators beyond SMA 20 (EMA, RSI, MACD, Bollinger, VWAP)
- [ ] Redis-backed cache and rate limiter for multi-worker deployments
- [ ] Automated tests (backend, API, frontend, security, responsive)

---

## License

Add a license before publishing.
