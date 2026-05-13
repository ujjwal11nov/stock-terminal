"""
Sentiment Service — Fetches and caches news/social sentiment via Finnhub.
"""

import logging
import os

import httpx

from app.services.redis_service import redis_service
from app.services.sanitizer import sanitize_sentiment

logger = logging.getLogger(__name__)

FINNHUB_API_KEY = os.getenv("FINNHUB_API_KEY", "")
FINNHUB_BASE = "https://finnhub.io/api/v1"


class SentimentService:
    async def get_sentiment(self, ticker: str) -> dict:
        ticker = ticker.upper()

        cached = await redis_service.get_sentiment(ticker)
        if cached:
            return cached

        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{FINNHUB_BASE}/news-sentiment",
                params={"symbol": ticker, "token": FINNHUB_API_KEY},
            )
            resp.raise_for_status()
            raw = resp.json()

        sanitized = sanitize_sentiment(raw, ticker)
        await redis_service.set_sentiment(ticker, sanitized)
        return sanitized

    async def get_news(self, ticker: str, limit: int = 10) -> list[dict]:
        """Fetch latest news headlines for a ticker."""
        from datetime import datetime, timedelta
        today = datetime.utcnow().strftime("%Y-%m-%d")
        week_ago = (datetime.utcnow() - timedelta(days=7)).strftime("%Y-%m-%d")

        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"{FINNHUB_BASE}/company-news",
                params={
                    "symbol": ticker.upper(),
                    "from": week_ago,
                    "to": today,
                    "token": FINNHUB_API_KEY,
                },
            )
            resp.raise_for_status()
            articles = resp.json()

        return [
            {
                "headline": a.get("headline"),
                "source": a.get("source"),
                "url": a.get("url"),
                "datetime": a.get("datetime"),
                "summary": a.get("summary", "")[:300],   # truncate for context window
            }
            for a in articles[:limit]
        ]


sentiment_service = SentimentService()
