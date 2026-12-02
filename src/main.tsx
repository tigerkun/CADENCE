import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CadenceProvider } from './services/store';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <CadenceProvider>
        <App />
      </CadenceProvider>
    </ErrorBoundary>
  </StrictMode>
);

// Load self-hosted @fontsource web fonts after first paint so Today renders immediately
if (typeof window !== 'undefined') {
  const loadFonts = () => {
    void import('./fonts');
  };
  const idleWin = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof idleWin.requestIdleCallback === 'function') {
    idleWin.requestIdleCallback(loadFonts, { timeout: 600 });
  } else {
    globalThis.setTimeout(loadFonts, 150);
  }
}
