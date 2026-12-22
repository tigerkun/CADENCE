import React, { useMemo, useState, useEffect } from 'react';
import { useListWindow } from '../lib/useListWindow';
import { Mail, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { useCadence } from '../services/store';
import {
  deleteMailDocsByIds,
  markMailOpened,
  pruneOldDocs,
  readMailDocsForScan,
} from '../services/syncFirestore';
import { buildGmailMessageUrl } from '../lib/emailDigest';
import { aggregateMailSkipReasons, looksLikeOtpDoc } from '../lib/mailSyncExtras';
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
  const {
    mailDocs,
    classroomPostDocs,
    user,
    profile,
    syncStateDoc,
    fullSyncRunning,
    boundedSyncProgress,
    cancelBoundedSync,
    syncNow,
    refreshBoundedSyncData,
    hasGoogleToken,
    signInWithGoogle,
    signInWithGoogleRedirect,
    googleRedirectFallback,
    isStandalonePwa,
    googleAuthError,
  } = useCadence();
  const [filter, setFilter] = useState<Filter>('all');
  const [otpScan, setOtpScan] = useState<{ scanning: boolean; count: number | null; confirmed: boolean }>({
    scanning: false,
    count: null,
    confirmed: false,
  });
  const [excludedOpen, setExcludedOpen] = useState(false);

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

  const mailWindow = useListWindow(filtered, { initial: 6, step: 6 });
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [compactMail, setCompactMail] = useState(false);

  // Reset the window (and collapse any open row) when the filter changes.
  useEffect(() => {
    mailWindow.reset();
    setExpandedId(null);
  }, [filter]);

  const gmailCursor = syncStateDoc?.cursors?.['gmail'];
  const classroomCursor = syncStateDoc?.cursors?.['classroom'];
  const lastSync = gmailCursor?.lastSyncCompletedAtUtc;
  const gmailStats = gmailCursor?.lastRunStats;
  const classroomStats = classroomCursor?.lastRunStats;
  const backfillIncomplete = Boolean(gmailCursor?.pageToken || gmailCursor?.backfillComplete === false);

  const coverage = useMemo(() => {
    const total = mailDocs.length;
    const whitelisted = mailDocs.filter((d) => d.whitelisted).length;
    const actionable = mailDocs.filter((d) => d.aiActionable).length;
    const skipped = total - whitelisted;
    return { total, whitelisted, actionable, skipped };
  }, [mailDocs]);

  const skipReasons = useMemo(() => aggregateMailSkipReasons(mailDocs), [mailDocs]);

  // Per-course stored counts for the Coverage Report.
  const storedByCourse = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of classroomPostDocs) {
      if (p.removedAtUtc) continue;
      m.set(p.courseId, (m.get(p.courseId) ?? 0) + 1);
    }
    return m;
  }, [classroomPostDocs]);

  const excludedCourses = classroomStats?.excludedCourses ?? [];

  // Classroom courses seen: every course courses.list returned last run,
  // grouped by state. Selection flags come from the stored profile.
  const coursesSeen = classroomStats?.coursesSeen ?? [];
  const coursesSeenByState = useMemo(() => {
    const groups = new Map<string, typeof coursesSeen>();
    for (const c of coursesSeen) {
      const arr = groups.get(c.state) ?? [];
      arr.push(c);
      groups.set(c.state, arr);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [coursesSeen]);
  const selectedCourseIds = useMemo(
    () => new Set(profile?.selectedClassroomCourseIds ?? []),
    [profile?.selectedClassroomCourseIds]
  );

  // Run status for the Coverage Report: a source is incomplete while its
  // backfill has no finished cursor, a resumable pageToken, or a lastError.
  const gmailIncomplete =
    gmailCursor?.backfillComplete === false || Boolean(gmailCursor?.pageToken) || Boolean(gmailCursor?.lastError);
  const classroomIncomplete =
    classroomCursor?.backfillComplete === false || Boolean(classroomCursor?.pageToken) || Boolean(classroomCursor?.lastError);
  const anySyncError = Boolean(gmailCursor?.lastError || classroomCursor?.lastError);
  const showReconnect = !hasGoogleToken || anySyncError;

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

  const scanOtp = async () => {
    if (!user || otpScan.scanning) return;
    setOtpScan({ scanning: true, count: null, confirmed: false });
    try {
      const docs = await readMailDocsForScan(user.uid, 500);
      setOtpScan({ scanning: false, count: docs.filter(looksLikeOtpDoc).length, confirmed: false });
    } catch {
      setOtpScan({ scanning: false, count: null, confirmed: false });
    }
  };

  const deleteOtp = async () => {
    if (!user || otpScan.count === null) return;
    const docs = await readMailDocsForScan(user.uid, 500);
    const ids = docs.filter(looksLikeOtpDoc).map((d) => d.id);
    await deleteMailDocsByIds(user.uid, ids);
    setOtpScan({ scanning: false, count: null, confirmed: false });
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
            {showReconnect && (
              <button
                type="button"
                data-testid="reconnect-google-btn"
                onClick={() => void signInWithGoogle()}
                className="min-h-[44px] px-3.5 rounded-xl bg-[#B45309] text-white text-xs font-medium"
                title="Google access token missing or expired — reconnect to resume sync"
              >
                Reconnect Google
              </button>
            )}
            {(googleRedirectFallback || isStandalonePwa) && (
              <>
                <button
                  type="button"
                  data-testid="popup-signin-btn"
                  onClick={() => void signInWithGoogle()}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium"
                >
                  Try popup sign-in
                </button>
                <button
                  type="button"
                  data-testid="redirect-signin-btn"
                  onClick={() => void signInWithGoogleRedirect()}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium"
                >
                  Try redirect sign-in
                </button>
              </>
            )}
            {fullSyncRunning ? (
              <button
                type="button"
                data-testid="cancel-bounded-sync-btn"
                onClick={cancelBoundedSync}
                className="min-h-[44px] px-3.5 rounded-xl border border-[#FCA5A5] text-xs font-medium text-[#B91C1C] dark:text-[#FCA5A5]"
              >
                Cancel sync
              </button>
            ) : backfillIncomplete ? (
              <button
                type="button"
                data-testid="resume-bounded-sync-btn"
                onClick={() => void syncNow()}
                className="min-h-[44px] px-3.5 rounded-xl bg-[#111827] text-white dark:bg-white dark:text-[#111827] text-xs font-medium"
              >
                Sync now
              </button>
            ) : (
              <button
                type="button"
                data-testid="run-bounded-sync-btn"
                disabled={fullSyncRunning}
                onClick={() => void syncNow()}
                className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Sync now
              </button>
            )}
            <button
              type="button"
              onClick={() => void runRetention()}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium"
              title={`Delete synced mail older than ${RETENTION_DAYS} days`}
            >
              Prune &gt;{RETENTION_DAYS}d
            </button>
          </div>
        </div>

        {fullSyncRunning && boundedSyncProgress && (
          <div className="mt-3" data-testid="sync-progress">
            <div className="flex justify-between text-[11px] text-[#6B7280] dark:text-[#94A3B8] mb-1">
              <span>
                {boundedSyncProgress.source === 'gmail' ? 'Gmail' : 'Classroom'} · {boundedSyncProgress.phase}
              </span>
              <span>
                {boundedSyncProgress.processed} found · {boundedSyncProgress.written} stored
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[#E4E7EF] dark:bg-[#262B38] overflow-hidden">
              <div
                className="h-full cadence-accent-bg transition-all"
                style={{
                  width: gmailStats?.gmailEstimate
                    ? `${Math.min(100, Math.round((boundedSyncProgress.processed / gmailStats.gmailEstimate) * 100))}%`
                    : '35%',
                }}
              />
            </div>
          </div>
        )}

        <div className="flex gap-2 mt-3">
          {(['all', 'unread', 'actionable', 'skipped'] as Filter[]).map((f) => (
            <button
              key={f}
              type="button"
              data-testid={`mail-filter-${f}`}
              onClick={() => setFilter(f)}
              className={`min-h-[44px] min-w-[44px] px-3 rounded-lg text-xs font-medium capitalize inline-flex items-center ${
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

      {/* OTP / security-code cleanup (one-time, confirm-gated) */}
      <div className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] flex items-center gap-2">
            <ShieldAlert className="w-3.5 h-3.5" />
            OTP &amp; security-code mail is never stored by sync. Old docs synced before this rule can be removed here.
          </p>
          {otpScan.count === null ? (
            <button
              type="button"
              data-testid="otp-scan-btn"
              disabled={otpScan.scanning || !user}
              onClick={() => void scanOtp()}
              className="min-h-[44px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium disabled:opacity-50"
            >
              {otpScan.scanning ? 'Scanning…' : 'Check for OTP mail'}
            </button>
          ) : otpScan.confirmed ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="otp-delete-confirm"
                onClick={() => void deleteOtp()}
                className="min-h-[44px] px-3 rounded-lg bg-[#B91C1C] text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete {otpScan.count} OTP docs
              </button>
              <button
                type="button"
                onClick={() => setOtpScan({ scanning: false, count: null, confirmed: false })}
                className="min-h-[44px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-xs"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-[#B45309] dark:text-[#FBBF24]" data-testid="otp-scan-result">
                {otpScan.count === 0 ? 'No OTP-looking docs stored.' : `${otpScan.count} stored doc(s) look like OTP mail.`}
              </span>
              {otpScan.count > 0 && (
                <button
                  type="button"
                  data-testid="otp-delete-armed"
                  onClick={() => setOtpScan({ ...otpScan, confirmed: true })}
                  className="min-h-[44px] px-3 rounded-lg border border-[#FCA5A5] text-[#B91C1C] dark:text-[#FCA5A5] text-xs font-medium"
                >
                  Delete…
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Coverage Report: Gmail's own count vs stored, per-class, skip reasons */}
      {syncStateDoc && (
        <details
          data-testid="sync-coverage-report"
          className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-5 py-3 text-xs"
        >
          <summary className="cursor-pointer font-medium text-[#374151] dark:text-[#CBD5E1]">
            Coverage report
          </summary>
          <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-[#6B7280] dark:text-[#94A3B8]">
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Gmail messages in window (est.)</dt>
              <dd className="text-right font-mono">{gmailStats?.gmailEstimate ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Mail docs stored</dt>
              <dd className="text-right font-mono">{coverage.total}</dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Skipped: OTP / security codes</dt>
              <dd className="text-right font-mono" data-testid="coverage-skipped-otp">
                {gmailStats?.skippedOtp ?? 0}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Skipped: bulk / newsletter</dt>
              <dd className="text-right font-mono">{skipReasons.bulk + (gmailStats?.skippedBulk ?? 0)}</dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Skipped: not whitelisted</dt>
              <dd className="text-right font-mono">{skipReasons.nonWhitelist}</dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Metadata fetch failed</dt>
              <dd className="text-right font-mono" data-testid="coverage-meta-failed">
                {gmailStats?.metaFailed ?? 0}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Gmail run status</dt>
              <dd className="text-right font-mono" data-testid="coverage-gmail-status">
                {gmailCursor?.lastError
                  ? `incomplete: ${gmailCursor.lastError.slice(0, 80)}`
                  : gmailIncomplete
                    ? 'incomplete: backfill pending'
                    : 'complete'}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Classroom run status</dt>
              <dd className="text-right font-mono" data-testid="coverage-classroom-status">
                {classroomCursor?.lastError
                  ? `incomplete: ${classroomCursor.lastError.slice(0, 80)}`
                  : classroomIncomplete
                    ? 'incomplete: backfill pending'
                    : 'complete'}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Classroom posts fetched (last run)</dt>
              <dd className="text-right font-mono">{classroomStats?.fetched ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Classroom posts stored</dt>
              <dd className="text-right font-mono">{classroomPostDocs.filter((p) => !p.removedAtUtc).length}</dd>
            </div>
            <div className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
              <dt>Classes excluded from sync</dt>
              <dd className="text-right font-mono">
                <button
                  type="button"
                  data-testid="coverage-excluded-classes"
                  onClick={() => setExcludedOpen((v) => !v)}
                  className="underline decoration-dotted min-h-[44px] min-w-[44px] inline-flex items-center justify-center px-1"
                >
                  {excludedCourses.length}
                </button>
              </dd>
            </div>
            {Object.entries(classroomStats?.perCourseFetched ?? {}).map(([courseId, n]) => (
              <div key={courseId} className="flex justify-between gap-3 border-b border-[#F3F4F6] dark:border-[#1F2430] py-1">
                <dt className="font-mono truncate">class {courseId.slice(0, 10)}</dt>
                <dd className="text-right font-mono">
                  {n} fetched · {storedByCourse.get(courseId) ?? 0} stored
                </dd>
              </div>
            ))}
            {Object.entries(syncStateDoc.cursors)
              .filter(([key]) => key !== 'gmail' && key !== 'classroom')
              .map(([key, c]) => (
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
          {excludedOpen && excludedCourses.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[#6B7280] dark:text-[#94A3B8]" data-testid="coverage-excluded-list">
              {excludedCourses.map((c) => (
                <li key={c.id} className="font-mono">
                  {c.name} ({c.id})
                </li>
              ))}
            </ul>
          )}
          {coursesSeen.length > 0 && (
            <details className="mt-2" data-testid="courses-seen-section">
              <summary className="cursor-pointer text-[11px] font-medium text-[#4B5563] dark:text-[#94A3B8]">
                Classroom courses seen ({coursesSeen.length} total
                {coursesSeenByState.map(([st, list]) => ` · ${st} ${list.length}`).join('')})
              </summary>
              <div className="mt-1.5 space-y-2">
                {coursesSeenByState.map(([state, list]) => (
                  <div key={state}>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-[#9CA3AF] dark:text-[#64748B]">
                      {state} ({list.length})
                    </p>
                    <ul className="mt-0.5 space-y-0.5">
                      {list.map((c) => (
                        <li key={c.id} className="flex items-baseline justify-between gap-2 text-[11px]">
                          <span className="text-[#374151] dark:text-[#D1D5DB] truncate">
                            {c.name}
                            {c.section ? <span className="text-[#9CA3AF]"> · {c.section}</span> : null}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-[#9CA3AF] dark:text-[#64748B]">
                            {selectedCourseIds.has(c.id) ? 'selected' : state === 'ACTIVE' ? 'not selected' : '—'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                <p className="text-[10px] text-[#9CA3AF] dark:text-[#64748B]">
                  Selection:{' '}
                  {profile?.classroomSelectionSource === 'user'
                    ? 'set by you'
                    : profile?.classroomSelectionSource === 'migration'
                      ? 'migrated from old hidden-classes list'
                      : profile?.classroomSelectionSource === 'preselect'
                        ? 'automatic timetable preselect'
                        : 'unknown'}
                  {profile?.classroomSelectionUpdatedAtUtc
                    ? ` · ${new Date(profile.classroomSelectionUpdatedAtUtc).toLocaleString()}`
                    : ''}
                  {' '}· per-course tick history is not stored — only the last selection write.
                </p>
              </div>
            </details>
          )}
          <p className="mt-2 text-[11px] text-[#9CA3AF] dark:text-[#64748B]">
            State updated {new Date(syncStateDoc.updatedAtUtc).toLocaleString()} · owner {syncStateDoc.ownerId.slice(0, 8)}…
            {gmailCursor?.pageToken ? ' · backfill paused — resumable' : ''}
          </p>
          {showReconnect && (
            <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="coverage-reconnect-row">
              <span className="text-[11px] text-[#B45309] dark:text-[#FBBF24]">
                {hasGoogleToken ? 'Last sync hit an error — reconnect Google and sync again.' : 'Google access token missing — reconnect to sync.'}
              </span>
              <button
                type="button"
                data-testid="coverage-reconnect-btn"
                onClick={() => void signInWithGoogle()}
                className="min-h-[44px] px-3 rounded-lg bg-[#B45309] text-white text-[11px] font-medium"
              >
                Reconnect Google
              </button>
              {(googleRedirectFallback || isStandalonePwa) && (
                <>
                  <button
                    type="button"
                    data-testid="coverage-popup-signin-btn"
                    onClick={() => void signInWithGoogle()}
                    className="min-h-[44px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[11px] font-medium"
                  >
                    Try popup sign-in
                  </button>
                  <button
                    type="button"
                    data-testid="coverage-redirect-signin-btn"
                    onClick={() => void signInWithGoogleRedirect()}
                    className="min-h-[44px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[11px] font-medium"
                  >
                    Try redirect sign-in
                  </button>
                </>
              )}
              {googleAuthError && (
                <span className="text-[11px] text-[#B91C1C] dark:text-[#FCA5A5]" data-testid="google-auth-error">
                  {googleAuthError}
                </span>
              )}
            </div>
          )}
        </details>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-8 text-center text-xs text-[#6B7280] dark:text-[#94A3B8]">
          {mailDocs.length === 0
            ? 'No synced mail yet — tap "Sync now" after connecting Google.'
            : 'Nothing matches this filter.'}
        </div>
      ) : (<>
        <div className="flex items-center justify-between gap-2 mb-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-[#9CA3AF] dark:text-[#64748B]">
            {mailWindow.visible.length} synced
          </span>
          <button
            type="button"
            onClick={() => setCompactMail((c) => !c)}
            className="min-h-[44px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium"
            aria-label={compactMail ? 'Show email cards' : 'Show compact email list'}
          >
            {compactMail ? 'Cards' : 'Compact'}
          </button>
        </div>
        <ul className="space-y-2">
          {mailWindow.visible.map((d) => {
            const reason = whyNotShown(d);
            return (
              <li key={d.id} data-testid={`mail-doc-${d.id}`}>
                <div
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedId(expandedId === d.id ? null : d.id);
                  }}
                  className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-3 transition-colors hover:bg-[#F3F4F6] dark:hover:bg-[#161922]/50 cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    {compactMail ? (
                      <div className="min-w-0 flex flex-col gap-1">
                        <div className="flex items-center gap-1 text-xs">
                          {!d.openedAtUtc && <span className="inline-block w-2 h-2 rounded-full bg-[#2563EB]" />}
                          <span
                            className="font-medium text-[#111827] dark:text-[#F1F5F9] truncate"
                            title={d.subject}
                          >
                            {d.subject.length > 38 ? `${d.subject.slice(0, 38)}…` : d.subject}
                          </span>
                        </div>
                        <p className="text-[10px] text-[#6B7280] dark:text-[#94A3B8] truncate">
                          {d.from} · {new Date(d.receivedAtUtc).toLocaleDateString()}
                        </p>
                      </div>
                    ) : (
                      <div className="min-w-0 flex flex-col gap-0.5">
                        <div className="flex items-center gap-1">
                          {!d.openedAtUtc && <span className="inline-block w-2 h-2 rounded-full bg-[#2563EB]" />}
                          <span
                            className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9] truncate"
                            title={d.subject}
                          >
                            {d.subject.length > 38 ? `${d.subject.slice(0, 38)}…` : d.subject}
                          </span>
                        </div>
                        <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] truncate">
                          {d.from} · {new Date(d.receivedAtUtc).toLocaleDateString()}
                        </p>
                      </div>
                    )}
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="text-[10px] text-[#6B7280] dark:text-[#94A3B8]">
                        {expandedId === d.id ? '▲' : '▸'}
                      </span>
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
                  {expandedId === d.id && (
                    <div className="mt-2 pt-2 border-t border-[#E4E7EF] dark:border-[#262B38]">
                      {d.snippet && (
                        <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">{d.snippet}</p>
                      )}
                      {reason && (
                        <p className="text-[11px] text-[#B45309] dark:text-[#FBBF24] mt-1">{reason}</p>
                      )}
                      <a
                        href={buildGmailMessageUrl(d.id, user?.email ?? undefined)}
                        target="_blank"
                        rel="noreferrer"
                        className="min-h-[44px] inline-flex items-center text-[11px] font-medium text-[var(--cadence-accent-text)] hover:underline mt-1"
                      >
                        Open in Gmail
                      </a>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {mailWindow.hasMore ? (
          <button
            type="button"
            onClick={() => mailWindow.showMore()}
            className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)] w-full"
          >
            Show more
          </button>
        ) : mailWindow.shown > 6 ? (
          <button
            type="button"
            onClick={() => mailWindow.showLess()}
            className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)] w-full"
          >
            Show less
          </button>
        ) : null}
        </>
      )}
    </section>
  );
};
