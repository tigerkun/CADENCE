import React, { useEffect, useMemo, useState } from 'react';
import { Gauge } from 'lucide-react';
import { useCadence } from '../services/store';
import {
  FIRESTORE_SPARK_READS_PER_DAY,
  FIRESTORE_SPARK_WRITES_PER_DAY,
  USAGE_WARN_RATIO,
} from '../lib/mailSyncExtras';

/** B4a: Settings usage meters — estimated Firestore usage + AI calls vs cap. */

const Meter: React.FC<{ label: string; used: number; cap: number; testId: string }> = ({
  label,
  used,
  cap,
  testId,
}) => {
  const ratio = cap > 0 ? used / cap : 0;
  const warn = ratio >= USAGE_WARN_RATIO;
  return (
    <div data-testid={testId}>
      <div className="flex justify-between text-[11px] text-[#6B7280] dark:text-[#94A3B8] mb-1">
        <span>{label}</span>
        <span className={warn ? 'text-[#B45309] dark:text-[#FBBF24] font-semibold' : ''}>
          {used.toLocaleString()} / {cap.toLocaleString()}
          {warn ? ' · nearing cap' : ''}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-[#E4E7EF] dark:bg-[#262B38] overflow-hidden">
        <div
          className={`cadence-bar-fill h-full transition-all ${warn ? 'bg-[#D97706]' : 'bg-[#2563EB]'}`}
          style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }}
        />
      </div>
    </div>
  );
};

export const SyncUsageCard: React.FC = () => {
  const { syncStateDoc, mailDocs, user, getServerAuthHeaders } = useCadence();
  const [ai, setAi] = useState<{ usedToday: number; dailyCap: number } | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void (async () => {
      try {
        const headers = await getServerAuthHeaders();
        const res = await fetch('/api/ai/status', { headers });
        if (res.ok && !cancelled) {
          const data = (await res.json()) as { usedToday?: number; dailyCap?: number };
          setAi({
            usedToday: data.usedToday ?? 0,
            dailyCap: data.dailyCap ?? 150,
          });
        }
      } catch {
        // Offline — meters show Firestore estimate only.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, getServerAuthHeaders]);

  const usage = syncStateDoc?.usage;
  const fsReads = usage?.reads ?? 0;
  const fsWrites = usage?.writes ?? 0;

  // "AI queue: N pending" — whitelisted docs still awaiting AI classification.
  const aiQueuePending = useMemo(
    () =>
      mailDocs.filter(
        (d) =>
          !d.removedAtUtc &&
          d.whitelisted &&
          d.classification === 'rule' &&
          !d.aiClassifiedAtUtc
      ).length,
    [mailDocs]
  );

  return (
    <section
      data-testid="sync-usage-card"
      className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
    >
      <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
        <Gauge className="w-4 h-4" /> Sync &amp; AI Usage (today)
      </h2>
      <div className="space-y-3">
        <Meter
          label="Firestore reads (est.)"
          used={fsReads}
          cap={FIRESTORE_SPARK_READS_PER_DAY}
          testId="usage-fs-reads"
        />
        <Meter
          label="Firestore writes (est.)"
          used={fsWrites}
          cap={FIRESTORE_SPARK_WRITES_PER_DAY}
          testId="usage-fs-writes"
        />
        <Meter
          label="AI calls"
          used={ai?.usedToday ?? 0}
          cap={ai?.dailyCap ?? 150}
          testId="usage-ai-calls"
        />
        <p className="text-[11px] text-[#9CA3AF] dark:text-[#64748B]" data-testid="usage-ai-queue">
          AI queue: {aiQueuePending} pending{usage ? ` · Firestore est. for ${usage.date}` : ''}
        </p>
        <p className="text-[10px] text-[#9CA3AF] dark:text-[#64748B]">
          Estimates count document operations in the sync path; Spark plan limits ~50k reads / 20k writes per day.
          Auto background classification is capped at 40% of the AI daily cap; manual Sync now and voice features keep the rest.
        </p>
      </div>
    </section>
  );
};
