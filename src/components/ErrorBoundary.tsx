import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'Unexpected application error.' };
  }

  componentDidCatch(error: Error) {
    console.error('Cadence ErrorBoundary caught:', error);
  }

  handleSafeModeReset = () => {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('cadence_')) {
          toRemove.push(key);
        }
      }
      for (const key of toRemove) {
        localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh-shell flex items-center justify-center bg-[#F5F3EE] dark:bg-[#131110] px-6 text-[#1C1917] dark:text-[#FAFAF9]">
          <div className="max-w-md w-full rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-6 space-y-4">
            <h1 className="text-xl font-semibold">Something went off rhythm</h1>
            <p className="text-sm text-[#57534E] dark:text-[#A8A29E]">{this.state.message}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="min-h-[44px] px-5 rounded-xl bg-[#0F766E] text-white text-sm font-medium hover:bg-[#115E59] transition-colors"
              >
                Reload Cadence
              </button>
              <button
                type="button"
                onClick={this.handleSafeModeReset}
                className="min-h-[44px] px-4 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-sm font-medium text-[#57534E] dark:text-[#A8A29E] hover:bg-[#ECE9E2] dark:hover:bg-[#292524] transition-colors"
              >
                Reset Local Cache (Safe Mode)
              </button>
            </div>
            <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
              Safe Mode clears only local browser preferences and cached state. Your signed-in Firestore data stays untouched.
            </p>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
