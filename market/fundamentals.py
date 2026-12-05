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
