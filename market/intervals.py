from datetime import datetime, timedelta

from .provider import NEW_YORK


def weekly_bars(daily):
    weeks = []
    previous = None
    for bar in daily:
        date = datetime.fromtimestamp(bar["timestamp"] / 1000, NEW_YORK).date()
        monday = date - timedelta(days=date.weekday())
        if monday != previous:
            weeks.append(dict(bar))
            previous = monday
        else:
            week = weeks[-1]
            week["high"] = max(week["high"], bar["high"])
            week["low"] = min(week["low"], bar["low"])
            week["close"] = bar["close"]
            week["volume"] += bar["volume"]
    return weeks
