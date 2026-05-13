import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Component } from 'react';
import './index.css';
import App from './App.jsx';

/**
 * Error Boundary — catches React rendering crashes and shows a
 * diagnostic message instead of a black screen.
 */
class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    console.error('[StockTerminal] Fatal render error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          background: '#03070b',
          color: '#e0e6ed',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: "'Inter', system-ui, sans-serif",
          padding: 24,
          textAlign: 'center',
        }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>⚠</div>
          <h1 style={{ fontSize: 20, color: '#ff3e3e', marginBottom: 8 }}>
            Terminal Crashed
          </h1>
          <p style={{ color: '#809bb0', maxWidth: 400, lineHeight: 1.5 }}>
            {this.state.error?.message || 'Unknown error'}
          </p>
          <button
            onClick={() => window.location.reload()}
            style={{
              marginTop: 24,
              background: '#00e5ff',
              color: '#000',
              border: 'none',
              padding: '10px 24px',
              borderRadius: 8,
              fontWeight: 700,
              cursor: 'pointer',
              fontSize: 14,
            }}
          >
            RELOAD
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
