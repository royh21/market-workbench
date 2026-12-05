# Market Workbench

A personal daily charting workspace for NYSE and Nasdaq equities.

## Run locally

Requires Python 3.10 or later and a browser that can load KLineChart 10.1.1 from jsDelivr. Run from the repository root.

```sh
python3 -m market.server --demo
```

Open [the local app](http://127.0.0.1:8765). The demo banner identifies synthetic candles, volume, and market cap. Use market-data mode for actual trading history. To use the provisional Alpaca adapter, export `APCA_API_KEY_ID` and `APCA_API_SECRET_KEY` in your shell and run `python3 -m market.server`. You can also put the two variables in a Git-ignored `.env` file at the repo root, one unquoted `NAME=value` per line. Exported values take precedence. The adapter requests historical SIP with a 16-minute cutoff for the 15-minute entitlement window. Feed availability depends on the account. The app uses the Alpaca paper trading host for calendar and asset metadata by default. Set `APCA_TRADING_URL=https://api.alpaca.markets` for live-account credentials. See [STATUS.md](STATUS.md) for validation still needed.

Drawings live in `data/drawings.json`, or `data/demo-drawings.json` in demo mode. To choose a different local folder, set `MARKET_WORKBENCH_DATA`. The SQLite candle cache is disposable. Back up the drawing file separately. Use one running writer per data directory.

## Local accounts

Create an account with an email and password on first launch. The first account in each mode inherits the existing drawing file. Later accounts use separate drawing files. Demo and market-data mode keep separate accounts, and passwords are stored as salted hashes. API clients sign in using JSON at `POST /api/account/login` and send the returned session cookie with subsequent requests.

## Chart controls

Type a ticker and press Enter to open it. Esc cancels ticker entry. Fibonacci levels extend from the leftmost anchor to the right edge and follow the viewport as you pan or zoom. Use the floating drawing toolbar to choose a drawing tool. The crosshair is the default and returns after you place a drawing. Click a drawing and press Delete to remove it, or right-click it to edit its color and thickness. Ctrl+Z undoes a drawing change. Ctrl+C and Ctrl+V copy and paste the selected drawing inside the app. Pasted drawings are shifted slightly so the two copies are visible. Fast ticker entry looks up the exchange automatically in market-data mode. Indicators opens a floating panel where each Style section controls line color and thickness or volume colors. Preferences are saved in the current browser.

Charts start with four years and fetch older candles in two-year increments near the left side, up to 12 years or the available feed history. The candle cache can carry completed sessions across days after checking an overlapping session. After-hours quotes and fundamentals load independently of the chart.

Install the optional Yahoo Finance dependency with `python3 -m pip install -r requirements.txt` in the app's Python environment. It supplies the fundamentals, including the latest annual liabilities and equity. `FINNHUB_API_KEY` can be added to `.env` for an optional fallback when Yahoo Finance has no market-cap value. Alpaca supplies candles and the technical snapshot independently.

## Local API for Codex

Use a qualified symbol such as `NASDAQ:AAPL` or `NYSE:IBM`. Each drawing point has a numeric price and an epoch timestamp in milliseconds. Use timestamps from returned candles to anchor drawings precisely.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/symbol/AAPL` | Resolve a ticker to its listing exchange |
| GET | `/api/fundamentals/NASDAQ:AAPL` | Read market capitalization |
| GET | `/api/chart/AAPL?exchange=NASDAQ` | Resolve an unqualified ticker and load its chart |
| GET | `/api/chart/NASDAQ:AAPL` | Read daily OHLCV, indicator values, and extended-hours data |
| GET | `/api/profile/NASDAQ:AAPL?anchor=<epoch-ms>` | Read estimated anchored volume bins |
| GET | `/api/drawings/NASDAQ:AAPL` | List saved annotations |
| POST | `/api/drawings/NASDAQ:AAPL` | Create an annotation with a tool name and points |
| PUT | `/api/drawings/NASDAQ:AAPL/<id>` | Update an annotation |
| DELETE | `/api/drawings/NASDAQ:AAPL/<id>` | Delete an annotation |

POST and PUT take JSON such as `{"name":"horizontalStraightLine","points":[{"timestamp":1764546000000,"value":220}]}`. The sidebar checks for API changes every five seconds and also has a Refresh button. The chart endpoint accepts settings such as `?sma=20,50,150,200&stochastic=14,3,3`. The response contains indicator parameters and timestamp-keyed rows.

To keep drawings in a separate syncable folder, set `MARKET_WORKBENCH_DRAWINGS` to the full path of the desired JSON file. The demo always uses its own file.

## Checks

```sh
python3 -m unittest discover -s tests
```

Run the server, storage, and market adapter from `market/`. Browser code lives in `static/`. Add coherent feature branches when work spans several changes and update STATUS.md with verification and remaining work.
