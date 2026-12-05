import hashlib
import json
import os
import random
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

NEW_YORK = ZoneInfo("America/New_York")


def demo(symbol, now):
    rng = random.Random(int.from_bytes(hashlib.sha256(symbol.encode()).digest()))
    price = 80 + rng.random() * 150
    bars = []
    day = now.astimezone(NEW_YORK).replace(hour=0, minute=0, second=0, microsecond=0)
    for offset in reversed(range(780)):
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

    def _request(self, path, **params):
        key = os.environ.get("APCA_API_KEY_ID")
        secret = os.environ.get("APCA_API_SECRET_KEY")
        if not key or not secret:
            raise RuntimeError("Set Alpaca credentials or start with --demo.")
        request = Request(
            f"https://data.alpaca.markets/v2/stocks/{path}?{urlencode(params)}",
            headers={"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret},
        )
        with urlopen(request, timeout=15) as response:
            return json.load(response)

    def _session(self, ticker, now):
        # Use historical SIP trades so the cutoff is explicit.
        day = now.astimezone(NEW_YORK)
        close = day.replace(hour=16, minute=0, second=0, microsecond=0)
        if day.weekday() >= 5 or day < close:
            return None
        end = min(day, close + timedelta(hours=4))
        trades = self._request(
            f"{ticker}/trades", feed="sip", start=close.isoformat(),
            end=end.isoformat(), sort="desc", limit=1,
        ).get("trades") or []
        if not trades:
            return None
        return {"price": trades[0]["p"], "timestamp": trades[0]["t"]}

    def chart(self, symbol):
        now = datetime.now(timezone.utc)
        if self.demo_mode:
            return {"bars": demo(symbol, now), "source": "Synthetic demo", "afterHours": None}

        ticker = symbol.split(":")[1].replace(".", "-")
        self.cache.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(self.cache) as db:
            db.execute("CREATE TABLE IF NOT EXISTS candles (symbol TEXT PRIMARY KEY, updated REAL, bars TEXT)")
            cached = db.execute("SELECT updated, bars FROM candles WHERE symbol = ?", (symbol,)).fetchone()
            db.commit()
        cutoff = now - timedelta(minutes=16)
        if cached and time.time() - cached[0] < 60:
            bars = json.loads(cached[1])
        else:
            result = self._request(
                f"{ticker}/bars", timeframe="1Day", feed="sip", adjustment="split",
                start=(cutoff - timedelta(days=1100)).isoformat(), end=cutoff.isoformat(),
                limit=1000,
            )
            bars = [{
                "timestamp": int(datetime.fromisoformat(bar["t"]).timestamp() * 1000),
                "open": bar["o"], "high": bar["h"], "low": bar["l"],
                "close": bar["c"], "volume": bar["v"],
            } for bar in result.get("bars") or []]
            with sqlite3.connect(self.cache) as db:
                db.execute("REPLACE INTO candles VALUES (?, ?, ?)", (symbol, time.time(), json.dumps(bars)))
        try:
            after_hours = self._session(ticker, cutoff)
            warning = None
        except OSError:
            after_hours = None
            warning = "Extended-hours feed unavailable"
        return {"bars": bars, "source": "Alpaca SIP · delayed", "afterHours": after_hours, "warning": warning}
