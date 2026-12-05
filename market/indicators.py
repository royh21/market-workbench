from statistics import fmean, pstdev

DEFAULTS = {
    "sma": [20, 50, 150, 200],
    "volume": [],
    "stochastic": [14, 3, 3],
    "rsi": [14],
    "cci": [20],
    "bollinger": [20, 2],
    "ichimoku": [9, 26, 52, 26],
}


def settings(query):
    result = {}
    for name, defaults in DEFAULTS.items():
        raw = query.get(name)
        values = [float(value) for value in raw[-1].split(",")] if raw else defaults
        if len(values) != len(defaults):
            raise ValueError(f"{name} requires {len(defaults)} parameters.")
        for index, value in enumerate(values):
            if name == "bollinger" and index == 1:
                if not 0 < value <= 10:
                    raise ValueError("Bollinger deviation multiplier must be between 0 and 10.")
            elif value != int(value) or not 1 <= value <= 500:
                raise ValueError("Indicator periods must be integers from 1 to 500.")
        result[name] = [
            value if name == "bollinger" and index == 1 else int(value)
            for index, value in enumerate(values)
        ]
    return result


def rolling_average(values, period):
    averages = [None] * len(values)
    for index in range(period - 1, len(values)):
        window = values[index - period + 1:index + 1]
        if None not in window:
            averages[index] = fmean(window)
    return averages


def price_bounds(bars, index, period):
    window = bars[index - period + 1:index + 1]
    return min(bar["low"] for bar in window), max(bar["high"] for bar in window)


def midpoint(bars, index, period):
    if index < period - 1:
        return None
    low, high = price_bounds(bars, index, period)
    return (low + high) / 2


def rsi_series(closes, period):
    result = [None] * len(closes)
    if len(closes) <= period:
        return result
    moves = [close - previous for previous, close in zip(closes, closes[1:])]
    gain = fmean(max(move, 0) for move in moves[:period])
    loss = fmean(max(-move, 0) for move in moves[:period])
    for index in range(period, len(closes)):
        if index > period:
            move = moves[index - 1]
            gain = (gain * (period - 1) + max(move, 0)) / period
            loss = (loss * (period - 1) + max(-move, 0)) / period
        if gain + loss:
            result[index] = 100 * gain / (gain + loss)
        else:
            result[index] = 50
    return result


def calculate(bars, params):
    closes = [bar["close"] for bar in bars]
    typical = [(bar["high"] + bar["low"] + bar["close"]) / 3 for bar in bars]
    rows = [{"timestamp": bar["timestamp"], "volume": bar["volume"]} for bar in bars]
    for line, period in enumerate(params["sma"], 1):
        for row, value in zip(rows, rolling_average(closes, period)):
            row[f"sma{line}"] = value

    stochastic_period, smooth, signal = params["stochastic"]
    band_period, deviations = params["bollinger"]
    cci_period, = params["cci"]
    conversion, base, span, offset = params["ichimoku"]
    raw = [None] * len(bars)
    ahead = [{} for _ in range(offset - 1)] if bars else []
    rsi = rsi_series(closes, params["rsi"][0])

    for index, row in enumerate(rows):
        row["rsi"] = rsi[index]
        if index >= stochastic_period - 1:
            low, high = price_bounds(bars, index, stochastic_period)
            raw[index] = 100 * (closes[index] - low) / (high - low) if high > low else 0
        if index >= band_period - 1:
            window = closes[index - band_period + 1:index + 1]
            middle, width = fmean(window), deviations * pstdev(window)
            row.update(bandMiddle=middle, bandUpper=middle + width, bandLower=middle - width)
        if index >= cci_period - 1:
            window = typical[index - cci_period + 1:index + 1]
            middle = fmean(window)
            deviation = fmean(abs(value - middle) for value in window)
            row["cci"] = (typical[index] - middle) / (0.015 * deviation) if deviation else 0
        fast = midpoint(bars, index, conversion)
        slow = midpoint(bars, index, base)
        row.update(conversion=fast, base=slow)
        target = index + offset - 1
        destination = rows[target] if target < len(rows) else ahead[target - len(rows)]
        if fast is not None and slow is not None:
            destination["spanA"] = (fast + slow) / 2
        destination["spanB"] = midpoint(bars, index, span)
        if index >= offset - 1:
            rows[index - offset + 1]["lagging"] = closes[index]

    k = rolling_average(raw, smooth)
    d = rolling_average(k, signal)
    for row, fast, slow in zip(rows, k, d):
        row.update(stochasticK=fast, stochasticD=slow)
    return {"parameters": params, "rows": rows, "ichimokuProjection": ahead}


def technical_summary(bars):
    if not bars:
        return {}
    end = bars[-1]["timestamp"]
    recent = [bar for bar in bars if bar["timestamp"] >= end - 52 * 7 * 86400000]
    closes = [bar["close"] for bar in recent]
    price = closes[-1]
    averages = rolling_average(closes, 150)
    sma = averages[-1]
    distance = (price / sma - 1) * 100 if sma else None
    trailing = averages[-20:]
    increasing = len(trailing) == 20 and None not in trailing and all(
        left < right for left, right in zip(trailing, trailing[1:])
    )
    typical = [(bar["high"] + bar["low"] + bar["close"]) / 3 for bar in recent[-20:]]
    cci = None
    if len(typical) == 20:
        middle = fmean(typical)
        deviation = fmean(abs(value - middle) for value in typical)
        cci = (typical[-1] - middle) / (.015 * deviation) if deviation else 0
    return {
        "price": price, "sma150": sma, "high52Week": max(bar["high"] for bar in recent),
        "distanceSma150": distance, "cci20": cci, "rsi14": rsi_series(closes[-126:], 14)[-1],
        "screenerMatch": increasing and abs(distance) <= 6 if distance is not None else None,
    }
