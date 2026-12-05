# Plan and handoff

## Current milestone

- Local Git repository on main, ready for an upstream later.
- One daily chart view with explicit exchange and ticker entry.
- Loopback HTTP API for structured candles and drawing CRUD.
- Versioned JSON drawing storage with an atomic replacement and a process-wide write lock. SQLite is used for the candle cache.
- Browser wiring for basic drawings, price-range and rectangle overlays, moving averages, volume, RSI, CCI, and Bollinger Bands.
- Synthetic demo mode and a provisional delayed SIP adapter.

## Verification

- Run `python3 -m compileall -q market`.
- Storage smoke check passed with 31 drawings, two symbols, a new store instance, update, and deletion. The demo provider returned more than 200 candles.
- HTTP smoke check is pending because the execution sandbox rejects socket creation.
- Browser drawing interactions and actual delayed quotes still need verification. The development shell cannot resolve the CDN or provider hosts, and no Alpaca credentials were used.

## Next milestones

1. Open the browser demo and validate KLineChart rendering, brush and drag events, selection, update, and per-symbol restoration. Package the pinned chart asset locally when possible.
2. Validate delayed SIP coverage with credentials. Use an exchange calendar for holidays and early closes, confirm regular-session OHLCV conventions, and validate symbol exchange metadata. The current adapter assumes a normal 16:00 ET close on weekdays.
3. Add Stochastic and Ichimoku, editable indicator parameters, and indicator values in the analysis API. Compare values against reference charts. Refresh the plotted daily bar periodically while retaining the viewport.
4. Implement anchored volume profile using verified lower-timeframe data, and label insufficient coverage. Add undo and drawing styles as the drawing workflow is tested.
5. Define the Google Drive backup or sync workflow for drawings. Keep the cache local.
