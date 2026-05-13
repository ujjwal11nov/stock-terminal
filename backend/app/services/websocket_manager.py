"""
WebSocket Manager — Manages client connections and price broadcast fanout.
One upstream market data feed → N connected browser clients.
"""

import asyncio
import json
import logging
from collections import defaultdict
from typing import DefaultDict

from fastapi import WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)


class WebSocketManager:
    """
    Maintains a registry of active WebSocket connections, keyed by
    the tickers they have subscribed to.

    Architecture:
        - Each client sends a SUBSCRIBE message: {"action": "subscribe", "tickers": ["NVDA","AAPL"]}
        - The manager tracks {ticker → set of WebSocket connections}
        - When a price update arrives, only clients subscribed to that ticker receive it
    """

    def __init__(self):
        # ticker → set of websockets
        self._subscriptions: DefaultDict[str, set[WebSocket]] = defaultdict(set)
        # websocket → set of tickers (reverse index for cleanup)
        self._client_tickers: DefaultDict[WebSocket, set[str]] = defaultdict(set)
        self._lock = asyncio.Lock()

    # ------------------------------------------------------------------ #
    #  Lifecycle                                                           #
    # ------------------------------------------------------------------ #

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        logger.info("Client connected: %s", websocket.client)

    async def disconnect(self, websocket: WebSocket) -> None:
        async with self._lock:
            for ticker in list(self._client_tickers.get(websocket, [])):
                self._subscriptions[ticker].discard(websocket)
                if not self._subscriptions[ticker]:
                    del self._subscriptions[ticker]
            self._client_tickers.pop(websocket, None)
        logger.info("Client disconnected: %s", websocket.client)

    # ------------------------------------------------------------------ #
    #  Subscription management                                            #
    # ------------------------------------------------------------------ #

    async def subscribe(self, websocket: WebSocket, tickers: list[str]) -> None:
        tickers = [t.upper() for t in tickers]
        async with self._lock:
            for ticker in tickers:
                self._subscriptions[ticker].add(websocket)
                self._client_tickers[websocket].add(ticker)
        logger.debug("Client subscribed to %s", tickers)

    async def unsubscribe(self, websocket: WebSocket, tickers: list[str]) -> None:
        tickers = [t.upper() for t in tickers]
        async with self._lock:
            for ticker in tickers:
                self._subscriptions[ticker].discard(websocket)
                self._client_tickers[websocket].discard(ticker)

    # ------------------------------------------------------------------ #
    #  Broadcasting                                                        #
    # ------------------------------------------------------------------ #

    async def broadcast_price(self, ticker: str, data: dict) -> None:
        """Send a price update to all clients subscribed to this ticker."""
        ticker = ticker.upper()
        subscribers = list(self._subscriptions.get(ticker, []))
        if not subscribers:
            return

        message = json.dumps({"type": "ticker_update", "data": {"ticker": ticker, **data}})
        dead: list[WebSocket] = []

        results = await asyncio.gather(
            *[_safe_send(ws, message) for ws in subscribers],
            return_exceptions=True,
        )

        for ws, result in zip(subscribers, results):
            if isinstance(result, Exception):
                dead.append(ws)

        if dead:
            for ws in dead:
                await self.disconnect(ws)

    async def broadcast_system(self, message: dict) -> None:
        """Send a system-level message to all clients."""
        all_clients = set(self._client_tickers.keys())
        payload = json.dumps({
            "type": "system_notice",
            "severity": message.get("severity", "info"),
            "content": message.get("message", "")
        })
        await asyncio.gather(
            *[_safe_send(ws, payload) for ws in all_clients],
            return_exceptions=True,
        )

    # ------------------------------------------------------------------ #
    #  Client message handler                                             #
    # ------------------------------------------------------------------ #

    async def handle_client_messages(self, websocket: WebSocket) -> None:
        """
        Long-lived loop that processes control messages from a connected client.
        Called from the route handler's try block.
        """
        try:
            while True:
                raw = await websocket.receive_text()
                msg = json.loads(raw)
                action = msg.get("action", "")

                if action == "subscribe":
                    await self.subscribe(websocket, msg.get("tickers", []))
                    await websocket.send_text(
                        json.dumps({"event": "subscribed", "tickers": msg.get("tickers", [])})
                    )
                elif action == "unsubscribe":
                    await self.unsubscribe(websocket, msg.get("tickers", []))
                elif action == "ping":
                    await websocket.send_text(json.dumps({"event": "pong"}))
                else:
                    logger.warning("Unknown WS action: %s", action)

        except WebSocketDisconnect:
            await self.disconnect(websocket)
        except Exception as exc:
            logger.error("WS client error: %s", exc)
            await self.disconnect(websocket)

    @property
    def connection_count(self) -> int:
        return len(self._client_tickers)

    @property
    def active_tickers(self) -> list[str]:
        return list(self._subscriptions.keys())


async def _safe_send(ws: WebSocket, message: str) -> None:
    await ws.send_text(message)


# Singleton
ws_manager = WebSocketManager()
