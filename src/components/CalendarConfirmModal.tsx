import React, { useState } from 'react';
import { Calendar, X } from 'lucide-react';
import { useCadence } from '../services/store';

/**
 * B3 / W3: Mandatory confirmation modal before ANY write, update, or deletion
 * on the dedicated "Cadence" secondary Google Calendar.
 */
export const CalendarConfirmModal: React.FC = () => {
  const { calendarConfirm, closeCalendarConfirm, showToast } = useCadence();
  const [busy, setBusy] = useState(false);

  if (!calendarConfirm) return null;

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await calendarConfirm.onConfirm();
      closeCalendarConfirm();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Calendar update failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cal-confirm-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#0F766E]/10 dark:bg-[#14B8A6]/20 text-[#0F766E] dark:text-[#5EEAD4] flex items-center justify-center shrink-0">
              <Calendar className="w-5 h-5" />
            </div>
            <h2 id="cal-confirm-title" className="text-base font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
              {calendarConfirm.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeCalendarConfirm}
            disabled={busy}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#57534E] dark:text-[#A8A29E] hover:bg-[#ECE9E2] dark:hover:bg-[#292524]"
            aria-label="Cancel calendar update"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-sm text-[#57534E] dark:text-[#A8A29E] leading-relaxed">
          {calendarConfirm.description}
        </p>

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={closeCalendarConfirm}
            disabled={busy}
            className="min-h-[44px] px-4 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-sm font-medium text-[#1C1917] dark:text-[#FAFAF9] hover:bg-[#ECE9E2] dark:hover:bg-[#292524]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={busy}
            className={`min-h-[44px] px-4 rounded-xl text-sm font-medium text-white transition-colors ${
              calendarConfirm.destructive
                ? 'bg-[#B91C1C] hover:bg-[#991B1B]'
                : 'bg-[#0F766E] hover:bg-[#115E59]'
            } disabled:opacity-60`}
          >
            {busy ? 'Updating Calendar…' : calendarConfirm.actionLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
