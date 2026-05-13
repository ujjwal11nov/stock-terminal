"""
Redis Service — Cache layer for live price data and session management.
Now with In-Memory fallback for systems without Redis installed.
"""

import json
import logging
import asyncio
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, Optional

import redis.asyncio as aioredis
from redis.asyncio import Redis

logger = logging.getLogger(__name__)

# TTL constants (seconds)
TTL_LIVE_PRICE = 2
TTL_OHLCV = 60
TTL_SENTIMENT = 300
TTL_CHAT_SESSION = 3_600

PRICE_CHANNEL = "price_updates"

class InMemoryRedis:
    """Mock Redis client for local development without Redis server."""
    def __init__(self):
        self._data: Dict[str, str] = {}
        self._expiry: Dict[str, datetime] = {}
        self._lists: Dict[str, list] = {}

    async def ping(self):
        return True

    async def setex(self, key: str, ttl: int, value: str):
        self._data[key] = value
        self._expiry[key] = datetime.now(timezone.utc) + timedelta(seconds=ttl)

    async def get(self, key: str) -> Optional[str]:
        if key in self._expiry and datetime.now(timezone.utc) > self._expiry[key]:
            self._data.pop(key, None)
            self._expiry.pop(key, None)
            return None
        return self._data.get(key)

    async def publish(self, channel: str, message: str):
        # In-memory pub/sub is simplified for this mock
        pass

    async def rpush(self, key: str, value: str):
        if key not in self._lists:
            self._lists[key] = []
        self._lists[key].append(value)

    async def lrange(self, key: str, start: int, end: int):
        lst = self._lists.get(key, [])
        if end == -1:
            return lst[start:]
        return lst[start:end+1]

    async def ltrim(self, key: str, start: int, end: int):
        if key in self._lists:
            lst = self._lists[key]
            # Convert negative indices
            s = start if start >= 0 else len(lst) + start
            e = end if end >= 0 else len(lst) + end
            self._lists[key] = lst[s:e+1]

    async def expire(self, key: str, ttl: int):
        pass

    async def pipeline(self):
        return self

    async def execute(self):
        pass

    async def aclose(self):
        pass

class RedisService:
    def __init__(self, redis_url: str = "redis://localhost:6379"):
        self._url = redis_url
        self.client: Any = None
        self._is_mock = False

    async def connect(self) -> None:
        try:
            self.client = await aioredis.from_url(
                self._url,
                decode_responses=True,
                socket_timeout=1.0,
                socket_connect_timeout=1.0,
            )
            await self.client.ping()
            logger.info("✅ Redis connected at %s", self._url)
        except Exception:
            logger.warning("⚠️ Redis connection failed. Falling back to In-Memory store.")
            self.client = InMemoryRedis()
            self._is_mock = True

    async def disconnect(self) -> None:
        if self.client:
            await self.client.aclose()

    # ------------------------------------------------------------------ #
    #  Methods                                                           #
    # ------------------------------------------------------------------ #

    async def set_price(self, ticker: str, data: dict) -> None:
        data["cached_at"] = _utc_now()
        await self.client.setex(f"price:{ticker.upper()}", TTL_LIVE_PRICE, json.dumps(data))

    async def get_price(self, ticker: str) -> Optional[dict]:
        raw = await self.client.get(f"price:{ticker.upper()}")
        return json.loads(raw) if raw else None

    async def set_ohlcv(self, ticker: str, timeframe: str, bars: list[dict]) -> None:
        key = f"ohlcv:{ticker.upper()}:{timeframe}"
        await self.client.setex(key, TTL_OHLCV, json.dumps(bars))

    async def get_ohlcv(self, ticker: str, timeframe: str) -> Optional[list]:
        raw = await self.client.get(f"ohlcv:{ticker.upper()}:{timeframe}")
        return json.loads(raw) if raw else None

    async def set_sentiment(self, ticker: str, data: dict) -> None:
        data["cached_at"] = _utc_now()
        await self.client.setex(f"sentiment:{ticker.upper()}", TTL_SENTIMENT, json.dumps(data))

    async def get_sentiment(self, ticker: str) -> Optional[dict]:
        raw = await self.client.get(f"sentiment:{ticker.upper()}")
        return json.loads(raw) if raw else None

    async def publish_price(self, ticker: str, data: dict) -> None:
        message = json.dumps({"ticker": ticker.upper(), **data})
        await self.client.publish(PRICE_CHANNEL, message)

    async def append_chat_turn(self, session_id: str, role: str, content: str) -> None:
        key = f"chat:{session_id}"
        turn = json.dumps({"role": role, "content": content})
        if self._is_mock:
            await self.client.rpush(key, turn)
            await self.client.ltrim(key, -20, -1)
        else:
            pipe = self.client.pipeline()
            pipe.rpush(key, turn)
            pipe.ltrim(key, -20, -1)
            pipe.expire(key, TTL_CHAT_SESSION)
            await pipe.execute()

    async def get_chat_history(self, session_id: str) -> list:
        key = f"chat:{session_id}"
        raw_turns = await self.client.lrange(key, 0, -1)
        return [json.loads(t) for t in raw_turns]

def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()

# Singleton
redis_service = RedisService()
