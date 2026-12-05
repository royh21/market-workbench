from contextlib import closing
import hashlib
import json
import os
import random
import sqlite3
import time
from datetime import datetime, time as clock_time, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from .profile import volume_profile

NEW_YORK = ZoneInfo("America/New_York")
# The ticker previously belonged to a fund that changed its symbol to SPCK.
LISTING_STARTS = {"NASDAQ:SPCX": datetime(2026, 6, 12, tzinfo=NEW_YORK)}


def listing_floor(symbol, start):
    return max(start, LISTING_STARTS.get(symbol, start))



def demo(symbol, now):
    rng = random.Random(int.from_bytes(hashlib.sha256(symbol.encode()).digest()))
    price = 80 + rng.random() * 150
    bars = []
    day = now.astimezone(NEW_YORK).replace(hour=0, minute=0, second=0, microsecond=0)
    first = listing_floor(symbol, day - timedelta(days=779))
    for offset in reversed(range(max(0, (day - first).days + 1))):
        session = day - timedelta(days=offset)
        if session.weekday() >= 5:
            continue
        opening = price
        price = max(10, opening + rng.gauss(0.1, 1.8))
        bars.append({
            "timestamp": int(session.timestamp() * 1000),
            "open": round(opening, 2), "close": round(price, 2),
            "high": round(max(opening, price) + rng.random(), 2),
            "low": round(min(opening, price) - rng.random(), 2),
            "volume": rng.randint(100000, 5000000),
        })
    return bars


