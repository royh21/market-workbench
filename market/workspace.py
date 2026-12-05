import json
import math
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from uuid import uuid4


def now():
    return datetime.now(timezone.utc).isoformat()


def number(value, minimum=0):
    if type(value) not in (int, float) or not minimum <= value <= 1e12 or not math.isfinite(value):
        raise ValueError("Enter a valid number.")
    return value


class Workspace:
    def __init__(self, path):
        self.path = path
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS workspaces (
                account INTEGER PRIMARY KEY, data TEXT NOT NULL
            )""")

    def read(self, db, account):
        row = db.execute("SELECT data FROM workspaces WHERE account=?", (account,)).fetchone()
        return json.loads(row[0]) if row else {"stocks": {}, "watchlists": []}

    def write(self, db, account, state):
        db.execute("REPLACE INTO workspaces VALUES (?, ?)", (account, json.dumps(state, allow_nan=False)))

    def stock(self, account, symbol, price=None):
        with closing(sqlite3.connect(self.path)) as db, db:
            if price is not None:
                db.execute("BEGIN IMMEDIATE")
            state = self.read(db, account)
            stock = state["stocks"].get(symbol, {})
            alert = stock.get("alert")
            if alert and not alert.get("triggeredAt") and price is not None:
                hit = price >= alert["target"] if alert["direction"] == "above" else price <= alert["target"]
                if hit:
                    alert.update(triggeredAt=now(), triggeredPrice=price)
                    self.write(db, account, state)
            return stock

    def lists(self, account):
        with closing(sqlite3.connect(self.path)) as db:
            return self.read(db, account)["watchlists"]

    def change_stock(self, account, symbol, data):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            state = self.read(db, account)
            stock = state["stocks"].setdefault(symbol, {})
            action = data.get("action")
            if action == "units":
                stock["units"] = number(data.get("units"))
            elif action == "note":
                note = data.get("text")
                mode = data.get("mode")
                if not isinstance(note, str) or not 1 <= len(note.strip()) <= 8000:
                    raise ValueError("Enter a note of 1 to 8,000 characters.")
                if mode not in ("append", "replace"):
                    raise ValueError("Choose whether to keep previous notes.")
                notes = stock.setdefault("notes", [])
                if mode == "replace" and notes:
                    notes.pop()
                notes.append({"text": note.strip(), "writtenAt": now()})
            elif action == "alert":
                direction = data.get("direction")
                if direction not in ("above", "below"):
                    raise ValueError("Choose above or below.")
                stock["alert"] = {"direction": direction, "target": number(data.get("target"), .000001)}
            elif action == "clear-alert":
                stock.pop("alert", None)
            else:
                raise ValueError("Unknown stock action.")
            self.write(db, account, state)
            return stock

    def change_lists(self, account, data):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            state = self.read(db, account)
            lists = state["watchlists"]
            action = data.get("action")
            if action == "create":
                name = data.get("name")
                if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
                    raise ValueError("Enter a watchlist name of 1 to 60 characters.")
                if any(item["name"].casefold() == name.strip().casefold() for item in lists):
                    raise ValueError("A watchlist with that name exists.")
                lists.append({"id": str(uuid4()), "name": name.strip(), "symbols": []})
            else:
                item = next((item for item in lists if item["id"] == data.get("id")), None)
                if item is None:
                    raise ValueError("Choose a watchlist.")
                symbol = data.get("symbol")
                if action == "delete":
                    lists.remove(item)
                elif action == "add":
                    if symbol not in item["symbols"]:
                        item["symbols"].append(symbol)
                elif action == "remove":
                    if symbol in item["symbols"]:
                        item["symbols"].remove(symbol)
                else:
                    raise ValueError("Unknown watchlist action.")
            self.write(db, account, state)
            return lists
