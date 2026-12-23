import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ProfileProvider } from './components/shell/profile/ProfileProvider';
import { applyDisplaySize, readDisplaySize } from './displaySize';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled application render error:', error, info);
  }

  private handleReturnToInbox = () => {
    try {
      localStorage.setItem('tt_section', 'inbox');
    } catch {
      /* storage can be unavailable in private mode */
    }
    window.location.reload();
  };

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-bg p-6 text-ink">
        <div role="alert" className="w-full max-w-md rounded-xl border border-danger bg-surface p-6 shadow-lg">
          <h1 className="text-lg font-bold text-danger">Something went wrong</h1>
          <p className="mt-2 text-sm text-ink-muted">
            The screen hit an unexpected rendering error and could not be displayed.
          </p>
          <pre className="mt-3 overflow-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-xs text-ink">
            {this.state.error.message}
          </pre>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={this.handleReturnToInbox}
              className="cursor-pointer rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink"
            >
              Return to Inbox
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="cursor-pointer rounded-lg border border-line bg-surface px-4 py-2 text-sm font-semibold text-ink"
            >
              Reload page
            </button>
          </div>
        </div>
      </div>
    );
  }
}

// Apply the saved Display size before React renders anything, so the first paint is already at the right scale.
applyDisplaySize(readDisplaySize());

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <ProfileProvider>
      <App />
    </ProfileProvider>
  </AppErrorBoundary>
);
