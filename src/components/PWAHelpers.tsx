import React, { useEffect, useState } from 'react';
import { Download, RefreshCw, Share, WifiOff, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIos, setIsIos] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    setIsInstalled(standalone);

    const ua = window.navigator.userAgent;
    setIsIos(/iPad|iPhone|iPod/.test(ua) && !('MSStream' in window));

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') setIsInstalled(true);
    setDeferredPrompt(null);
  };

  return {
    canPrompt: Boolean(deferredPrompt),
    isInstalled,
    isIos,
    install,
  };
}

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { canPrompt, isInstalled, isIos, install } = usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (isInstalled) {
    return (
      <span className="text-xs text-[#15803D] dark:text-[#34D399] font-medium">
        Installed on Home Screen
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (canPrompt) void install();
          else setShowIosGuide(true);
        }}
        className={
          compact
            ? 'min-h-[44px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1.5 transition-colors'
            : 'min-h-[44px] px-4 rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] inline-flex items-center gap-2 transition-colors'
        }
      >
        {isIos && !canPrompt ? <Share className="w-4 h-4" /> : <Download className="w-4 h-4" />}
        <span>{compact ? 'Install' : 'Install Cadence App'}</span>
      </button>

      {showIosGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 id="pwa-install-title" className="text-lg font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Add Cadence to iPhone Home Screen
              </h2>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
                aria-label="Close install instructions"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <ol className="space-y-2.5 text-sm text-[#4B5563] dark:text-[#94A3B8] list-decimal list-inside">
              <li>
                Open Cadence from your <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">stable HTTPS production URL</span> in Safari (avoid installing temporary preview URLs).
              </li>
              <li>
                Tap the Safari <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Share</span> button in the bottom bar.
              </li>
              <li>
                Scroll down and tap <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Add to Home Screen</span>, then tap <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Add</span>.
              </li>
            </ol>
            <p className="text-xs text-[#6B7280] dark:text-[#64748B]">
              Tip: On iPhone, also open Google Calendar and Google Classroom apps for reliable background lock-screen reminders.
            </p>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="w-full min-h-[44px] rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8]"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};

/**
 * B8: Service-worker update prompt toast ("Update available — Reload")
 */
export const SWUpdateToast: React.FC = () => {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [updateFn, setUpdateFn] = useState<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    let cancelled = false;
    void import('virtual:pwa-register')
      .then(({ registerSW }) => {
        if (cancelled) return;
        const updateSW = registerSW({
          immediate: false,
          onNeedRefresh() {
            setNeedRefresh(true);
          },
          onOfflineReady() {
            // Offline shell ready silently
          },
        });
        setUpdateFn(() => updateSW);
      })
      .catch(() => {
        // Ignore in unsupported environments
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!needRefresh) return null;

  return (
    <div className="fixed bottom-24 md:bottom-6 right-4 z-50 max-w-sm rounded-xl bg-[#111827] dark:bg-[#F1F5F9] text-white dark:text-[#111827] px-4 py-3 shadow-lg flex items-center gap-3">
      <RefreshCw className="w-4 h-4 shrink-0" />
      <span className="text-sm font-medium">Update available</span>
      <button
        type="button"
        onClick={() => {
          if (updateFn) void updateFn();
          else window.location.reload();
        }}
        className="min-h-[44px] px-3 rounded-lg bg-[#2563EB] text-white text-xs font-semibold hover:bg-[#1D4ED8]"
      >
        Reload
      </button>
      <button
        type="button"
        onClick={() => setNeedRefresh(false)}
        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg opacity-75 hover:opacity-100"
        aria-label="Dismiss update toast"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
};

export const OfflineIndicator: React.FC<{ isOnline: boolean }> = ({ isOnline }) => {
  if (isOnline) return null;
  return (
    <div
      role="status"
      className="bg-[#FEF3C7] dark:bg-[#451A03] border-b border-[#F59E0B]/30 px-4 py-2 text-xs font-medium text-[#B45309] dark:text-[#FBBF24] flex items-center justify-center gap-2"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline mode · Cached timetable, tasks & gym active. Voice recordings will queue locally.</span>
    </div>
  );
};
