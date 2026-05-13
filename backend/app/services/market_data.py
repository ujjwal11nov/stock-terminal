"""
Market Data Service — Live price ingestion with automatic provider failover.
Added Mock Data support for development without API keys.
"""

import asyncio
import json
import logging
import os
import time
import random
from enum import Enum
from typing import Callable, Coroutine

import httpx
import websockets
from websockets.exceptions import ConnectionClosedError, ConnectionClosedOK

from app.services.redis_service import redis_service
from app.services.sanitizer import sanitize_price_tick, sanitize_ohlcv_bar, sanitize_historical_stats
from app.services.websocket_manager import ws_manager

logger = logging.getLogger(__name__)

POLYGON_WS_URL = "wss://socket.polygon.io/stocks"
POLYGON_API_KEY = os.getenv("POLYGON_API_KEY", "")
FINNHUB_API_KEY = os.getenv("FINNHUB_API_KEY", "")
FINNHUB_BASE = "https://finnhub.io/api/v1"
POLYGON_BASE = "https://api.polygon.io/v2"

HEARTBEAT_TIMEOUT = 10
RECONNECT_BACKOFF_MAX = 60
FALLBACK_POLL_INTERVAL = 5

class ProviderStatus(str, Enum):
    PRIMARY = "primary"
    FALLBACK = "fallback"
    MOCK = "mock"

class MarketDataService:
    def __init__(self):
        self.status = ProviderStatus.PRIMARY
        self._subscribed_tickers: set[str] = set()
        self._last_message_at: float = time.monotonic()
        self._running = False
        self._fallback_task: asyncio.Task | None = None
        self._mock_prices: dict = {}

    async def start(self, initial_tickers: list[str] | None = None) -> None:
        self._running = True
        if initial_tickers:
            self._subscribed_tickers.update(t.upper() for t in initial_tickers)

        if not POLYGON_API_KEY:
            logger.warning("⚠️ POLYGON_API_KEY missing. Starting in MOCK mode.")
            self.status = ProviderStatus.MOCK
            # Run mock loop in background
            asyncio.create_task(self._mock_ingestion_loop())
        else:
            await asyncio.gather(
                self._polygon_ingestion_loop(),
                self._health_monitor_loop(),
            )

    async def stop(self) -> None:
        self._running = False
        if self._fallback_task:
            self._fallback_task.cancel()

    def add_ticker(self, ticker: str) -> None:
        self._subscribed_tickers.add(ticker.upper())

    def remove_ticker(self, ticker: str) -> None:
        self._subscribed_tickers.discard(ticker.upper())

    # ─── Mock Mode ─────────────────────────────────────────────────────────────

    async def _mock_ingestion_loop(self) -> None:
        """Generates random price fluctuations for testing without an API key."""
        base_prices = {
            "NVDA": 140.0, "AAPL": 230.0, "MSFT": 420.0, "TSLA": 250.0, "GOOGL": 180.0,
            "META": 500.0, "SPY": 550.0, "AMZN": 190.0
        }
        
        while self._running:
            for ticker in list(self._subscribed_tickers):
                base = base_prices.get(ticker, 100.0)
                current = self._mock_prices.get(ticker, base)
                # Small random walk
                change = current * random.uniform(-0.001, 0.001)
                new_price = current + change
                self._mock_prices[ticker] = new_price

                tick = {
                    "sym": ticker,
                    "p": new_price,
                    "pc": base,
                    "s": random.randint(100, 5000),
                    "t": int(time.time() * 1000),
                    "source": "mock_provider"
                }
                
                sanitized = sanitize_price_tick(tick)
                await redis_service.set_price(ticker, sanitized)
                await ws_manager.broadcast_price(ticker, sanitized)
            
            await asyncio.sleep(1.0)

    # ─── Primary: Polygon.io ──────────────────────────────────────────────────

    async def _polygon_ingestion_loop(self) -> None:
        backoff = 1
        while self._running:
            try:
                await self._run_polygon_session()
                backoff = 1
            except Exception as exc:
                logger.error("Polygon WS error: %s. Reconnecting in %ds…", exc, backoff)
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, RECONNECT_BACKOFF_MAX)

    async def _run_polygon_session(self) -> None:
        async with websockets.connect(POLYGON_WS_URL) as ws:
            await ws.send(json.dumps({"action": "auth", "params": POLYGON_API_KEY}))
            async for raw_msg in ws:
                self._last_message_at = time.monotonic()
                events = json.loads(raw_msg)
                for event in events:
                    if event.get("ev") == "T":
                        event["source"] = "polygon"
                        tick = sanitize_price_tick(event)
                        await redis_service.set_price(tick["ticker"], tick)
                        await ws_manager.broadcast_price(tick["ticker"], tick)

    async def _health_monitor_loop(self) -> None:
        while self._running:
            await asyncio.sleep(5)
            age = time.monotonic() - self._last_message_at
            if age > HEARTBEAT_TIMEOUT and self.status == ProviderStatus.PRIMARY:
                await self._engage_fallback()

    async def _engage_fallback(self) -> None:
        self.status = ProviderStatus.FALLBACK
        self._fallback_task = asyncio.create_task(self._finnhub_polling_loop())

    async def _finnhub_polling_loop(self) -> None:
        async with httpx.AsyncClient(timeout=8.0) as client:
            while self._running and self.status == ProviderStatus.FALLBACK:
                await asyncio.gather(
                    *[self._poll_finnhub_quote(client, t) for t in self._subscribed_tickers],
                    return_exceptions=True
                )
                await asyncio.sleep(FALLBACK_POLL_INTERVAL)

    async def _poll_finnhub_quote(self, client: httpx.AsyncClient, ticker: str) -> None:
        resp = await client.get(f"{FINNHUB_BASE}/quote", params={"symbol": ticker, "token": FINNHUB_API_KEY})
        raw = resp.json()
        normalized = {"sym": ticker, "p": raw.get("c"), "pc": raw.get("pc"), "source": "finnhub_fallback"}
        tick = sanitize_price_tick(normalized)
        await redis_service.set_price(ticker, tick)
        await ws_manager.broadcast_price(ticker, tick)

    # ─── REST: Historical OHLCV ───────────────────────────────────────────────

    async def get_ohlcv(self, ticker: str, timeframe: str = "1D", limit: int = 90) -> list[dict]:
        cached = await redis_service.get_ohlcv(ticker, timeframe)
        if cached: return cached

        if self.status == ProviderStatus.MOCK:
            bars = []
            now = int(time.time())
            price = 140.0 if ticker == "NVDA" else 100.0
            for i in range(limit):
                change = price * random.uniform(-0.02, 0.02)
                o = price
                c = price + change
                h = max(o, c) + abs(change) * 0.2
                l = min(o, c) - abs(change) * 0.2
                bars.append({
                    "t": (now - (limit - i) * 86400) * 1000,
                    "o": o, "h": h, "l": l, "c": c, "v": random.randint(1000, 10000)
                })
                price = c
            bars = [sanitize_ohlcv_bar(b) for b in bars]
            await redis_service.set_ohlcv(ticker, timeframe, bars)
            return bars

        return []

    @property
    def provider_status(self) -> dict:
        return {
            "status": self.status,
            "active_tickers": list(self._subscribed_tickers),
            "client_connections": ws_manager.connection_count,
        }

market_data_service = MarketDataService()
