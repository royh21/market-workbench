import argparse
import hmac
import json
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from .accounts import Accounts, COOKIE, SESSION_SECONDS, session_token
from .fundamentals import company_stats
from .indicators import calculate, settings, technical_summary
from .intervals import weekly_bars
from .workspace import Workspace
from .provider import MarketData
from .storage import DrawingStore

ROOT = Path(__file__).resolve().parents[1]
TUNNEL_HOST = re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?")
ROUTE = re.compile(r"/api/(chart|drawings|profile|fundamentals|quote)/((?:NYSE|NASDAQ):[A-Z][A-Z0-9.-]{0,9})(?:/([a-f0-9-]{36}))?")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "static"), **kwargs)

    def respond(self, status, payload, cookie=None):
        content = json.dumps(payload, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(content)))
        if cookie is not None:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(content)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def request_origin(self):
        hosts = self.headers.get_all("Host", [])
        if len(hosts) != 1:
            return None
        host = hosts[0].lower()
        port = self.server.server_port
        if host in {f"127.0.0.1:{port}", f"localhost:{port}"}:
            return f"http://{host}"
        tunnel_host = getattr(self.server, "tunnel_host", None)
        if tunnel_host and host == tunnel_host:
            return f"https://{tunnel_host}"
        return None

    def send_head(self):
        if self.request_origin() is None:
            self.respond(403, {"error": "Unknown application host."})
            return None
        return super().send_head()

    def do_GET(self):
        if self.path.startswith("/api/"):
            self.api()
        else:
            super().do_GET()

    def do_POST(self):
        self.api()

    do_PUT = do_POST
    do_DELETE = do_POST

    def chart_data(self, symbol, query, account):
        params = settings(query)
        years = int(query.get("years", ["4"])[-1])
        if not 1 <= years <= 12:
            raise ValueError("History must be between 1 and 12 years.")
        data = self.server.provider.chart(symbol, years, query.get("quote", ["1"])[-1] != "0")
        interval = query.get("interval", ["day"])[-1]
        if interval not in {"week", "day"}:
            raise ValueError("Interval must be day or week.")
        daily = data["bars"]
        price_bars = daily[-2:]
        if interval == "week":
            data["bars"] = weekly_bars(daily)
        data.update(symbol=symbol, interval=interval, priceBars=price_bars,
                    indicators=calculate(data["bars"], params), technical=technical_summary(daily))
        if query.get("visit", ["0"])[-1] == "1":
            data["stock"] = self.server.workspace.stock(
                account, symbol, price_bars[-1]["close"] if price_bars else None,
            )
        data["companyName"] = self.server.provider.company_name(symbol)
        return data

    def account_api(self, path, token, secure=False):
        accounts = self.server.accounts
        if path == "/api/account/session" and self.command == "GET":
            user = accounts.user(token)
            self.respond(200, {"email": user[1] if user else None, "inviteRequired": bool(getattr(self.server, "signup_code", None))})
            return
        if self.command != "POST" or path not in {
            "/api/account/login", "/api/account/register", "/api/account/logout",
        }:
            self.respond(405, {"error": "Unsupported account request."})
            return
        cookie_options = "Path=/; HttpOnly; SameSite=Strict"
        if secure:
            cookie_options += "; Secure"
        if path.endswith("/logout"):
            accounts.logout(token)
            self.respond(200, {"email": None}, f"{COOKIE}=; Max-Age=0; {cookie_options}")
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            if self.headers.get_content_type() != "application/json" or not 0 < length <= 4096:
                raise ValueError("Expected a JSON email and password.")
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("Expected a JSON email and password.")
            register = path.endswith("/register")
            signup_code = getattr(self.server, "signup_code", None)
            if register and signup_code:
                invite = data.get("invite")
                if not isinstance(invite, str) or not hmac.compare_digest(invite.encode(), signup_code.encode()):
                    self.respond(403, {"error": "Enter the invitation code to create an account."})
                    return
            token, email = accounts.authenticate(data.get("email"), data.get("password"), register)
            self.respond(200, {"email": email}, f"{COOKIE}={token}; Max-Age={SESSION_SECONDS}; {cookie_options}")
        except FileExistsError as error:
            self.respond(409, {"error": str(error)})
        except PermissionError as error:
            self.respond(401, {"error": str(error)})
        except ValueError as error:
            self.respond(400, {"error": str(error)})

    def workspace_api(self, path, account):
        stock = re.fullmatch(r"/api/stock/((?:NYSE|NASDAQ):[A-Z][A-Z0-9.-]{0,9})", path)
        if not stock and path != "/api/watchlists":
            return False
        workspace = self.server.workspace
        try:
            if self.command == "GET":
                data = workspace.stock(account, stock[1]) if stock else workspace.lists(account)
            elif self.command == "POST":
                size = int(self.headers.get("Content-Length", 0))
                if self.headers.get_content_type() != "application/json" or not 0 < size <= 40000:
                    raise ValueError("Expected a JSON workspace update.")
                payload = json.loads(self.rfile.read(size))
                if not isinstance(payload, dict):
                    raise ValueError("Expected an object.")
                if stock:
                    data = workspace.change_stock(account, stock[1], payload)
                else:
                    if payload.get("action") in ("add", "remove"):
                        symbol = payload.get("symbol")
                        if not isinstance(symbol, str) or not re.fullmatch(
                            r"(?:NYSE|NASDAQ):[A-Z][A-Z0-9.-]{0,9}", symbol,
                        ):
                            raise ValueError("Invalid watchlist symbol.")
                    data = workspace.change_lists(account, payload)
            else:
                self.respond(405, {"error": "Unsupported workspace request."})
                return True
            self.respond(200, data)
        except (ValueError, OverflowError) as error:
            self.respond(400, {"error": str(error)})
        return True

    def api(self):
        expected_origin = self.request_origin()
        if expected_origin is None:
            self.respond(403, {"error": "Unknown application host."})
            return
        origins = self.headers.get_all("Origin", [])
        if origins and origins != [expected_origin]:
            self.respond(403, {"error": "Cross-origin requests are disabled."})
            return
        url = urlsplit(self.path)
        token = session_token(self.headers.get("Cookie", ""))
        if url.path.startswith("/api/account/"):
            self.account_api(url.path, token, secure=expected_origin.startswith("https://"))
            return
        user = self.server.accounts.user(token)
        if not user:
            self.respond(401, {"error": "Sign in to continue."})
            return
        if self.workspace_api(url.path, user[0]):
            return
        unqualified = re.fullmatch(r"/api/chart/([A-Z][A-Z0-9.-]{0,9})", url.path)
        if unqualified and self.command == "GET":
            try:
                query = parse_qs(url.query)
                fallback = query.get("exchange", ["NASDAQ"])[-1]
                if fallback not in {"NYSE", "NASDAQ"}:
                    raise ValueError("Unknown exchange.")
                symbol = self.server.provider.resolve_symbol(unqualified[1], fallback)
                self.respond(200, self.chart_data(symbol, query, user[0]))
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
        store = None
        if resource == "drawings":
            with self.server.store_lock:
                account_id = user[0]
                if account_id not in self.server.stores:
                    self.server.stores[account_id] = DrawingStore(
                        self.server.account_drawings / f"{account_id}.json"
                    )
                store = self.server.stores[account_id]
        try:
            if self.command == "GET" and not drawing_id:
                query = parse_qs(url.query)
                if resource == "chart":
                    data = self.chart_data(symbol, query, user[0])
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
    parser.add_argument("--tunnel-host", default=os.environ.get("MARKET_WORKBENCH_TUNNEL_HOST"),
                        help="HTTPS hostname published through an Access-protected Cloudflare Tunnel")
    args = parser.parse_args()
    tunnel_host = args.tunnel_host.lower() if args.tunnel_host else None
    if tunnel_host and not TUNNEL_HOST.fullmatch(tunnel_host):
        parser.error("--tunnel-host needs a DNS hostname without a scheme, path, or port")
    if not args.demo:
        load_local_credentials(ROOT / ".env")
    data = Path(os.environ.get("MARKET_WORKBENCH_DATA", ROOT / "data")).expanduser()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.tunnel_host = tunnel_host
        server.signup_code = os.environ.get("MARKET_WORKBENCH_SIGNUP_CODE")
        drawings = data / "demo-drawings.json" if args.demo else Path(
            os.environ.get("MARKET_WORKBENCH_DRAWINGS", data / "drawings.json")
        ).expanduser()
        account_mode = "demo" if args.demo else "market"
        server.accounts = Accounts(data / f"{account_mode}-accounts.sqlite")
        server.workspace = Workspace(data / f"{account_mode}-workspace.sqlite")
        server.account_drawings = data / account_mode / "drawings"
        server.stores = {1: DrawingStore(drawings)}
        server.store_lock = Lock()
        server.provider = MarketData(data / "candles.sqlite", demo_mode=args.demo)
        mode = "synthetic demo data" if args.demo else "Alpaca SIP market data"
        print(f"http://127.0.0.1:{server.server_port} ({mode})", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
