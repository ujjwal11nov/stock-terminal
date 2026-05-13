import os
import httpx
import logging
import asyncio
from fastapi import FastAPI, WebSocket, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

# Import core modules from the new app.services package
from app.services.redis_service import redis_service
from app.services.market_data import market_data_service
from app.services.sentiment_service import sentiment_service
from app.services.websocket_manager import ws_manager

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="Stock Terminal API")

# 1. CORS Configuration
# Allow all origins for development and Android WebView compatibility
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 2. Lifecycle Hooks
@app.on_event("startup")
async def startup_event():
    """Initialize services and start the background market data ingestion."""
    logger.info("Initializing Backend Services...")
    
    # Connect to Redis
    await redis_service.connect()
    
    # Start the Market Data Service ingestion loop in the background
    # Initial tickers to monitor on startup
    initial_tickers = ["NVDA", "AAPL", "MSFT", "TSLA", "GOOGL"]
    asyncio.create_task(market_data_service.start(initial_tickers))
    
    logger.info("Backend Services Initialized.")

@app.on_event("shutdown")
async def shutdown_event():
    """Gracefully shut down services."""
    await market_data_service.stop()
    await redis_service.disconnect()

# 3. API Endpoints

@app.get("/api/price/{ticker}")
async def get_price(ticker: str):
    """Fetch live price data for a ticker."""
    # Check cache first
    price_data = await redis_service.get_price(ticker)
    if not price_data:
        # If not in cache, add to market data service for future updates
        market_data_service.add_ticker(ticker)
        # We might not have data immediately, so we could try to poll or wait
        # For now, return a placeholder or check if service has it
        return {"ticker": ticker.upper(), "message": "Subscription started. Check back in a few seconds."}
    return price_data

@app.get("/api/sentiment/{ticker}")
async def get_sentiment(ticker: str):
    """Fetch sentiment analysis for a ticker."""
    try:
        result = await sentiment_service.get_sentiment(ticker)
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/news/{ticker}")
async def get_news(ticker: str):
    """Fetch latest news for a ticker."""
    try:
        return await sentiment_service.get_news(ticker)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/ohlcv/{ticker}")
async def get_ohlcv(ticker: str, timeframe: str = "1D"):
    """Fetch historical OHLCV bars for the chart component."""
    try:
        bars = await market_data_service.get_ohlcv(ticker, timeframe)
        return {"ticker": ticker.upper(), "timeframe": timeframe, "bars": bars}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/chat")
async def chat_proxy(request: Request):
    """Proxy AI chat requests to Anthropic to avoid CORS issues and protect API keys."""
    body = await request.json()
    api_key = os.getenv("ANTHROPIC_API_KEY")
    
    # Check if we should use mock responses (for demo/development)
    if not api_key:
        return {
            "content": [{"type": "text", "text": "ARIA (Mock Mode): My API key is not configured, but I can still assist with terminal navigation. Your backend is currently in MOCK provider mode."}],
            "stop_reason": "end_turn"
        }

    async with httpx.AsyncClient(timeout=30.0) as client:
        try:
            resp = await client.post(
                "https://api.anthropic.com/v1/messages",
                headers={
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                    "Content-Type": "application/json"
                },
                json=body
            )
            resp.raise_for_status()
            return resp.json()
        except Exception as e:
            logger.error(f"AI Proxy Error: {e}")
            raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/health")
async def health_check():
    """Returns provider status and connection health."""
    return market_data_service.provider_status

# 4. WebSocket Endpoint
@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    """
    Handle real-time WebSocket connections.
    Broadcasting is handled by the ws_manager.
    """
    await ws_manager.connect(websocket)
    try:
        # Keep the connection open and handle incoming control messages (e.g., subscribe)
        await ws_manager.handle_client_messages(websocket)
    except Exception as e:
        logger.error(f"WebSocket Error: {e}")
    finally:
        await ws_manager.disconnect(websocket)

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
