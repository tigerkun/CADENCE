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

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh-shell flex items-center justify-center bg-[#F6F7FA] dark:bg-[#0D0F14] px-6 text-[#111827] dark:text-[#F1F5F9]">
          <div className="max-w-md w-full rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-6 space-y-4">
            <h1 className="text-xl font-semibold">Something went off rhythm</h1>
            <p className="text-sm text-[#4B5563] dark:text-[#94A3B8]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] transition-colors"
            >
              Reload Cadence
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
