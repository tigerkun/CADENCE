import React, { useMemo, useState } from 'react';
import { Mail, RefreshCw } from 'lucide-react';
import { useCadence } from '../services/store';
import { markMailOpened, pruneOldDocs } from '../services/syncFirestore';
import { buildGmailMessageUrl } from '../lib/emailDigest';
import type { MailMessageDoc } from '../types/cadence';

/** B4: bounded synced-mail screen — list, open tracking, "why wasn't this shown". */

const RETENTION_DAYS = 90;

type Filter = 'all' | 'unread' | 'actionable' | 'skipped';

function whyNotShown(d: MailMessageDoc): string {
  if (d.removedAtUtc) return 'Removed from Gmail (trashed/deleted upstream).';
  if (d.bulkSkippedReason === 'list_unsubscribe') return 'Skipped: bulk mailing list (List-Unsubscribe).';
  if (d.bulkSkippedReason === 'bulk_sender') return 'Skipped: bulk/promotional sender.';
  if (d.bulkSkippedReason === 'bulk_precedence') return 'Skipped: bulk Precedence header.';
  if (d.bulkSkippedReason === 'newsletter_subject') return 'Skipped: newsletter-style subject.';
  if (d.bulkSkippedReason === 'auto_submitted') return 'Skipped: auto-generated message.';
  if (!d.whitelisted) return 'Skipped: sender not on your college whitelist.';
  return '';
}

