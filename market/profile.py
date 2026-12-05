from math import floor

ROW_COUNT = 24


def volume_profile(bars):
    if not bars:
        return []
    bottom = min(bar["low"] for bar in bars)
    top = max(bar["high"] for bar in bars)
    width = max((top - bottom) / ROW_COUNT, 0.0001)
    volumes = [0.0] * ROW_COUNT

    for bar in bars:
        low, high = bar["low"], bar["high"]
        first = min(ROW_COUNT - 1, floor((low - bottom) / width))
        last = min(ROW_COUNT - 1, floor((high - bottom) / width))
        if low == high:
            volumes[first] += bar["volume"]
            continue
        for index in range(first, last + 1):
            lower = bottom + index * width
            overlap = max(0, min(high, lower + width) - max(low, lower))
            volumes[index] += bar["volume"] * overlap / (high - low)
    return [
        {"low": bottom + index * width, "high": bottom + (index + 1) * width, "volume": volume}
        for index, volume in enumerate(volumes)
    ]
