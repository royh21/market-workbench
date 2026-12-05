import argparse
import json
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from .fundamentals import company_stats
from .indicators import calculate, settings, technical_summary
from .provider import MarketData
from .storage import DrawingStore

ROOT = Path(__file__).resolve().parents[1]
ROUTE = re.compile(r"/api/(chart|drawings|profile|fundamentals|quote)/((?:NYSE|NASDAQ):[A-Z][A-Z0-9.-]{0,9})(?:/([a-f0-9-]{36}))?")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "static"), **kwargs)

    def respond(self, status, payload):
        content = json.dumps(payload, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self):
        if self.path.startswith("/api/"):
            self.api()
        else:
            super().do_GET()

    def do_POST(self):
        self.api()

    do_PUT = do_POST
    do_DELETE = do_POST

    def chart_data(self, symbol, query):
        params = settings(query)
        years = int(query.get("years", ["3"])[-1])
        if years not in {1, 2, 3}:
            raise ValueError("History must be 1, 2, or 3 years.")
        data = self.server.provider.chart(symbol, years, query.get("quote", ["1"])[-1] != "0")
        data.update(symbol=symbol, indicators=calculate(data["bars"], params),
                    technical=technical_summary(data["bars"]))
        return data

    def api(self):
        if self.headers.get("Host") not in {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}:
            self.respond(403, {"error": "Use the loopback address."})
            return
        origin = self.headers.get("Origin")
        if origin and origin != f"http://{self.headers['Host']}":
            self.respond(403, {"error": "Cross-origin requests are disabled."})
            return
        url = urlsplit(self.path)
        unqualified = re.fullmatch(r"/api/chart/([A-Z][A-Z0-9.-]{0,9})", url.path)
        if unqualified and self.command == "GET":
            try:
                query = parse_qs(url.query)
                fallback = query.get("exchange", ["NASDAQ"])[-1]
                if fallback not in {"NYSE", "NASDAQ"}:
                    raise ValueError("Unknown exchange.")
                symbol = self.server.provider.resolve_symbol(unqualified[1], fallback)
                self.respond(200, self.chart_data(symbol, query))
            except HTTPError as error:
                self.respond(404 if error.code == 404 else 503, {"error": f"Could not load {unqualified[1]}."})
            except (ValueError, OverflowError) as error:
                self.respond(400, {"error": str(error)})
            except (RuntimeError, OSError) as error:
                self.respond(503, {"error": str(error)})
            return
        lookup = re.fullmatch(r"/api/symbol/([A-Z][A-Z0-9.-]{0,9})", url.path)
        match = ROUTE.fullmatch(url.path)
        if lookup and self.command == "GET":
            fallback = parse_qs(url.query).get("exchange", ["NASDAQ"])[-1]
            if fallback not in {"NASDAQ", "NYSE"}:
                self.respond(400, {"error": "Unknown exchange."})
                return
            try:
                symbol = self.server.provider.resolve_symbol(lookup[1], fallback)
                self.respond(200, {"symbol": symbol})
            except ValueError as error:
                self.respond(400, {"error": str(error)})
            except HTTPError as error:
                if error.code == 404:
                    self.respond(404, {"error": f"Ticker {lookup[1]} was not found."})
                else:
                    self.respond(503, {"error": "Ticker lookup unavailable."})
            except (OSError, RuntimeError) as error:
                self.respond(503, {"error": str(error)})
            return
        if not match:
            self.respond(404, {"error": "Unknown endpoint."})
            return
        resource, symbol, drawing_id = match.groups()
        store = self.server.store
        try:
            if self.command == "GET" and not drawing_id:
                query = parse_qs(url.query)
                if resource == "chart":
                    data = self.chart_data(symbol, query)
                elif resource == "fundamentals":
                    data = company_stats(symbol, demo=self.server.provider.demo_mode)
                elif resource == "quote":
                    data = self.server.provider.quote(symbol)
                elif resource == "profile":
                    anchor = int(query.get("anchor", ["0"])[-1])
                    if not 0 < anchor < 4102444800000:
                        raise ValueError("A valid anchor timestamp in milliseconds is required.")
                    data = self.server.provider.profile(symbol, anchor)
                else:
                    data = store.list(symbol)
                self.respond(200, data)
            elif resource == "drawings" and self.command in {"POST", "PUT"}:
                if (self.command == "PUT") != bool(drawing_id):
                    raise ValueError("Use POST for creation and PUT with an ID for updates.")
                if self.headers.get_content_type() != "application/json":
                    raise ValueError("Expected application/json.")
                size = int(self.headers.get("Content-Length", 0))
                if not 1 <= size <= 2_000_000:
                    raise ValueError("Invalid request size.")
                drawing = json.loads(self.rfile.read(size))
                if not isinstance(drawing, dict):
                    raise ValueError("Expected a drawing object.")
                self.respond(201 if not drawing_id else 200, store.save(symbol, drawing, drawing_id))
            elif resource == "drawings" and self.command == "DELETE" and drawing_id:
                store.delete(symbol, drawing_id)
                self.respond(200, {"deleted": drawing_id})
            else:
                self.respond(405, {"error": "Method unsupported for this endpoint."})
        except FileExistsError as error:
            self.respond(409, {"error": str(error)})
        except KeyError:
            self.respond(404, {"error": "Drawing or required data not found."})
        except (ValueError, OverflowError) as error:
            self.respond(400, {"error": str(error)})
        except (RuntimeError, OSError) as error:
            self.respond(503, {"error": str(error)})


def load_local_credentials(path):
    if not path.is_file():
        return
    keys = {"APCA_API_KEY_ID", "APCA_API_SECRET_KEY", "FINNHUB_API_KEY"}
    for line in path.read_text(encoding="utf-8").splitlines():
        name, separator, value = line.partition("=")
        if separator and name.strip() in keys and value.strip():
            os.environ.setdefault(name.strip(), value.strip())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--demo", action="store_true")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    if not args.demo:
        load_local_credentials(ROOT / ".env")
    data = Path(os.environ.get("MARKET_WORKBENCH_DATA", ROOT / "data")).expanduser()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        drawings = data / "demo-drawings.json" if args.demo else Path(
            os.environ.get("MARKET_WORKBENCH_DRAWINGS", data / "drawings.json")
        ).expanduser()
        server.store = DrawingStore(drawings)
        server.provider = MarketData(data / "candles.sqlite", demo_mode=args.demo)
        mode = "synthetic demo data" if args.demo else "Alpaca SIP market data"
        print(f"http://127.0.0.1:{server.server_port} ({mode})", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
