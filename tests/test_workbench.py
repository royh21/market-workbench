import io
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from threading import Lock
from types import SimpleNamespace

from market.accounts import Accounts, COOKIE
from market.indicators import DEFAULTS, calculate, settings
from market.profile import volume_profile
from market.provider import MarketData, NEW_YORK, demo, listing_floor
from market.server import Handler
from market.storage import DrawingStore
from market.workspace import Workspace


class InMemoryConnection:
    def __init__(self, data):
        self.inbound = io.BytesIO(data)
        self.outbound = bytearray()

    def makefile(self, mode, _):
        if mode != "rb":
            raise ValueError(mode)
        return self.inbound

    def sendall(self, data):
        self.outbound.extend(data)


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.server = SimpleNamespace(
            server_port=8765,
            accounts=Accounts(self.root / "accounts.sqlite"),
            workspace=Workspace(self.root / "workspace.sqlite"),
            stores={1: DrawingStore(self.root / "drawings.json")},
            store_lock=Lock(),
            account_drawings=self.root / "drawings",
            provider=MarketData(self.root / "cache.sqlite", demo_mode=True),
        )

        self.token = self.server.accounts.authenticate("one@example.com", "password one", register=True)[0]

    def request(self, path, method="GET", payload=None, host="localhost:8765", cookie=None, origin=None):
        if cookie is None:
            cookie = self.token
        body = json.dumps(payload).encode() if payload is not None else b""
        headers = [
            f"{method} {path} HTTP/1.0",
            f"Host: {host}",
            "Content-Type: application/json",
            f"Cookie: {COOKIE}={cookie}",
            f"Content-Length: {len(body)}",
        ]
        if origin is not None:
            headers.append(f"Origin: {origin}")
        connection = InMemoryConnection(("\r\n".join(headers) + "\r\n\r\n").encode() + body)
        Handler(connection, ("127.0.0.1", 0), self.server)
        head, _, data = connection.outbound.partition(b"\r\n\r\n")
        self.response_headers = head.decode()
        return int(head.split()[1]), json.loads(data)

    def test_weekly_chart_and_visit_alert(self):
        chart_path = "/api/chart/NASDAQ:AAPL?quote=0"
        stock_path = "/api/stock/NASDAQ:AAPL"
        _, daily = self.request(chart_path)
        self.assertEqual(daily["companyName"], "Apple Inc.")
        target = daily["bars"][-1]["close"]
        self.assertEqual(self.request(stock_path, "POST", {
            "action": "alert", "direction": "above", "target": target,
        })[0], 200)
        _, week = self.request(chart_path + "&interval=week")
        self.assertGreater(len(daily["bars"]) / len(week["bars"]), 4)
        self.assertEqual(daily["priceBars"], week["priceBars"])
        self.assertEqual(week["bars"][-1]["close"], target)
        self.assertEqual(sum(x["volume"] for x in daily["bars"]), sum(x["volume"] for x in week["bars"]))
        self.assertNotIn("triggeredAt", self.request(stock_path)[1]["alert"])
        _, visit = self.request(chart_path + "&interval=week&visit=1")
        self.assertEqual(visit["stock"]["alert"]["triggeredPrice"], target)
        self.assertEqual(visit["stock"]["alert"], self.request(stock_path)[1]["alert"])

    def test_account_watchlists_holdings_and_note_modes(self):
        path = "/api/stock/NASDAQ:AAPL"
        self.assertEqual(self.request(path, "POST", {"action": "units", "units": 2.5})[1]["units"], 2.5)
        for text, mode in [("first", "append"), ("second", "append"), ("replacement", "replace")]:
            code, stock = self.request(path, "POST", {"action": "note", "text": text, "mode": mode})
            self.assertEqual(code, 200)
        self.assertEqual([note["text"] for note in stock["notes"]], ["first", "replacement"])
        self.assertTrue(all(note["writtenAt"] for note in stock["notes"]))
        code, lists = self.request("/api/watchlists", "POST", {"action": "create", "name": "Research"})
        self.assertEqual(code, 200)
        item_id = lists[0]["id"]
        self.assertEqual(self.request("/api/watchlists", "POST", {
            "action": "add", "id": item_id, "symbol": "NASDAQ:AAPL",
        })[1][0]["symbols"], ["NASDAQ:AAPL"])
        guest, _ = self.server.accounts.authenticate("guest@example.com", "password guest", register=True)
        self.assertEqual(self.request(path, cookie=guest)[1], {})
        self.assertEqual(self.request("/api/watchlists", cookie=guest)[1], [])
        self.assertEqual(self.request("/api/watchlists", "POST", {
            "action": "remove", "id": item_id, "symbol": "NASDAQ:AAPL",
        })[1][0]["symbols"], [])

    def test_shared_instance_requires_invitation(self):
        self.server.signup_code = "private-code"
        path = "/api/account/register"
        credentials = {"email": "guest@example.com", "password": "guest password"}
        self.assertTrue(self.request("/api/account/session", cookie="")[1]["inviteRequired"])
        self.assertEqual(self.request(path, "POST", credentials, cookie="")[0], 403)
        credentials["invite"] = "private-code"
        self.assertEqual(self.request(path, "POST", credentials, cookie="")[0], 200)

    def test_tunnel_host_origin_and_session_cookie(self):
        path = "/api/account/login"
        credentials = {"email": "one@example.com", "password": "password one"}
        host = "markets.example.com"
        origin = f"https://{host}"
        self.assertEqual(self.request(path, "POST", credentials, host=host, origin=origin)[0], 403)
        self.server.tunnel_host = host
        for bad_origin in ("https://other.example.com", f"http://{host}"):
            self.assertEqual(self.request(path, "POST", credentials, host=host, origin=bad_origin)[0], 403)
        self.assertEqual(self.request(path, "POST", credentials, host=host, origin=origin)[0], 200)
        self.assertIn("; Secure", self.response_headers)
        self.assertEqual(self.request(path, "POST", credentials, origin="http://localhost:8765")[0], 200)
        self.assertNotIn("; Secure", self.response_headers)

    def test_account_sessions_and_drawing_isolation(self):
        path = "/api/drawings/NASDAQ:AAPL"
        email = "two@example.com"
        password = "password two"
        self.assertEqual(self.request(path, cookie="")[0], 401)
        status, _ = self.request("/api/account/register", "POST", {"email": email, "password": password}, cookie="")
        self.assertEqual(status, 200)
        header = next(line for line in self.response_headers.splitlines() if line.startswith("Set-Cookie:"))
        self.assertIn("HttpOnly", header)
        second = header.split("=", 1)[1].split(";", 1)[0]
        self.assertEqual(self.request("/api/account/session", cookie=second)[1]["email"], email)
        drawing = {"name": "horizontalStraightLine", "points": [{"timestamp": 1700000000000, "value": 25}]}
        self.assertEqual(self.request(path, "POST", drawing, cookie=second)[0], 201)
        self.assertEqual(self.request(path)[1], [])
        self.assertEqual(len(self.request(path, cookie=second)[1]), 1)
        self.assertEqual(self.request("/api/account/logout", "POST", cookie=second)[0], 200)
        self.assertEqual(self.request(path, cookie=second)[0], 401)
        self.assertEqual(self.request("/api/account/login", "POST", {"email": email, "password": "incorrect"})[0], 401)
        self.assertEqual(self.request("/api/account/login", "POST", {"email": email, "password": password})[0], 200)

    def test_chart_indicators_and_profile(self):
        status, chart = self.request("/api/chart/NASDAQ:AAPL?sma=3,10,20,50")
        self.assertEqual(status, 200)
        bars = chart["bars"]
        self.assertGreater(len(bars), 200)
        expected = sum(bar["close"] for bar in bars[-3:]) / 3
        self.assertAlmostEqual(chart["indicators"]["rows"][-1]["sma1"], expected)
        self.assertEqual(len(chart["indicators"]["ichimokuProjection"]), 25)
        self.assertEqual(self.request("/api/chart/NASDAQ:AAPL?rsi=0")[0], 400)
        self.assertEqual(self.request("/api/chart/NASDAQ:AAPL", host="example.com")[0], 403)
        status, data = self.request(f"/api/profile/NASDAQ:AAPL?anchor={bars[-15]['timestamp']}")
        self.assertEqual(status, 200)
        self.assertEqual(len(data["bins"]), 24)

    def test_unqualified_chart_resolves_across_exchanges(self):
        for ticker, hint, expected in [("IBM", "NASDAQ", "NYSE:IBM"), ("NVDA", "NYSE", "NASDAQ:NVDA")]:
            status, data = self.request(f"/api/chart/{ticker}?exchange={hint}")
            self.assertEqual(status, 200)
            self.assertEqual(data["symbol"], expected)
            self.assertGreater(len(data["bars"]), 200)

    def test_history_depth_and_technical_snapshot(self):
        status, chart = self.request("/api/chart/NASDAQ:AAPL?quote=0")
        self.assertEqual(status, 200)
        self.assertGreater(len(chart["bars"]), 1000)
        status, older = self.request("/api/chart/NASDAQ:AAPL?years=6&quote=0")
        self.assertEqual(status, 200)
        self.assertLess(older["bars"][0]["timestamp"], chart["bars"][0]["timestamp"])
        self.assertIsNotNone(chart["indicators"]["rows"][199]["sma4"])
        status, shorter = self.request("/api/chart/NASDAQ:AAPL?years=1&quote=0")
        self.assertEqual(status, 200)
        self.assertLessEqual(len(shorter["bars"]), 261)
        self.assertEqual(chart["technical"], shorter["technical"])
        self.assertEqual(self.request("/api/chart/NASDAQ:AAPL?years=13")[0], 400)
        self.assertEqual(self.request("/api/quote/NASDAQ:AAPL"), (200, {"afterHours": None}))

    def test_demo_ticker_lookup_and_market_cap(self):
        self.assertEqual(self.request("/api/symbol/IBM?exchange=NASDAQ"), (200, {"symbol": "NYSE:IBM"}))
        self.assertEqual(self.request("/api/symbol/AAPL?exchange=NYSE"), (200, {"symbol": "NASDAQ:AAPL"}))
        status, data = self.request("/api/fundamentals/NYSE:IBM")
        self.assertEqual(status, 200)
        self.assertTrue(data["synthetic"])
        self.assertEqual(data["currency"], "USD")
        self.assertGreater(data["marketCap"], 0)

    def test_drawing_style_and_id_survive_restore(self):
        path = "/api/drawings/NASDAQ:AAPL"
        original = {
            "name": "fibonacciLine",
            "points": [{"timestamp": 1700000000000, "value": 125},
                       {"timestamp": 1700100000000, "value": 140}],
            "style": {"color": "#abcdef", "size": 3},
            "label": "Swing retracement",
        }
        status, drawing = self.request(path, "POST", original)
        self.assertEqual(status, 201)
        self.assertEqual(drawing["style"], original["style"])
        self.assertEqual(drawing["label"], original["label"])
        self.assertEqual(self.request(path, "POST", drawing)[0], 409)
        target = f"{path}/{drawing['id']}"
        self.assertEqual(self.request(target, "DELETE")[0], 200)
        self.assertEqual(self.request(path, "POST", drawing), (201, drawing))
        drawing["style"]["size"] = 9
        self.assertEqual(self.request(target, "PUT", drawing)[0], 400)

    def test_drawing_crud_and_persistence(self):
        path = "/api/drawings/NASDAQ:AAPL"
        payload = {"name": "horizontalStraightLine", "points": [{"timestamp": 1700000000000, "value": 125}]}
        for _ in range(31):
            status, drawing = self.request(path, "POST", payload)
            self.assertEqual(status, 201)
        self.server.stores[1] = DrawingStore(self.root / "drawings.json")
        self.assertEqual(len(self.request(path)[1]), 31)
        self.assertEqual(self.request("/api/drawings/NYSE:IBM")[1], [])
        item = f"{path}/{drawing['id']}"
        payload["points"][0]["value"] = 150
        self.assertEqual(self.request(item, "PUT", payload)[1]["points"][0]["value"], 150)
        self.assertEqual(self.request(item, "DELETE")[0], 200)
        self.assertEqual(len(self.request(path)[1]), 30)


