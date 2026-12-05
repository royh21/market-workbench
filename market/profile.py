from math import floor

ROW_COUNT = 24


def volume_profile(bars):
    if not bars:
        return []
    bottom = min(bar["low"] for bar in bars)
    top = max(bar["high"] for bar in bars)
    width = max((top - bottom) / ROW_COUNT, 0.0001)
    bins = [
        {"low": bottom + index * width, "high": bottom + (index + 1) * width,
         "volume": 0.0, "up": 0.0, "down": 0.0, "neutral": 0.0}
        for index in range(ROW_COUNT)
    ]
    for bar in bars:
        low, high = bar["low"], bar["high"]
        first = min(ROW_COUNT - 1, floor((low - bottom) / width))
        last = min(ROW_COUNT - 1, floor((high - bottom) / width))
        opening, close = bar.get("open"), bar.get("close")
        direction = "neutral"
        if opening is not None and close is not None and opening != close:
            direction = "up" if close > opening else "down"
        for index in range(first, last + 1):
            row = bins[index]
            if high == low:
                volume = bar["volume"]
            else:
                overlap = max(0, min(high, row["high"]) - max(low, row["low"]))
                volume = bar["volume"] * overlap / (high - low)
            row["volume"] += volume
            row[direction] += volume
    return bins
