import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

/**
 * App-level error boundary: if any component throws during render, the user
 * gets a themed "SYSTEM FAULT" screen instead of a blank white page.
 */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('[NEXUS] UI crashed:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-black flex items-center justify-center p-6 text-center">
          <div className="max-w-xl w-full rounded-xl border border-red-500/40 bg-red-950/20 p-8 backdrop-blur-sm">
            <div className="text-4xl mb-4" aria-hidden="true">⚠</div>
            <h1 className="text-2xl font-bold tracking-[0.3em] text-red-400 mb-3">
              SYSTEM FAULT
            </h1>
            <p className="text-sm text-red-200/80 mb-5">
              The NEXUS interface hit an unexpected exception. Your data is safe —
              reload to re-enter the grid.
            </p>
            <pre className="text-left text-xs text-red-300/70 bg-black/40 border border-red-500/20 rounded-md p-3 overflow-auto mb-6 max-h-40">
              {this.state.error.message || String(this.state.error)}
            </pre>
            <button
              onClick={() => window.location.reload()}
              className="px-6 py-2 rounded-lg border border-red-500/60 bg-red-500/10 text-red-200 font-semibold tracking-widest text-sm hover:bg-red-500/25 transition-colors"
            >
              REBOOT INTERFACE
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