class AnalysisTests(unittest.TestCase):
    def test_reused_ticker_starts_at_current_listing(self):
        now = datetime(2026, 6, 15, tzinfo=NEW_YORK)
        ipo = datetime(2026, 6, 12, tzinfo=NEW_YORK)
        first = int(ipo.timestamp() * 1000)
        self.assertEqual(demo("NASDAQ:SPCX", now)[0]["timestamp"], first)
        self.assertLess(demo("NASDAQ:NVDA", now)[0]["timestamp"], first)
        self.assertEqual(listing_floor("NASDAQ:SPCX", datetime(2025, 1, 1, tzinfo=NEW_YORK)), ipo)
        self.assertEqual(demo("NASDAQ:SPCX", datetime(2026, 6, 11, tzinfo=NEW_YORK)), [])

    def test_flat_market(self):
        bars = [
            {"timestamp": index, "low": 10, "high": 10, "close": 10, "volume": 2}
            for index in range(250)
        ]
        row = calculate(bars, DEFAULTS)["rows"][-1]
        self.assertEqual(row["rsi"], 50)
        self.assertEqual(row["cci"], 0)
        self.assertEqual(row["stochasticD"], 0)
        self.assertEqual(row["spanA"], 10)
        self.assertEqual(row["bandUpper"], 10)
        self.assertRaises(ValueError, settings, {"rsi": ["-1"]})

    def test_profile_conserves_volume(self):
        bins = volume_profile([
            {"low": 5, "high": 45, "volume": 1000, "open": 5, "close": 45},
            {"low": 9, "high": 13, "volume": 200, "open": 13, "close": 9},
            {"low": 10, "high": 10, "volume": 25},
        ])
        self.assertAlmostEqual(sum(bin["volume"] for bin in bins), 1225)
        for key, expected in [("up", 1000), ("down", 200), ("neutral", 25)]:
            self.assertAlmostEqual(sum(bin[key] for bin in bins), expected)

    def test_completed_history_reuses_matching_overlap_and_reloads_on_adjustment(self):
        start = datetime(2026, 6, 10, tzinfo=NEW_YORK)
        anchor = datetime(2026, 6, 11, tzinfo=NEW_YORK)
        cached_day = datetime(2026, 6, 12, tzinfo=NEW_YORK)
        cutoff_day = datetime(2026, 6, 15, tzinfo=NEW_YORK)

        def bar(day, price):
            return {"timestamp": int(day.timestamp() * 1000), "open": price, "high": price,
                    "low": price, "close": price, "volume": 100}

        class FixtureMarket(MarketData):
            requests = []
            adjusted = False

            def _regular_bars(self, ticker, first, cutoff, **kwargs):
                self.requests.append(first)
                rows = [bar(start, 50), bar(anchor, 55), bar(cached_day, 60)]
                if self.adjusted:
                    rows = [bar(start, 25), bar(anchor, 27.5), bar(cached_day, 30)]
                return [row for row in rows if row["timestamp"] >= first.timestamp() * 1000]

        provider = FixtureMarket(Path("unused"))
        cached = [bar(start, 50), bar(anchor, 55), bar(cached_day, 56)]
        result = provider._refresh_completed_history("AAPL", start, cutoff_day, cached, cached_day)
        self.assertEqual(provider.requests, [anchor])
        self.assertEqual([row["close"] for row in result], [50, 55, 60])
        provider.requests.clear()
        provider.adjusted = True
        result = provider._refresh_completed_history("AAPL", start, cutoff_day, cached, cached_day)
        self.assertEqual(provider.requests, [anchor, start])
        self.assertEqual([row["close"] for row in result], [25, 27.5, 30])

    def test_extended_quote_uses_session_calendar_and_last_bar_date(self):
        class FixtureMarket(MarketData):
            def _request(self, path, **params):
                if path == "calendar":
                    return [{"date": "2025-11-28", "open": "09:30", "close": "13:00"}]
                self.assert_trade_request = params
                return {"trades": [{"p": 210, "t": "2025-11-28T19:42:00Z"}]}

        provider = FixtureMarket(Path("unused"))
        last_bar = datetime(2025, 11, 28, tzinfo=NEW_YORK)
        bars = [{"timestamp": int(last_bar.timestamp() * 1000)}]
        saturday = datetime(2025, 11, 29, 12, tzinfo=NEW_YORK)
        self.assertEqual(provider._session("AAPL", saturday, bars)["price"], 210)
        self.assertIn("T13:00", provider.assert_trade_request["start"])
        self.assertIn("T19:59", provider.assert_trade_request["end"])
