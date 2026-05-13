/**
 * AI Tool Schemas for ARIA
 * Matches the expected tools in Dashboard.jsx
 */

export const AI_TOOLS = [
  {
    name: 'get_stock_price',
    description: 'Get the latest real-time price and 24h change for a stock ticker.',
    input_schema: {
      type: 'object',
      properties: {
        ticker: { type: 'string', description: 'The stock ticker (e.g., NVDA, AAPL)' }
      },
      required: ['ticker']
    }
  },
  {
    name: 'get_sentiment',
    description: 'Retrieve current market sentiment and social heat for a stock.',
    input_schema: {
      type: 'object',
      properties: {
        ticker: { type: 'string', description: 'The stock ticker' }
      },
      required: ['ticker']
    }
  },
  {
    name: 'get_news',
    description: 'Fetch the latest news headlines and impact analysis for a specific ticker.',
    input_schema: {
      type: 'object',
      properties: {
        ticker: { type: 'string', description: 'The stock ticker' }
      },
      required: ['ticker']
    }
  },
  {
    name: 'get_historical_stats',
    description: 'Get high, low, and average performance stats for a ticker over a period.',
    input_schema: {
      type: 'object',
      properties: {
        ticker: { type: 'string', description: 'The stock ticker' },
        timeframe: { type: 'string', enum: ['1D', '1W', '1M'], default: '1D' }
      },
      required: ['ticker']
    }
  }
];

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000';

export async function executeTool(name, input) {
  const { ticker, timeframe } = input;
  
  try {
    let endpoint = '';
    switch (name) {
      case 'get_stock_price':
        endpoint = `/api/price/${ticker}`;
        break;
      case 'get_sentiment':
        endpoint = `/api/sentiment/${ticker}`;
        break;
      case 'get_news':
        endpoint = `/api/news/${ticker}`;
        break;
      case 'get_historical_stats':
        endpoint = `/api/ohlcv/${ticker}?timeframe=${timeframe || '1D'}`;
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    const response = await fetch(`${API_BASE}${endpoint}`);
    if (!response.ok) throw new Error(`Backend error: ${response.statusText}`);
    return await response.json();
  } catch (error) {
    return { error: error.message };
  }
}