export const MailSyncPanel: React.FC = () => {
  const { mailDocs, user, syncStateDoc, fullSyncRunning, runBoundedSync, refreshBoundedSyncData } =
    useCadence();
  const [filter, setFilter] = useState<Filter>('all');

  const filtered = useMemo(() => {
    const live = mailDocs.filter((d) => !d.removedAtUtc);
    switch (filter) {
      case 'unread':
        return live.filter((d) => !d.openedAtUtc);
      case 'actionable':
        return live.filter((d) => d.aiActionable);
      case 'skipped':
        return mailDocs.filter((d) => !d.whitelisted || d.bulkSkippedReason);
      default:
        return live;
    }
  }, [mailDocs, filter]);

  const gmailCursor = syncStateDoc?.cursors?.['gmail'];
  const lastSync = gmailCursor?.lastSyncCompletedAtUtc;
  const coverage = useMemo(() => {
    const total = mailDocs.length;
    const whitelisted = mailDocs.filter((d) => d.whitelisted).length;
    const actionable = mailDocs.filter((d) => d.aiActionable).length;
    const skipped = total - whitelisted;
    return { total, whitelisted, actionable, skipped };
  }, [mailDocs]);

  const onOpen = async (d: MailMessageDoc) => {
    if (user && !d.openedAtUtc) {
      void markMailOpened(user.uid, d.id).then(() => void refreshBoundedSyncData());
    }
  };

  const runRetention = async () => {
    if (!user) return;
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    await pruneOldDocs(user.uid, 'mail', 'receivedAtUtc', cutoff);
    await refreshBoundedSyncData();
  };

  return (
    <section data-testid="mail-sync-panel" className="space-y-4">
      <div className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
              <Mail className="w-4 h-4" /> Synced Mail ({coverage.total})
            </h2>
            <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-0.5">
              {coverage.whitelisted} whitelisted · {coverage.actionable} actionable · {coverage.skipped} skipped
              {lastSync ? ` · last sync ${new Date(lastSync).toLocaleString()}` : ''}
              {gmailCursor?.failCount ? ` · ${gmailCursor.failCount} consecutive failures` : ''}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              data-testid="run-bounded-sync-btn"
              disabled={fullSyncRunning}
              onClick={() => void runBoundedSync()}
              className="min-h-[40px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${fullSyncRunning ? 'animate-spin' : ''}`} />
              {fullSyncRunning ? 'Syncing…' : 'Sync now'}
            </button>
            <button
              type="button"
              onClick={() => void runRetention()}
              className="min-h-[40px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium"
              title={`Delete synced mail older than ${RETENTION_DAYS} days`}
            >
              Prune &gt;{RETENTION_DAYS}d
            </button>
          </div>
        </div>
        <div className="flex gap-2 mt-3">
          {(['all', 'unread', 'actionable', 'skipped'] as Filter[]).map((f) => (
            <button
              key={f}
              type="button"
              data-testid={`mail-filter-${f}`}
              onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize ${
                filter === f
                  ? 'bg-[#111827] text-white dark:bg-white dark:text-[#111827]'
                  : 'bg-[#F3F4F6] dark:bg-[#1F2430] text-[#6B7280] dark:text-[#94A3B8]'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* Coverage Report: per-source cursor state */}
      {syncStateDoc && (
        <details
          data-testid="sync-coverage-report"
          className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-5 py-3 text-xs"
        >
          <summary className="cursor-pointer font-medium text-[#374151] dark:text-[#CBD5E1]">
            Coverage report
          </summary>
          <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-[#6B7280] dark:text-[#94A3B8]">
            {Object.entries(syncStateDoc.cursors).map(([key, c]) => (
              <div key={key} className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
                <dt className="font-mono">{key}</dt>
                <dd className="text-right">
                  {c.backfillComplete ? 'incremental' : 'backfill'}
                  {c.failCount > 0 ? ` · ${c.failCount} fail` : ''}
                  {c.backoffUntilUtc ? ` · backoff until ${new Date(c.backoffUntilUtc).toLocaleTimeString()}` : ''}
                  {c.lastError ? ` · ${c.lastError.slice(0, 60)}` : ''}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[11px] text-[#9CA3AF] dark:text-[#64748B]">
            State updated {new Date(syncStateDoc.updatedAtUtc).toLocaleString()} · owner {syncStateDoc.ownerId.slice(0, 8)}…
          </p>
        </details>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-8 text-center text-xs text-[#6B7280] dark:text-[#94A3B8]">
          {mailDocs.length === 0
            ? 'No synced mail yet — tap "Sync now" after connecting Google.'
            : 'Nothing matches this filter.'}
        </div>
      ) : (
        <ul className="space-y-2">
          {filtered.slice(0, 100).map((d) => {
            const reason = whyNotShown(d);
            return (
              <li key={d.id}>
                <a
                  href={buildGmailMessageUrl(d.id)}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => void onOpen(d)}
                  data-testid={`mail-doc-${d.id}`}
                  className={`block rounded-2xl bg-white dark:bg-[#161922] border px-4 py-3 transition-colors ${
                    d.openedAtUtc
                      ? 'border-[#E4E7EF] dark:border-[#262B38] opacity-70'
                      : 'border-[#E4E7EF] dark:border-[#262B38] hover:border-[#94A3B8]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9] truncate">
                        {!d.openedAtUtc && <span className="inline-block w-2 h-2 rounded-full bg-[#2563EB] mr-1.5 align-middle" />}
                        {d.subject}
                      </p>
                      <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] truncate mt-0.5">
                        {d.from} · {new Date(d.receivedAtUtc).toLocaleDateString()}
                      </p>
                      {d.snippet && (
                        <p className="text-xs text-[#9CA3AF] dark:text-[#64748B] truncate mt-1">{d.snippet}</p>
                      )}
                      {reason && (
                        <p className="text-[11px] text-[#B45309] dark:text-[#FBBF24] mt-1">{reason}</p>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      {d.aiActionable && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#DCFCE7] text-[#166534] dark:bg-[#052E16] dark:text-[#86EFAC]">
                          actionable
                        </span>
                      )}
                      {d.aiCategory && d.aiCategory !== 'general' && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#EEF2FF] text-[#4338CA] dark:bg-[#1E1B4B] dark:text-[#A5B4FC]">
                          {d.aiCategory.replace('_', ' ')}
                        </span>
                      )}
                    </div>
                  </div>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
