/**
 * Dashboard.jsx — Main terminal layout for Stock Terminal.
 *
 * Composes:
 *  - TopBar        — clock, status, ticker pills
 *  - PriceGrid     — scrollable live price cards
 *  - ChartSection  — Recharts area chart + stat row
 *  - AISidebar     — ARIA chatbot with tool-calling
 *
 * Designed to work in:
 *  - Desktop browsers (side-by-side layout)
 *  - Android WebView via Capacitor (tabbed mobile layout)
 *  - Offline/demo mode (mock data fallback)
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  AreaChart, Area, XAxis, YAxis, Tooltip,
  ResponsiveContainer, CartesianGrid,
} from 'recharts';
import { useStockStream } from '../hooks/useStockStream';
import '../styles/terminal.css';

// ─── Constants ────────────────────────────────────────────────────────────────

const TICKERS = (import.meta.env.VITE_DEFAULT_TICKERS || 'NVDA,AAPL,MSFT,TSLA,GOOGL,META,SPY,AMZN').split(',');

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n, dec = 2) {
  if (n == null) return '—';
  return Number(n).toFixed(dec);
}

function fmtVol(v) {
  if (v == null) return '—';
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return String(v);
}

function dirClass(val) {
  if (val == null) return 'neutral';
  return val >= 0 ? 'up' : 'down';
}

// ─── Clock ────────────────────────────────────────────────────────────────────

function useClock() {
  const [time, setTime] = useState(new Date());
  useEffect(() => {
    const id = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return time;
}

// ─── Mock OHLCV for demo mode ─────────────────────────────────────────────────

function generateMockOHLCV(ticker, count = 60) {
  const basePrices = {
    NVDA: 140, AAPL: 228, MSFT: 418, TSLA: 252,
    GOOGL: 178, META: 505, SPY: 548, AMZN: 192,
  };
  let price = basePrices[ticker] || 100;
  const bars = [];
  const now = Date.now();

  for (let i = count; i > 0; i--) {
    const change = price * (Math.random() * 0.03 - 0.015);
    const o = price;
    const c = +(price + change).toFixed(2);
    const h = +Math.max(o, c, o + Math.abs(change) * 0.3).toFixed(2);
    const l = +Math.min(o, c, o - Math.abs(change) * 0.3).toFixed(2);
    bars.push({
      t: now - i * 86400000,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: Math.floor(Math.random() * 5000000 + 500000),
    });
    price = c;
  }
  return bars;
}

// ─── CustomTooltip ────────────────────────────────────────────────────────────

function CustomTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const d = new Date(label);
  const bar = payload[0]?.payload;
  return (
    <div className="custom-tooltip">
      <div className="ct-date">{d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</div>
      {bar?.open != null && <div className="ct-row"><span className="ct-label">O</span><span className="ct-val">${fmt(bar.open)}</span></div>}
      {bar?.high != null && <div className="ct-row"><span className="ct-label">H</span><span className="ct-val ct-green">${fmt(bar.high)}</span></div>}
      {bar?.low != null && <div className="ct-row"><span className="ct-label">L</span><span className="ct-val ct-red">${fmt(bar.low)}</span></div>}
      <div className="ct-row"><span className="ct-label">C</span><span className="ct-val">${fmt(payload[0]?.value)}</span></div>
      {bar?.volume != null && <div className="ct-row"><span className="ct-label">V</span><span className="ct-val">{fmtVol(bar.volume)}</span></div>}
    </div>
  );
}

// ─── PriceCard ────────────────────────────────────────────────────────────────

function PriceCard({ ticker, data, flashDir, selected, onClick }) {
  const cls = ['price-card', selected ? 'selected' : '', flashDir ? `flash-${flashDir}` : ''].filter(Boolean).join(' ');
  const up = data?.change >= 0;

  return (
    <button className={cls} onClick={onClick} aria-label={`Select ${ticker}`} aria-pressed={selected}>
      <div className="card-ticker">{ticker}</div>
      <div className={`card-price ${data ? dirClass(data.change) : 'neutral'}`}>
        {data ? `$${fmt(data.price)}` : <span className="skeleton-val">——.——</span>}
      </div>
      <div className={`card-change ${data ? dirClass(data.change) : 'neutral'}`}>
        {data
          ? `${up ? '▲' : '▼'} ${fmt(Math.abs(data.change))} (${fmt(Math.abs(data.change_pct))}%)`
          : '——'}
      </div>
    </button>
  );
}

// ─── ChartSection ─────────────────────────────────────────────────────────────

function ChartSection({ ticker, liveData, isDemo }) {
  const [tf, setTf] = useState('1D');
  const [bars, setBars] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!ticker) return;

    // In demo mode, generate mock data locally
    if (isDemo) {
      setBars(generateMockOHLCV(ticker, tf === '1D' ? 30 : tf === '1W' ? 60 : 90));
      return;
    }

    setLoading(true);
    fetch(`${API_BASE}/api/ohlcv/${ticker}?timeframe=${tf}&limit=90`)
      .then(r => r.json())
      .then(d => setBars(d?.bars ?? []))
      .catch(() => {
        // Fallback to mock data on fetch failure
        setBars(generateMockOHLCV(ticker, 60));
      })
      .finally(() => setLoading(false));
  }, [ticker, tf, isDemo]);

  const chartBars = useMemo(() => {
    if (!bars.length) return [];
    const mapped = bars.map(b => ({
      t: b.timestamp || b.t,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }));
    if (liveData?.price && mapped.length) {
      mapped[mapped.length - 1] = { ...mapped[mapped.length - 1], close: liveData.price };
    }
    return mapped;
  }, [bars, liveData]);

  const stats = useMemo(() => {
    if (!bars.length) return {};
    const highs = bars.map(b => b.high).filter(Boolean);
    const lows = bars.map(b => b.low).filter(Boolean);
    const closes = bars.map(b => b.close).filter(Boolean);
    const volumes = bars.map(b => b.volume).filter(Boolean);
    return {
      high: highs.length ? Math.max(...highs).toFixed(2) : '—',
      low: lows.length ? Math.min(...lows).toFixed(2) : '—',
      avg: closes.length ? (closes.reduce((s, c) => s + c, 0) / closes.length).toFixed(2) : '—',
      vol: volumes.length ? Math.floor(volumes.reduce((s, v) => s + v, 0) / volumes.length) : null,
    };
  }, [bars]);

  const up = liveData?.change >= 0;
  const strokeColor = up ? 'var(--green)' : 'var(--red)';
  const gradId = `grad-${ticker}-${tf}`;

  return (
    <div className="chart-area">
      <div className="chart-header">
        <div className="chart-title-block">
          <div className="chart-ticker-name">{ticker}</div>
          <div className={`chart-price-live ${liveData ? dirClass(liveData.change) : 'neutral'}`}>
            {liveData ? `$${fmt(liveData.price)}` : '——.——'}
          </div>
          <div className="chart-meta">
            {liveData && (
              <span className={dirClass(liveData.change)}>
                {up ? '▲' : '▼'} {fmt(Math.abs(liveData.change))} ({fmt(Math.abs(liveData.change_pct))}%)
              </span>
            )}
            {liveData?.volume && <span>VOL {fmtVol(liveData.volume)}</span>}
            {liveData?.source && <span className="source-tag">{liveData.source.toUpperCase()}</span>}
          </div>
        </div>
        <div className="chart-controls">
          {['1D', '1W', '1M'].map(t => (
            <button key={t} className={`tf-btn ${tf === t ? 'active' : ''}`} onClick={() => setTf(t)}>
              {t}
            </button>
          ))}
        </div>
      </div>

      <div className="chart-wrap">
        {loading && <div className="empty-chart"><span>LOADING…</span></div>}
        {!loading && chartBars.length === 0 && (
          <div className="empty-chart">
            <span>◈</span>
            <span>NO DATA AVAILABLE</span>
          </div>
        )}
        {!loading && chartBars.length > 0 && (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartBars} margin={{ top: 4, right: 0, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={strokeColor} stopOpacity={0.25} />
                  <stop offset="95%" stopColor={strokeColor} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="2 4" stroke="rgba(255,255,255,0.04)" vertical={false} />
              <XAxis dataKey="t" hide />
              <YAxis
                domain={['auto', 'auto']}
                tick={{ fill: '#3d5a73', fontSize: 10, fontFamily: 'Space Mono, monospace' }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip content={<CustomTooltip />} />
              <Area
                type="monotone"
                dataKey="close"
                stroke={strokeColor}
                strokeWidth={1.5}
                fill={`url(#${gradId})`}
                dot={false}
                activeDot={{ r: 3, fill: strokeColor, stroke: 'none' }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="stat-row">
        {[
          ['PERIOD HIGH', `$${stats.high ?? '—'}`],
          ['PERIOD LOW', `$${stats.low ?? '—'}`],
          ['AVG CLOSE', `$${stats.avg ?? '—'}`],
          ['AVG VOLUME', stats.vol ? fmtVol(stats.vol) : '—'],
        ].map(([label, val]) => (
          <div className="stat-box" key={label}>
            <div className="stat-label">{label}</div>
            <div className="stat-value">{val}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── AISidebar ────────────────────────────────────────────────────────────────

const SUGGESTED = [
  'What is NVDA trading at?',
  'Sentiment on TSLA?',
  'Compare AAPL vs MSFT',
  'Recent GOOGL news?',
  'System health check',
];

function AISidebar({ selectedTicker, isDemo }) {
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content: 'ARIA online. Real-time market intelligence ready. Ask me about any stock — price, sentiment, news, or historical analysis.',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const messagesEndRef = useRef(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const sendMessage = useCallback(async (overrideText) => {
    const userText = overrideText ?? input.trim();
    if (!userText || loading) return;
    setInput('');

    const newMessages = [...messages, { role: 'user', content: userText }];
    setMessages(newMessages);
    setLoading(true);

    try {
      if (isDemo) {
        // Demo mode response
        await new Promise(r => setTimeout(r, 800));
        setMessages(prev => [
          ...prev,
          {
            role: 'assistant',
            content: `⚡ ARIA (Demo Mode): I'm currently running without a backend connection. In production, I would analyze real-time data for "${userText}". Connect to the backend server to enable full AI capabilities.`,
          },
        ]);
        return;
      }

      const apiMessages = newMessages
        .filter((_, i) => i > 0 || newMessages[0].role === 'user')
        .map(({ role, content }) => ({
          role: role === 'tool_result' ? 'user' : role,
          content,
        }));

      const resp = await fetch(`${API_BASE}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-3-5-sonnet-20240620',
          max_tokens: 1000,
          system: 'You are ARIA, an elite financial AI assistant in a trading terminal. Be concise and analytical.',
          messages: apiMessages,
        }),
      });

      const data = await resp.json();
      const finalText =
        data.content?.filter(b => b.type === 'text').map(b => b.text).join('') ||
        data.content ||
        'No response received.';

      setMessages(prev => [...prev, { role: 'assistant', content: typeof finalText === 'string' ? finalText : JSON.stringify(finalText) }]);
    } catch (err) {
      setMessages(prev => [
        ...prev,
        { role: 'assistant', content: `⚠ Connection error: ${err.message}. Make sure the backend is running.` },
      ]);
    } finally {
      setLoading(false);
    }
  }, [input, messages, loading, isDemo]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  return (
    <div className="ai-sidebar">
      <div className="sidebar-header">
        <div className="aria-dot" />
        <span className="sidebar-title">ARIA · AI Analyst</span>
        <span className="ai-badge">{isDemo ? 'demo' : 'claude-sonnet'}</span>
      </div>

      {messages.length <= 1 && (
        <div className="suggested-queries">
          {SUGGESTED.map(q => (
            <button key={q} className="query-chip" onClick={() => sendMessage(q)}>
              {q}
            </button>
          ))}
        </div>
      )}

      <div className="chat-messages" role="log" aria-live="polite">
        {messages.map((msg, i) => (
          <div key={i} className="msg-wrap">
            {msg.role === 'user' ? (
              <div className="msg-user">
                <div className="bubble">{msg.content}</div>
              </div>
            ) : (
              <div className="msg-ai">
                <div className="ai-avatar" aria-hidden="true">
                  <span className="ai-avatar-icon">◆</span>
                </div>
                <div className="bubble">
                  <span>{typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)}</span>
                </div>
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="msg-ai">
            <div className="ai-avatar" aria-hidden="true">
              <span className="ai-avatar-icon">◆</span>
            </div>
            <div className="bubble">
              <div className="typing-indicator" aria-label="ARIA is thinking">
                <div className="typing-dot" />
                <div className="typing-dot" />
                <div className="typing-dot" />
              </div>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      <div className="chat-input-area">
        <textarea
          className="chat-input"
          placeholder={`Ask about ${selectedTicker} or any market…`}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
          disabled={loading}
          aria-label="Chat input"
        />
        <button
          className="send-btn"
          onClick={() => sendMessage()}
          disabled={!input.trim() || loading}
          aria-label="Send message"
        >
          ↑
        </button>
      </div>
    </div>
  );
}

// ─── TopBar ───────────────────────────────────────────────────────────────────

function TopBar({ selected, onSelect, status, tickers }) {
  const clock = useClock();
  const timeStr = clock.toLocaleTimeString('en-US', { hour12: false, timeZone: 'UTC' });

  const statusLabel = status === 'demo' ? 'DEMO' : status.toUpperCase();

  return (
    <header className="topbar" role="banner">
      <div className="logo">TERM<span>INAL</span></div>
      <nav className="topbar-center" aria-label="Ticker selector">
        {tickers.slice(0, 6).map(t => (
          <button
            key={t}
            className={`ticker-pill ${selected === t ? 'active' : ''}`}
            onClick={() => onSelect(t)}
            aria-pressed={selected === t}
          >
            {t}
          </button>
        ))}
      </nav>
      <div className="topbar-right">
        <div className={`status-dot ${status === 'demo' ? 'demo' : status}`} aria-label={`Connection: ${status}`} />
        <span className="status-label">{statusLabel}</span>
        <time className="clock" dateTime={clock.toISOString()}>{timeStr} UTC</time>
      </div>
    </header>
  );
}

// ─── Dashboard (root) ─────────────────────────────────────────────────────────

export default function Dashboard() {
  const [selected, setSelected] = useState(TICKERS[0] || 'NVDA');
  const [mobileTab, setMobileTab] = useState('market');

  // --- Mobile Swipe Logic ---
  const touchStartRef = useRef(null);
  const touchEndRef = useRef(null);

  const onTouchStart = (e) => {
    if (e.target.closest('.mobile-ticker-strip')) return;
    touchEndRef.current = null;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const onTouchMove = (e) => {
    touchEndRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const onTouchEnd = () => {
    if (!touchStartRef.current || !touchEndRef.current) return;
    const distX = touchStartRef.current.x - touchEndRef.current.x;
    const distY = touchStartRef.current.y - touchEndRef.current.y;

    if (Math.abs(distY) > Math.abs(distX)) return;

    const tabs = ['market', 'chart', 'ai'];
    const idx = tabs.indexOf(mobileTab);

    if (distX > 50 && idx < tabs.length - 1) setMobileTab(tabs[idx + 1]);
    else if (distX < -50 && idx > 0) setMobileTab(tabs[idx - 1]);

    touchStartRef.current = null;
    touchEndRef.current = null;
  };

  const { prices, flash, systemNotice, status, subscribe } = useStockStream({ tickers: TICKERS });

  const isDemo = status === 'demo';

  useEffect(() => {
    if (selected && !TICKERS.includes(selected)) {
      subscribe([selected]);
    }
  }, [selected, subscribe]);

  return (
    <div className="terminal-root">
      <TopBar
        selected={selected}
        onSelect={(t) => { setSelected(t); setMobileTab('chart'); }}
        status={status}
        tickers={TICKERS}
      />

      {/* ── Desktop layout ── */}
      <div className="main-area desktop-only">
        <div className="left-pane">
          {systemNotice && (
            <div className={`system-notice ${systemNotice.severity}`} role="alert">
              <span>{systemNotice.severity === 'warning' ? '⚠' : '✓'}</span>
              <span>{systemNotice.message}</span>
            </div>
          )}
          <section className="price-grid-section" aria-label="Live prices">
            <div className="price-grid">
              {TICKERS.map(t => (
                <PriceCard
                  key={t}
                  ticker={t}
                  data={prices[t]}
                  flashDir={flash[t]}
                  selected={selected === t}
                  onClick={() => setSelected(t)}
                />
              ))}
            </div>
          </section>
          <ChartSection ticker={selected} liveData={prices[selected]} isDemo={isDemo} />
        </div>
        <aside className="right-pane" aria-label="AI analyst">
          <AISidebar selectedTicker={selected} isDemo={isDemo} />
        </aside>
      </div>

      {/* ── Mobile layout (tab-based) ── */}
      <div
        className="mobile-content mobile-only"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        {systemNotice && (
          <div className={`system-notice ${systemNotice.severity}`} role="alert">
            <span>{systemNotice.severity === 'warning' ? '⚠' : '✓'}</span>
            <span>{systemNotice.message}</span>
          </div>
        )}

        {/* Horizontal scrollable ticker strip */}
        <div className="mobile-ticker-strip">
          {TICKERS.map(t => {
            const d = prices[t];
            const up = d?.change >= 0;
            return (
              <button
                key={t}
                className={`mobile-ticker-chip ${selected === t ? 'active' : ''} ${d ? (up ? 'chip-up' : 'chip-down') : ''}`}
                onClick={() => { setSelected(t); if (mobileTab === 'market') setMobileTab('chart'); }}
              >
                <span className="chip-name">{t}</span>
                {d && <span className={`chip-price ${up ? 'up' : 'down'}`}>${fmt(d.price)}</span>}
                {d && <span className={`chip-change ${up ? 'up' : 'down'}`}>{up ? '▲' : '▼'}{fmt(Math.abs(d.change_pct))}%</span>}
              </button>
            );
          })}
        </div>

        {/* Tab content */}
        <div className={`mobile-tab-view ${mobileTab === 'market' ? 'visible' : 'hidden'}`}>
          <div className="mobile-price-grid">
            {TICKERS.map(t => (
              <PriceCard
                key={t}
                ticker={t}
                data={prices[t]}
                flashDir={flash[t]}
                selected={selected === t}
                onClick={() => { setSelected(t); setMobileTab('chart'); }}
              />
            ))}
          </div>
        </div>

        <div className={`mobile-tab-view ${mobileTab === 'chart' ? 'visible' : 'hidden'}`}>
          <ChartSection ticker={selected} liveData={prices[selected]} isDemo={isDemo} />
        </div>

        <div className={`mobile-tab-view mobile-ai-tab ${mobileTab === 'ai' ? 'visible' : 'hidden'}`}>
          <AISidebar selectedTicker={selected} isDemo={isDemo} />
        </div>
      </div>

      {/* ── Bottom Tab Bar (mobile only) ── */}
      <nav className="mobile-tab-bar mobile-only" aria-label="Navigation">
        <button className={`tab-item ${mobileTab === 'market' ? 'active' : ''}`} onClick={() => setMobileTab('market')}>
          <span className="tab-icon">◈</span>
          <span className="tab-label">Market</span>
        </button>
        <button className={`tab-item ${mobileTab === 'chart' ? 'active' : ''}`} onClick={() => setMobileTab('chart')}>
          <span className="tab-icon">◆</span>
          <span className="tab-label">Chart</span>
        </button>
        <button className={`tab-item ${mobileTab === 'ai' ? 'active' : ''}`} onClick={() => setMobileTab('ai')}>
          <span className="tab-icon">●</span>
          <span className="tab-label">ARIA</span>
        </button>
      </nav>
    </div>
  );
}
