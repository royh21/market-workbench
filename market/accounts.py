import hashlib
import hmac
import re
import secrets
import sqlite3
from contextlib import closing
from http.cookies import CookieError, SimpleCookie
from time import time

COOKIE = "market_session"
SESSION_SECONDS = 7 * 86400


def session_token(header):
    try:
        cookie = SimpleCookie(header).get(COOKIE)
        return cookie.value if cookie else ""
    except CookieError:
        return ""


def password_hash(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600_000)


def token_hash(token):
    return hashlib.sha256(token.encode()).digest()


class Accounts:
    def __init__(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL,
                    salt BLOB NOT NULL, password_hash BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash BLOB PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
                    expires REAL NOT NULL
                );
            """)

    def authenticate(self, email, password, register=False):
        if not isinstance(email, str) or not isinstance(password, str):
            raise ValueError("Enter an email and password.")
        email = email.strip().lower()
        if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
            raise ValueError("Enter a valid email address.")
        if not 1 <= len(password) <= 256 or (register and len(password) < 8):
            raise ValueError("Use a password with 8 to 256 characters.")
        with closing(sqlite3.connect(self.path)) as db, db:
            if register:
                salt = secrets.token_bytes(16)
                try:
                    account_id = db.execute(
                        "INSERT INTO users (email, salt, password_hash) VALUES (?, ?, ?)",
                        (email, salt, password_hash(password, salt)),
                    ).lastrowid
                except sqlite3.IntegrityError as error:
                    raise FileExistsError("This email already has an account.") from error
            else:
                row = db.execute(
                    "SELECT id, salt, password_hash FROM users WHERE email = ?", (email,),
                ).fetchone()
                digest = password_hash(password, row[1] if row else bytes(16))
                if not row or not hmac.compare_digest(digest, row[2]):
                    raise PermissionError("Email or password is incorrect.")
                account_id = row[0]
            token = secrets.token_urlsafe(32)
            now = time()
            db.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
            db.execute("INSERT INTO sessions VALUES (?, ?, ?)",
                       (token_hash(token), account_id, now + SESSION_SECONDS))
        return token, email

    def user(self, token):
        if not token or len(token) > 100:
            return None
        with closing(sqlite3.connect(self.path)) as db:
            return db.execute(
                """SELECT users.id, users.email FROM sessions JOIN users ON users.id=sessions.user_id
                   WHERE sessions.token_hash=? AND sessions.expires>?""",
                (token_hash(token), time()),
            ).fetchone()

    def logout(self, token):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash(token),))
