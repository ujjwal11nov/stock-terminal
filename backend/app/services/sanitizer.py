"""
Data Sanitization — Financial precision formatting and freshness validation.
All numerical data leaving the backend passes through this module.
"""

from datetime import datetime, timezone, timedelta
from decimal import Decimal, ROUND_HALF_UP, InvalidOperation
from typing import Any


# ------------------------------------------------------------------ #
#  Price / Numeric Formatting                                         #
# ------------------------------------------------------------------ #

def to_financial(value: Any, decimals: int = 2) -> float | None:
    """
    Convert any numeric-ish value to a float rounded to `decimals` places.
    Returns None on unparseable input (never raises in a data pipeline).
    """
    if value is None:
        return None
    try:
        quantizer = Decimal(10) ** -decimals
        return float(Decimal(str(value)).quantize(quantizer, rounding=ROUND_HALF_UP))
    except (InvalidOperation, TypeError, ValueError):
        return None


def to_volume(value: Any) -> int | None:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def to_percent(value: Any, decimals: int = 2) -> float | None:
    """Expect raw ratio (0.023) → returns 2.30."""
    result = to_financial(value, decimals + 2)
    if result is None:
        return None
    return to_financial(result * 100, decimals)


# ------------------------------------------------------------------ #
#  Freshness                                                          #
# ------------------------------------------------------------------ #

MAX_PRICE_AGE_SECONDS = 5
MAX_SENTIMENT_AGE_SECONDS = 300


def freshness_badge(cached_at_iso: str | None) -> dict:
    """
    Returns a UI-ready freshness dict the frontend can display.
    {
        "status": "live" | "stale" | "unknown",
        "age_seconds": 1,
        "label": "Live · 09:32:01 UTC"
    }
    """
    if not cached_at_iso:
        return {"status": "unknown", "age_seconds": None, "label": "No timestamp"}

    try:
        cached_at = datetime.fromisoformat(cached_at_iso)
        if cached_at.tzinfo is None:
            cached_at = cached_at.replace(tzinfo=timezone.utc)
        age = (datetime.now(timezone.utc) - cached_at).total_seconds()
    except ValueError:
        return {"status": "unknown", "age_seconds": None, "label": "Invalid timestamp"}

    status = "live" if age <= MAX_PRICE_AGE_SECONDS else "stale"
    label = f"{'Live' if status == 'live' else 'Delayed'} · {cached_at.strftime('%H:%M:%S')} UTC"
    return {
        "status": status,
        "age_seconds": round(age, 1),
        "label": label,
    }


# ------------------------------------------------------------------ #
#  Canonical Price Payload                                            #
# ------------------------------------------------------------------ #

def sanitize_price_tick(raw: dict) -> dict:
    """
    Normalize a raw price tick from any provider into a canonical schema.

    Input (Polygon.io WebSocket example):
        {"ev":"T","sym":"NVDA","p":138.423,"s":150,"t":1714393200123}

    Output:
        {
            "ticker": "NVDA",
            "price": 138.42,
            "change": 2.31,
            "change_pct": 1.70,
            "volume": 150,
            "timestamp_ms": 1714393200123,
            "retrieved_at": "2026-04-29T09:32:00Z",
            "source": "polygon"
        }
    """
    ticker = str(raw.get("sym") or raw.get("ticker") or "").upper()
    price = to_financial(raw.get("p") or raw.get("price"))
    prev_close = to_financial(raw.get("pc") or raw.get("prev_close"))

    change = None
    change_pct = None
    if price is not None and prev_close not in (None, 0):
        change = to_financial(price - prev_close)
        change_pct = to_financial((price - prev_close) / prev_close * 100)

    return {
        "ticker": ticker,
        "price": price,
        "change": change,
        "change_pct": change_pct,
        "volume": to_volume(raw.get("s") or raw.get("volume")),
        "timestamp_ms": raw.get("t") or raw.get("timestamp_ms"),
        "retrieved_at": _utc_now(),
        "source": raw.get("source", "polygon"),
    }


def sanitize_ohlcv_bar(raw: dict) -> dict:
    return {
        "timestamp": raw.get("t") or raw.get("timestamp"),
        "open": to_financial(raw.get("o") or raw.get("open")),
        "high": to_financial(raw.get("h") or raw.get("high")),
        "low": to_financial(raw.get("l") or raw.get("low")),
        "close": to_financial(raw.get("c") or raw.get("close")),
        "volume": to_volume(raw.get("v") or raw.get("volume")),
        "vwap": to_financial(raw.get("vw") or raw.get("vwap")),
    }


def sanitize_historical_stats(ticker: str, bars: list[dict]) -> dict:
    """Derive Hi/Lo/Avg stats from a list of sanitized OHLCV bars."""
    if not bars:
        return {"ticker": ticker, "error": "No data available"}

    highs = [b["high"] for b in bars if b.get("high") is not None]
    lows = [b["low"] for b in bars if b.get("low") is not None]
    closes = [b["close"] for b in bars if b.get("close") is not None]
    volumes = [b["volume"] for b in bars if b.get("volume") is not None]

    return {
        "ticker": ticker.upper(),
        "period_high": to_financial(max(highs)) if highs else None,
        "period_low": to_financial(min(lows)) if lows else None,
        "avg_close": to_financial(sum(closes) / len(closes)) if closes else None,
        "avg_volume": to_volume(sum(volumes) / len(volumes)) if volumes else None,
        "bar_count": len(bars),
        "retrieved_at": _utc_now(),
    }


def sanitize_sentiment(raw: dict, ticker: str) -> dict:
    """Normalize a Finnhub sentiment response."""
    buzz = raw.get("buzz", {})
    sentiment = raw.get("sentiment", {})

    return {
        "ticker": ticker.upper(),
        "score": to_financial(sentiment.get("bullishPercent"), 4),
        "bearish_pct": to_financial(sentiment.get("bearishPercent"), 4),
        "article_count": to_volume(buzz.get("articlesInLastWeek")),
        "weekly_average": to_volume(buzz.get("weeklyAverage")),
        "buzz_score": to_financial(buzz.get("buzz"), 4),
        "retrieved_at": _utc_now(),
        "source": "finnhub",
    }


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
