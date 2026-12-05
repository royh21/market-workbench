import hashlib
import json
import math
import os
from functools import lru_cache
from time import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


@lru_cache(maxsize=512)
def _profile(ticker, _hour):
    query = urlencode({"symbol": ticker})
    request = Request(
        f"https://finnhub.io/api/v1/stock/profile2?{query}",
        headers={"X-Finnhub-Token": os.environ["FINNHUB_API_KEY"]},
    )
    with urlopen(request, timeout=5) as response:
        return json.load(response)


def market_cap(symbol, demo=False):
    if demo:
        digest = hashlib.sha256(symbol.encode()).digest()
        return {"marketCap": (100 + int.from_bytes(digest[:2])) * 100_000_000,
                "currency": "USD", "synthetic": True}
    if not os.environ.get("FINNHUB_API_KEY"):
        return {"marketCap": None, "note": "Set FINNHUB_API_KEY to enable market cap."}
    try:
        profile = _profile(symbol.split(":")[1], int(time() // 3600))
        millions = profile.get("marketCapitalization")
        currency = profile.get("currency") or "USD"
        if isinstance(millions, (int, float)) and 0 < millions and math.isfinite(millions):
            return {"marketCap": millions * 1_000_000, "currency": currency, "note": "Source: Finnhub"}
    except HTTPError as error:
        if error.code in {401, 403}:
            return {"marketCap": None, "note": "Finnhub rejected the API key or access to company profiles."}
        if error.code == 429:
            return {"marketCap": None, "note": "Finnhub rate limit reached."}
        return {"marketCap": None, "note": "Market cap provider unavailable."}
    except (OSError, ValueError):
        return {"marketCap": None, "note": "Market cap provider unavailable."}
    return {"marketCap": None, "note": "No market cap available for this ticker."}


FIELDS = {
    "marketCap": "marketCap", "enterpriseValue": "enterpriseValue",
    "trailingPE": "trailingPE", "forwardPE": "forwardPE", "priceToBook": "priceToBook",
    "revenue": "totalRevenue", "netIncome": "netIncomeToCommon", "cash": "totalCash",
    "debt": "totalDebt", "currentRatio": "currentRatio",
}


def numeric(value):
    try:
        number = float(value)
    except (ValueError, TypeError):
        return None
    return number if math.isfinite(number) else None


@lru_cache(maxsize=512)
def yahoo_stats(ticker, _hour):
    import yfinance as yf

    stock = yf.Ticker(ticker.replace(".", "-"))
    info = stock.info
    result = {key: numeric(info.get(field)) for key, field in FIELDS.items()}
    result["currency"] = info.get("financialCurrency") or info.get("currency") or "USD"
    result["marketCapCurrency"] = info.get("currency") or "USD"
    result["note"] = "Source: Yahoo Finance"
    try:
        annual = stock.balance_sheet
        if not annual.empty:
            latest = annual.sort_index(axis=1, ascending=False).iloc[:, 0]
            liabilities = numeric(latest.get("Total Liabilities Net Minority Interest"))
            equity = numeric(latest.get("Stockholders Equity"))
            result.update(liabilities=liabilities, equity=equity)
            if liabilities is not None and equity:
                result["liabilitiesToEquity"] = 100 * liabilities / equity
    except Exception:
        result["note"] += " · Annual balance sheet unavailable"
    return result


def company_stats(symbol, demo=False):
    if demo:
        return market_cap(symbol, demo=True)
    try:
        result = dict(yahoo_stats(symbol.split(":")[1], int(time() // 3600)))
    except ImportError:
        result = {"note": "Install the fundamentals dependencies from requirements.txt."}
    except Exception:
        result = {"note": "Yahoo Finance fundamentals unavailable."}
    if result.get("marketCap") is None and os.environ.get("FINNHUB_API_KEY"):
        fallback = market_cap(symbol)
        if fallback.get("marketCap") is not None:
            result.update(marketCap=fallback["marketCap"], marketCapCurrency=fallback["currency"])
            result["note"] += " · Market cap from Finnhub"
    return result
