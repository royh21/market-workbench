# Plan and handoff

## Implemented

- Local Git repository. No upstream configured.
- One daily chart for NYSE and Nasdaq. The Alpaca adapter verifies the listing exchange, uses the exchange calendar to keep regular-session bars, and fetches delayed after-hours trades independently.
- SMA, Volume, Stochastic, RSI, CCI, Bollinger Bands, and Ichimoku. The UI and the analysis API share the Python calculations. The browser remembers indicator settings.
- Fibonacci, horizontal lines, trendlines, rectangles, price and percentage range, brush, and anchored volume profile. Volume profile uses 24 price bins and approximates volume distribution using 30-minute bars. Demo mode uses synthetic data.
- Local HTTP API for candles, indicator values, profile data, and drawing CRUD. The chart periodically picks up API edits. Drawing data is saved per exchange and ticker in one versioned JSON file. SQLite caches retrievable candles.

## Chart feedback

- Color-coded regular and after-hours moves and candle-matched volume.
- Keyboard ticker entry with automatic exchange lookup and Esc cancellation.
- Floating indicator panel with persistent per-line style settings.
- Optional Finnhub market-cap lookup, with synthetic values in demo mode.

## Drawing workflow

- Explicit Enter handling for ticker input and automatic exchange lookup.
- Floating tool palette with crosshair selection, drawing style dialog, persistent styles, and drawing keyboard shortcuts.
- Right-side Fibonacci labels and right-aligned anchored profile bars with up/down volume.
- HTTP regression coverage for deleting and restoring the same ID with its style intact.

## Data provenance

- Demo mode shows a visible simulated-data banner.
- Nasdaq reused SPCX for SpaceX after the prior ETF changed its ticker to SPCK. The server clamps SpaceX history and profile requests to the June 12, 2026 listing date and filters older cached candles on read.
- Fibonacci retracements extend to the right edge of the visible chart.

## Loading and sidebar

- Charts start with four years of regular-session candles and extend when the viewport approaches the left edge. The cache carries completed sessions across days when an overlapping session matches the feed.
- An indeterminate progress bar appears above the plot when older candles are loading. The bottom time axis routes wheel gestures to the chart zoom handler. Loading overlays identify the requested ticker and range. Extended-hours quotes and Yahoo Finance fundamentals load separately.
- The sidebar includes the fields from the existing scrutiny scripts. The annual liabilities-to-equity calculation is explicitly labeled. Finnhub is an optional market-cap fallback.

## Accounts and fundamentals

- Email/password signup, login and logout on the local server. The first account in each mode inherits the existing drawing file. Other accounts use isolated drawing files.
- Fundamental colors compare enterprise value with market cap and debt with cash. Liabilities/equity and current ratio use the requested thresholds.

## Cloudflare Tunnel

- The server accepts one explicitly configured HTTPS tunnel hostname in addition to loopback, checks the request origin, and issues Secure cookies for tunnel sessions.
- The README covers a named tunnel and an email-gated Cloudflare Access policy, with token validation at the connector. Deployment and external access have not been enabled.

## Verified in the development environment

- Python compilation, frontend startup and drawing round trip with a stub chart adapter, and thirteen Python regression tests.
- The tests exercise the HTTP handler with in-memory connections, 31 drawings, per-symbol isolation, persistence across store instances, update and delete, indicator calculations, profile volume conservation, and an early-close after-hours fixture.

## Acceptance and follow-up

1. Start the app on a machine that permits loopback sockets and can load KLineChart 10.1.1. Exercise zoom, anchoring, brush, edit, undo, indicator panes and cloud projection, and switching symbols. Confirm drawings added via the API appear on the chart.
2. Start with locally configured Alpaca credentials. Validate asset lookup, calendar permissions, the delayed SIP feed, quote timestamps, regular-session OHLCV against a reference, and availability of the earliest anchored profile bar. Check a normal market day and an early close. The implementation derives historical regular candles from 30-minute bars and the current session from one-minute bars, so auction handling may differ from provider daily candles.
3. Once needed, configure a one-writer Google Drive drawing backup. Keep the SQLite cache in a local directory or exclude it from sync. Watchlists are a later feature.

The execution environment rejects binding loopback sockets and cannot resolve the chart CDN. No real Alpaca account was used in development. Browser and authenticated data acceptance remain open.
