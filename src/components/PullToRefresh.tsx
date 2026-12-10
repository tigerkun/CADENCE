import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

const TRIGGER_PX = 72;
const MAX_PULL_PX = 120;

/**
 * Pull-down-to-refresh for the installed PWA / mobile web. There is no
 * browser chrome pull gesture inside a home-screen app, so users had no way
 * to force a reload when the app felt stuck. Pull >72px at the top of the
 * page reloads; a small pill tracks the gesture.
 */
export const PullToRefresh: React.FC = () => {
  const [pullPx, setPullPx] = useState(0);
  const pullRef = useRef(0);
  const startYRef = useRef<number | null>(null);
  const activeRef = useRef(false);

  useEffect(() => {
    const setPull = (v: number) => {
      pullRef.current = v;
      setPullPx(v);
    };

    const onTouchStart = (e: TouchEvent) => {
      activeRef.current = false;
      if (e.touches.length !== 1) return;
      if (window.scrollY > 0) return;
      // Don't hijack pulls that start inside dialogs/sheets or opt-out areas.
      if (document.querySelector('[role="dialog"], [data-no-ptr]')) return;
      startYRef.current = e.touches[0].clientY;
      activeRef.current = true;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!activeRef.current || startYRef.current === null) return;
      const dy = e.touches[0].clientY - startYRef.current;
      if (dy <= 0) {
        if (pullRef.current !== 0) setPull(0);
        return;
      }
      if (dy > 10) e.preventDefault();
      setPull(Math.min(dy, MAX_PULL_PX));
    };

    const onTouchEnd = () => {
      if (activeRef.current && pullRef.current >= TRIGGER_PX) {
        window.location.reload();
        return;
      }
      activeRef.current = false;
      startYRef.current = null;
      setPull(0);
    };

    const onTouchCancel = () => {
      activeRef.current = false;
      startYRef.current = null;
      setPull(0);
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchCancel);
    };
  }, []);

  if (pullPx <= 0) return null;
  const armed = pullPx >= TRIGGER_PX;
  const shown = Math.min(pullPx, MAX_PULL_PX);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed left-1/2 top-2 z-50 flex items-center gap-2 rounded-full border border-[#E4E7EF] dark:border-[#262B38] bg-white/95 dark:bg-[#161922]/95 px-3.5 py-1.5 text-[11px] font-medium text-[#4B5563] dark:text-[#94A3B8] shadow-lg backdrop-blur"
      style={{
        transform: `translate(-50%, ${Math.max(0, shown - 24)}px)`,
        opacity: Math.min(1, shown / 36),
      }}
    >
      <RefreshCw
        className={`w-3.5 h-3.5 ${armed ? 'animate-spin text-[#2563EB] dark:text-[#60A5FA]' : ''}`}
      />
      <span>{armed ? 'Release to refresh' : 'Pull to refresh'}</span>
    </div>
  );
};
