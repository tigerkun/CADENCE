import React from 'react';
import { AlertTriangle, ArrowRight, Check, X } from 'lucide-react';
import type { VoicePendingActionPreview } from '../voice/executor';

interface VoiceConfirmCardProps {
  reason: string;
  pendingActions: VoicePendingActionPreview[];
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
}

/**
 * F2 One-Tap Confirmation Card for Voice Commands:
 * - Renders destructive, bulk, and overwrite confirmations cleanly in plain text.
 * - For overwrite confirmations, displays every replaced field's old value -> new value.
 */
export const VoiceConfirmCard: React.FC<VoiceConfirmCardProps> = ({
  reason,
  pendingActions,
  onConfirm,
  onCancel,
  busy = false,
}) => {
  const isDestructive = pendingActions.some((a) => a.confirmationKind === 'destructive' || a.policy === 'confirm');

  return (
    <div
      data-testid="voice-confirm-card"
      role="region"
      aria-label="Voice action confirmation"
      className="rounded-2xl border border-[#D97706]/40 bg-[#FFFBEB] dark:bg-[#271C0B] p-4 space-y-3"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="w-5 h-5 text-[#B45309] dark:text-[#FBBF24] shrink-0 mt-0.5" />
        <div className="space-y-1 min-w-0">
          <h3 className="text-sm font-semibold text-[#78350F] dark:text-[#FDE68A]">
            {isDestructive ? 'Confirm destructive action' : 'Confirm value change'}
          </h3>
          <p className="text-xs text-[#92400E] dark:text-[#FCD34D] break-words">{reason}</p>
        </div>
      </div>

      <div className="space-y-2">
        {pendingActions.map((action) => (
          <div
            key={action.callId}
            className="rounded-xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-3 space-y-2"
          >
            <div className="text-xs font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
              {action.summary}
            </div>
            {action.overwriteDiffs && action.overwriteDiffs.length > 0 && (
              <ul className="space-y-1.5" data-testid="voice-overwrite-diffs">
                {action.overwriteDiffs.map((diff) => (
                  <li
                    key={diff.field}
                    className="rounded-lg bg-[#F5F3EE] dark:bg-[#131110] px-2.5 py-2 text-xs flex flex-wrap items-center gap-1.5"
                  >
                    <span className="font-semibold text-[#44403C] dark:text-[#D6D3D1]">
                      {diff.label}:
                    </span>
                    <span className="line-through text-[#991B1B] dark:text-[#FCA5A5] break-all">
                      {diff.oldValue}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#78716C] shrink-0" />
                    <span className="font-semibold text-[#166534] dark:text-[#86EFAC] break-all">
                      {diff.newValue}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>

      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          data-testid="voice-confirm-approve-btn"
          className="flex-1 min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          <Check className="w-4 h-4" />
          <span>Confirm</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          data-testid="voice-confirm-cancel-btn"
          className="min-h-[44px] px-4 rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-white dark:bg-[#292524] text-sm font-medium text-[#44403C] dark:text-[#E7E5E4] inline-flex items-center justify-center gap-1.5"
        >
          <X className="w-4 h-4" />
          <span>Cancel</span>
        </button>
      </div>
    </div>
  );
};
