import React from 'react';
import { AlertTriangle, RotateCcw, LayoutDashboard } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Human-readable area name shown in the fallback, e.g. "Content Calendar". */
  areaName?: string;
  /** Called when the user resets after a crash (e.g. navigate to dashboard). */
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

/**
 * Isolates render crashes so a single workspace module can fail without
 * taking down the entire studio shell. Rendered around each view in App and
 * once around the whole tree in main.tsx.
 */
export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: null };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown): void {
    // Log for diagnostics without exposing anything sensitive: errors here
    // are render-time exceptions, never auth material.
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[CM Studio] Render error captured:', error);
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    // Auto-recover when the navigation target changes (e.g. user clicks
    // another section after a crash).
    if (this.state.hasError && prevProps.areaName !== this.props.areaName) {
      this.setState({ hasError: false, errorMessage: null });
    }
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: null });
    this.props.onReset?.();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const areaName = this.props.areaName || 'workspace module';

    return (
      <div
        role="alert"
        aria-live="assertive"
        className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-red-500/25 bg-red-500/[0.04] p-8 text-center dark:bg-red-500/[0.06]"
      >
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-500/10 text-red-500">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <h2 className="mt-4 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
          This {areaName} ran into a display problem
        </h2>
        <p className="mt-1.5 max-w-md text-sm text-zinc-600 dark:text-zinc-400">
          Your drafts, media, and scheduled posts are safe — nothing was
          deleted. Try reloading this view, or return to the dashboard.
        </p>
        {this.state.errorMessage && (
          <p className="mt-3 max-w-md truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-500">
            {this.state.errorMessage}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-violet-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Reload this view</span>
          </button>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, errorMessage: null });
              this.props.onReset?.();
            }}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800/80 cursor-pointer"
          >
            <LayoutDashboard className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Go to Dashboard</span>
          </button>
        </div>
      </div>
    );
  }
}