class MarketData:
    def __init__(self, cache, demo_mode=False):
        self.cache = Path(cache)
        self.demo_mode = demo_mode

    def _request(self, path, *, trading=False, **params):
        key = os.environ.get("APCA_API_KEY_ID")
        secret = os.environ.get("APCA_API_SECRET_KEY")
        if not key or not secret:
            raise RuntimeError("Set Alpaca credentials or start with --demo.")
        base = os.environ.get("APCA_TRADING_URL", "https://paper-api.alpaca.markets")
        url = f"{base}/v2/{path}" if trading else f"https://data.alpaca.markets/v2/stocks/{path}"
        request = Request(
            f"{url}?{urlencode(params)}",
            headers={"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret},
        )
        with urlopen(request, timeout=15) as response:
            return json.load(response)

    @lru_cache(maxsize=256)
    def _asset(self, ticker):
        return self._request(f"assets/{quote(ticker, safe='')}", trading=True)

    def resolve_symbol(self, ticker, fallback):
        if self.demo_mode:
            nasdaq = {"AAPL", "AMZN", "GOOG", "GOOGL", "META", "MSFT", "NVDA", "SPCX", "TSLA", "WMT"}
            nyse = {"BRK.B", "DIS", "IBM", "JPM", "KO", "XOM"}
            exchange = "NASDAQ" if ticker in nasdaq else "NYSE" if ticker in nyse else fallback
            return f"{exchange}:{ticker}"
        asset = self._asset(ticker)
        exchange = asset.get("exchange")
        if exchange not in {"NYSE", "NASDAQ"}:
            raise ValueError(f"{ticker} is outside NYSE and Nasdaq coverage.")
        return f"{exchange}:{asset['symbol']}"

    def _ticker(self, symbol):
        exchange, ticker = symbol.split(":")
        asset = self._asset(ticker)
        if asset.get("exchange") != exchange:
            raise ValueError(f"{ticker} is not listed on {exchange} in the provider's asset directory.")
        return quote(asset["symbol"], safe="")

    @lru_cache(maxsize=32)
    def _calendar(self, first, last):
        sessions = self._request("calendar", trading=True, start=first, end=last)
        return {
            session["date"]: (clock_time.fromisoformat(session["open"]),
                              clock_time.fromisoformat(session["close"]))
            for session in sessions
        }

    def _session(self, ticker, cutoff, bars):
        if not bars:
            return None
        session_day = datetime.fromtimestamp(bars[-1]["timestamp"] / 1000, NEW_YORK).date()
        date = session_day.isoformat()
        hours = self._calendar(date, date).get(date)
        if hours is None:
            return None
        close = datetime.combine(session_day, hours[1], NEW_YORK)
        end = min(cutoff, datetime.combine(session_day, clock_time(20), NEW_YORK))
        if end - close <= timedelta(microseconds=2):
            return None
        trades = self._request(
            f"{ticker}/trades", feed="sip", start=(close + timedelta(microseconds=1)).isoformat(),
            end=(end - timedelta(microseconds=1)).isoformat(), sort="desc", limit=1,
        ).get("trades") or []
        if not trades:
            return None
        return {"price": trades[0]["p"], "timestamp": trades[0]["t"]}

    def _bars(self, ticker, **params):
        while True:
            result = self._request(f"{ticker}/bars", feed="sip", limit=10000, **params)
            for bar in result.get("bars") or []:
                yield {
                    "timestamp": int(datetime.fromisoformat(bar["t"]).timestamp() * 1000),
                    "open": bar["o"], "high": bar["h"], "low": bar["l"],
                    "close": bar["c"], "volume": bar["v"],
                }
            token = result.get("next_page_token")
            if not token:
                return
            params["page_token"] = token

    def _regular_bars(self, ticker, first, cutoff, *, timeframe="30Min"):
        if first > cutoff:
            return
        local_cutoff = cutoff.astimezone(NEW_YORK)
        sessions = self._calendar(first.date().isoformat(), local_cutoff.date().isoformat())
        for bar in self._bars(
            ticker, timeframe=timeframe, adjustment="split",
            start=first.isoformat(), end=cutoff.isoformat(),
        ):
            local = datetime.fromtimestamp(bar["timestamp"] / 1000, NEW_YORK)
            hours = sessions.get(local.date().isoformat())
            if hours and hours[0] <= local.time() < hours[1]:
                yield bar

    @staticmethod
    def _daily_bars(regular):
        days = {}
        for bar in regular:
            local = datetime.fromtimestamp(bar["timestamp"] / 1000, NEW_YORK)
            midnight = int(local.replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)
            daily = days.get(midnight)
            if daily is None:
                days[midnight] = {**bar, "timestamp": midnight}
            else:
                daily["high"] = max(daily["high"], bar["high"])
                daily["low"] = min(daily["low"], bar["low"])
                daily["close"] = bar["close"]
                daily["volume"] += bar["volume"]
        return list(days.values())

    def chart(self, symbol):
        now = datetime.now(timezone.utc)
        if self.demo_mode:
            return {"bars": demo(symbol, now), "source": "Synthetic demo", "synthetic": True, "afterHours": None}

        ticker = self._ticker(symbol)
        self.cache.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.cache)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS regular_candles (symbol TEXT PRIMARY KEY, updated REAL, bars TEXT)")
            cached = db.execute("SELECT updated, bars FROM regular_candles WHERE symbol = ?", (symbol,)).fetchone()
        cutoff = now - timedelta(minutes=16)
        cutoff_day = cutoff.astimezone(NEW_YORK).replace(hour=0, minute=0, second=0, microsecond=0)
        now_seconds = time.time()
        if cached and now_seconds - cached[0] < 60:
            bars = json.loads(cached[1])
        else:
            cached_day = datetime.fromtimestamp(cached[0] - 16 * 60, NEW_YORK).date() if cached else None
            same_day = cached_day == cutoff_day.date()
            first = cutoff_day if same_day else cutoff_day - timedelta(days=1100)
            past = [] if same_day else self._daily_bars(
                self._regular_bars(ticker, listing_floor(symbol, first), cutoff_day - timedelta(microseconds=1))
            )
            current = self._daily_bars(self._regular_bars(ticker, cutoff_day, cutoff, timeframe="1Min"))
            midnight = int(cutoff_day.timestamp() * 1000)
            history = [bar for bar in json.loads(cached[1]) if bar["timestamp"] < midnight] if same_day else []
            bars = history + past + current
            with closing(sqlite3.connect(self.cache)) as db, db:
                db.execute(
                    """INSERT INTO regular_candles VALUES (?, ?, ?)
                    ON CONFLICT(symbol) DO UPDATE SET updated=excluded.updated, bars=excluded.bars
                    WHERE excluded.updated >= regular_candles.updated""",
                    (symbol, now_seconds, json.dumps(bars)),
                )
        if symbol in LISTING_STARTS:
            first_trade = int(LISTING_STARTS[symbol].timestamp() * 1000)
            bars = [bar for bar in bars if bar["timestamp"] >= first_trade]
        after_hours = None
        warning = None
        try:
            after_hours = self._session(ticker, cutoff, bars)
        except OSError:
            warning = "Extended-hours feed unavailable"
        return {"bars": bars, "source": "Alpaca SIP · delayed", "synthetic": False, "afterHours": after_hours, "warning": warning}

    def profile(self, symbol, anchor):
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=16)
        first = listing_floor(symbol, datetime.fromtimestamp(anchor / 1000, NEW_YORK))
        if cutoff - first > timedelta(days=1100):
            raise ValueError("Select an anchor within the last three years.")
        if first > cutoff:
            return {"bins": [], "notice": "The anchor is newer than the data cutoff."}
        if self.demo_mode:
            sample = []
            for daily in demo(symbol, cutoff):
                if daily["timestamp"] < anchor:
                    continue
                for step in range(4):
                    spread = (daily["high"] - daily["low"]) / 4
                    low = daily["low"] + step * spread
                    sample.append({
                        "low": low, "high": low + spread, "volume": daily["volume"] / 4,
                        "open": daily["open"], "close": daily["close"],
                    })
            return {"bins": volume_profile(sample), "notice": "Synthetic demo volume profile."}
        end = cutoff - timedelta(minutes=30)
        if first >= end:
            return {"bins": [], "notice": "No completed intraday bars after this anchor yet."}
        regular = list(self._regular_bars(self._ticker(symbol), first, end))
        return {
            "bins": volume_profile(regular),
            "firstBar": regular[0]["timestamp"] if regular else None,
            "lastBar": regular[-1]["timestamp"] if regular else None,
            "notice": "Estimated from regular-session 30-minute bars. Up and down colors follow each bar’s close versus open. Volume is spread across its price range.",
        }
