/**
 * useStockStream — WebSocket hook with built-in mock data fallback.
 * If the backend WebSocket is unreachable, the app auto-switches to
 * realistic simulated price feeds so the UI is never blank.
 */

import { useState, useEffect, useCallback, useRef } from 'react';

// Realistic base prices for demo mode
const MOCK_BASE = {
  NVDA: 140.50, AAPL: 228.75, MSFT: 418.30, TSLA: 252.80,
  GOOGL: 178.20, META: 505.60, SPY: 548.90, AMZN: 192.40,
};

function generateMockTick(ticker, prev) {
  const base = MOCK_BASE[ticker] || 100;
  const current = prev || base;
  const delta = current * (Math.random() * 0.004 - 0.002); // ±0.2%
  const price = +(current + delta).toFixed(2);
  const change = +(price - base).toFixed(2);
  const change_pct = +((change / base) * 100).toFixed(2);
  return {
    price,
    change,
    change_pct,
    volume: Math.floor(Math.random() * 5_000_000) + 100_000,
    source: 'demo',
  };
}

export function useStockStream({ tickers = [] } = {}) {
  const [prices, setPrices] = useState({});
  const [flash, setFlash] = useState({});
  const [status, setStatus] = useState('connecting');
  const [systemNotice, setSystemNotice] = useState(null);
  const ws = useRef(null);
  const reconnectTimeout = useRef(null);
  const mockInterval = useRef(null);
  const failCount = useRef(0);

  // ── Mock data generator ──────────────────────────────────────────────
  const startMockMode = useCallback(() => {
    if (mockInterval.current) return; // already running

    setStatus('demo');
    setSystemNotice({
      severity: 'info',
      message: 'Running in DEMO mode — showing simulated prices.',
    });

    // Seed initial prices immediately
    setPrices((prev) => {
      const seeded = { ...prev };
      for (const t of tickers) {
        if (!seeded[t]) seeded[t] = generateMockTick(t, null);
      }
      return seeded;
    });

    mockInterval.current = setInterval(() => {
      setPrices((prev) => {
        const next = { ...prev };
        for (const t of tickers) {
          const old = next[t];
          const tick = generateMockTick(t, old?.price);
          const dir = old ? (tick.price > old.price ? 'up' : tick.price < old.price ? 'down' : null) : null;
          if (dir) {
            setFlash((f) => ({ ...f, [t]: dir }));
            setTimeout(() => setFlash((f) => ({ ...f, [t]: null })), 800);
          }
          next[t] = tick;
        }
        return next;
      });
    }, 1500);
  }, [tickers]);

  const stopMockMode = useCallback(() => {
    if (mockInterval.current) {
      clearInterval(mockInterval.current);
      mockInterval.current = null;
    }
  }, []);

  // ── WebSocket connection ─────────────────────────────────────────────
  const connect = useCallback(() => {
    try {
      const wsUrl = import.meta.env.VITE_WS_URL || 'ws://localhost:8000/ws';
      console.log(`[StockStream] Connecting to: ${wsUrl}`);

      ws.current = new WebSocket(wsUrl);

      ws.current.onopen = () => {
        failCount.current = 0;
        stopMockMode();
        setStatus('connected');
        setSystemNotice({ severity: 'info', message: 'Real-time data link established.' });

        if (tickers.length > 0 && ws.current?.readyState === WebSocket.OPEN) {
          ws.current.send(JSON.stringify({ action: 'subscribe', tickers }));
        }
      };

      ws.current.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);

          if (message.type === 'ticker_update') {
            const { ticker, price, change, change_pct, volume, source } = message.data;

            setPrices((prev) => {
              const oldPrice = prev[ticker]?.price;
              const flashDir = oldPrice
                ? price > oldPrice ? 'up' : price < oldPrice ? 'down' : null
                : null;

              if (flashDir) {
                setFlash((f) => ({ ...f, [ticker]: flashDir }));
                setTimeout(() => setFlash((f) => ({ ...f, [ticker]: null })), 800);
              }

              return { ...prev, [ticker]: { price, change, change_pct, volume, source } };
            });
          } else if (message.type === 'system_notice') {
            setSystemNotice({ severity: message.severity, message: message.content });
          }
        } catch (parseErr) {
          console.warn('[StockStream] Parse error:', parseErr);
        }
      };

      ws.current.onclose = () => {
        setStatus('disconnected');
        failCount.current += 1;

        // After 2 failed attempts, switch to mock mode
        if (failCount.current >= 2) {
          startMockMode();
        } else {
          setSystemNotice({ severity: 'warning', message: 'Data link lost. Reconnecting...' });
          reconnectTimeout.current = setTimeout(connect, 3000);
        }
      };

      ws.current.onerror = () => {
        // Don't log the raw event — it's not useful. Just close to trigger onclose.
        if (ws.current) ws.current.close();
      };
    } catch (err) {
      console.error('[StockStream] Connection setup error:', err);
      failCount.current += 1;
      if (failCount.current >= 2) {
        startMockMode();
      } else {
        reconnectTimeout.current = setTimeout(connect, 3000);
      }
    }
  }, [tickers, startMockMode, stopMockMode]);

  useEffect(() => {
    connect();
    return () => {
      stopMockMode();
      if (ws.current) ws.current.close();
      if (reconnectTimeout.current) clearTimeout(reconnectTimeout.current);
    };
  }, [connect, stopMockMode]);

  const subscribe = useCallback((newTickers) => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ action: 'subscribe', tickers: newTickers }));
    }
  }, []);

  return { prices, flash, systemNotice, status, subscribe };
}
