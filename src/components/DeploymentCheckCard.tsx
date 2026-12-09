import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Globe, RefreshCw, ShieldCheck, XCircle, Zap } from 'lucide-react';
import type { DeploymentCheckResponse } from '../lib/deploymentCheck';
import { loadFirebaseRuntime } from '../services/firebaseLoader';
import { getFirebaseIdToken } from '../services/firebase';

const ENV_ROWS: Array<{
  key: keyof DeploymentCheckResponse['env'];
  label: string;
  missingHint: string;
}> = [
  {
    key: 'GEMINI_API_KEY',
    label: 'GEMINI_API_KEY',
    missingHint: 'Required for voice extraction, syllabus/email AI, and image parsing.',
  },
  {
    key: 'SHORTCUT_SECRET',
    label: 'SHORTCUT_SECRET',
    missingHint: 'Set a 16+ char secret to enable iOS Shortcuts health & quick-capture webhooks.',
  },
  {
    key: 'ALLOWED_USER_EMAIL',
    label: 'ALLOWED_USER_EMAIL',
    missingHint: 'Set your Google email so personal server routes only accept your account.',
  },
  {
    key: 'ALLOWED_USER_UID',
    label: 'ALLOWED_USER_UID',
    missingHint: 'Recommended: pin your Firebase Auth UID for extra personal-use locking.',
  },
  {
    key: 'AI_DAILY_CALL_CAP',
    label: 'AI_DAILY_CALL_CAP',
    missingHint: 'Optional override (defaults to 150 calls/day when unset).',
  },
];

interface TestAiAttempt {
  model: string;
  ok: boolean;
  httpStatus: number | null;
  error: string | null;
}

interface TestAiSkippedDead {
  model: string;
  markedAtUtc: string | null;
  reason: string;
}

interface TestAiRoleResult {
  role: string;
  model: string | null;
  ok: boolean;
  reason: string | null;
  attempts?: TestAiAttempt[];
  skippedDead?: TestAiSkippedDead[];
}

interface AvailableModelEntry {
  name: string;
  displayName: string | null;
  methods: string[];
  chainRoles: string[];
}

export const DeploymentCheckCard: React.FC = () => {
  const [data, setData] = useState<DeploymentCheckResponse | null>(null);
  const [clientFirestoreAvailable, setClientFirestoreAvailable] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testAiBusy, setTestAiBusy] = useState(false);
  const [testAiResults, setTestAiResults] = useState<TestAiRoleResult[] | null>(null);
  const [testAiError, setTestAiError] = useState<string | null>(null);
  const [availableModels, setAvailableModels] = useState<AvailableModelEntry[] | null>(null);
  const [availableModelsError, setAvailableModelsError] = useState<string | null>(null);

  const runTestAi = useCallback(async () => {
    setTestAiBusy(true);
    setTestAiError(null);
    setTestAiResults(null);
    try {
      const token = await getFirebaseIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/ai/test-models', { method: 'POST', headers });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        results?: TestAiRoleResult[];
      };
      if (!res.ok) {
        setTestAiError(json.error || `Test AI returned HTTP ${res.status}`);
        return;
      }
      setTestAiResults(json.results ?? []);
    } catch (err) {
      setTestAiError(err instanceof Error ? err.message : 'Test AI request failed.');
    } finally {
      setTestAiBusy(false);
    }
  }, []);

  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'unavailable';

  const inIframe = (() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  })();

  const runCheck = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      void loadFirebaseRuntime()
        .then(({ fb }) => setClientFirestoreAvailable(fb.isFirestoreAvailable))
        .catch(() => setClientFirestoreAvailable(false));
      const res = await fetch('/api/deployment-check', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`Deployment check returned HTTP ${res.status}`);
      }
      const json = (await res.json()) as DeploymentCheckResponse;
      setData(json);
      // Owner-auth ListModels metadata (not cap-counted; failure is non-fatal).
      try {
        const token = await getFirebaseIdToken();
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const mres = await fetch('/api/ai/models', { headers, cache: 'no-store' });
        if (mres.ok) {
          const mj = (await mres.json()) as { models?: AvailableModelEntry[] };
          setAvailableModels(mj.models ?? []);
          setAvailableModelsError(null);
        } else {
          setAvailableModels(null);
          setAvailableModelsError(`Model list returned HTTP ${mres.status}`);
        }
      } catch {
        setAvailableModels(null);
        setAvailableModelsError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach server deployment check.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  return (
    <section
      data-testid="deployment-check-card"
      className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <h2 className="text-sm font-semibold text-[#1C1917] dark:text-[#FAFAF9] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#0F766E] dark:text-[#5EEAD4] shrink-0" />
            <span>Deployment Check (Published-URL Readiness)</span>
          </h2>
          <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
            Checks server environment setup and Firestore reachability without revealing any secret values.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void runCheck()}
          disabled={loading}
          data-testid="deployment-check-refresh-btn"
          className="min-h-[44px] px-3 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] text-xs font-medium text-[#1C1917] dark:text-[#FAFAF9] hover:bg-[#ECE9E2] dark:hover:bg-[#292524] inline-flex items-center gap-1.5 shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Recheck</span>
        </button>
      </div>

      {/* Runtime Origin & Iframe Check */}
      <div className="rounded-xl bg-[#F5F3EE] dark:bg-[#131110] border border-[#E5E1D8] dark:border-[#2E2A25] p-3 space-y-1.5 text-xs">
        <div className="flex items-start gap-2">
          <Globe className="w-4 h-4 text-[#0F766E] dark:text-[#5EEAD4] shrink-0 mt-0.5" />
          <div className="min-w-0 space-y-1">
            <div className="text-[#1C1917] dark:text-[#FAFAF9] break-all">
              <span className="font-semibold">Current origin:</span>{' '}
              <span className="font-mono" data-testid="deployment-check-origin">
                {origin}
              </span>
            </div>
            <div className="text-[#57534E] dark:text-[#A8A29E]" data-testid="deployment-check-iframe">
              <span className="font-semibold">Frame context:</span>{' '}
              {inIframe ? 'Running inside an iframe (preview).' : 'Top-level window (published / installed app).'}
            </div>
            <p className="text-[#57534E] dark:text-[#A8A29E]">
              Note: Google sign-in and OAuth popups/redirects should always be tested directly on the published URL, not only inside the preview iframe.
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-[#FEE2E2] dark:bg-[#450A0A] border border-[#B91C1C]/30 p-3 text-xs text-[#B91C1C] dark:text-[#F87171]">
          {error}
        </div>
      )}

      {/* Server Environment Booleans + Firestore Probe */}
      {clientFirestoreAvailable !== null && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] px-3 py-2.5 text-xs">
          <div className="min-w-0">
            <div className="font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
              Firestore (client) available
            </div>
            <div className="text-[#78716C] dark:text-[#A8A29E]">
              {clientFirestoreAvailable
                ? 'Client Firebase SDK configured for Firestore sync.'
                : 'Client Firestore disabled (missing Firebase projectId/config).'}
            </div>
          </div>
          <span
            data-testid="deployment-client-firestore-status"
            className={`inline-flex items-center gap-1 font-semibold shrink-0 ${
              clientFirestoreAvailable
                ? 'text-[#15803D] dark:text-[#34D399]'
                : 'text-[#B91C1C] dark:text-[#F87171]'
            }`}
          >
            {clientFirestoreAvailable ? (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>Yes</span>
              </>
            ) : (
              <>
                <XCircle className="w-4 h-4" />
                <span>No</span>
              </>
            )}
          </span>
        </div>
      )}

      {data && (
        <div className="space-y-2" data-testid="deployment-check-results">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] px-3 py-2.5 text-xs">
            <div className="min-w-0">
              <div className="font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                Firestore (server reachability)
              </div>
              <div className="text-[#78716C] dark:text-[#A8A29E]">{data.firestore.summary}</div>
            </div>
            <span
              data-testid="deployment-firestore-status"
              className={`inline-flex items-center gap-1 font-semibold shrink-0 ${
                data.firestore.reachable
                  ? 'text-[#15803D] dark:text-[#34D399]'
                  : 'text-[#B91C1C] dark:text-[#F87171]'
              }`}
            >
              {data.firestore.reachable ? (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Reachable</span>
                </>
              ) : (
                <>
                  <XCircle className="w-4 h-4" />
                  <span>Unreachable</span>
                </>
              )}
            </span>
          </div>

          <div className="divide-y divide-[#E5E1D8] dark:divide-[#2E2A25] rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] overflow-hidden">
            {ENV_ROWS.map((row) => {
              const isSet = data.env[row.key];
              return (
                <div
                  key={row.key}
                  data-testid={`deployment-env-${row.key}`}
                  className="px-3 py-2.5 flex items-start justify-between gap-3 text-xs bg-white dark:bg-[#1C1917]"
                >
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                      {row.label}
                    </div>
                    {!isSet && (
                      <div className="text-[#78716C] dark:text-[#A8A29E] mt-0.5">
                        {row.missingHint}
                      </div>
                    )}
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 font-semibold shrink-0 ${
                      isSet
                        ? 'text-[#15803D] dark:text-[#34D399]'
                        : 'text-[#B45309] dark:text-[#FBBF24]'
                    }`}
                  >
                    {isSet ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Set</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Not set</span>
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Gemini model chains + Test AI probe */}
          {data.models && (
            <div
              data-testid="deployment-model-chains"
              className="rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] p-3.5 space-y-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                  Gemini model chains
                </span>
                <button
                  type="button"
                  onClick={() => void runTestAi()}
                  disabled={testAiBusy}
                  data-testid="deployment-test-ai-btn"
                  className="min-h-[44px] px-3 rounded-xl bg-[#0F766E] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Zap className={`w-3.5 h-3.5 ${testAiBusy ? 'animate-pulse' : ''}`} />
                  <span>{testAiBusy ? 'Testing…' : 'Test AI'}</span>
                </button>
              </div>
              <div className="space-y-1 text-[11px]">
                {(['text', 'vision', 'transcribe'] as const).map((role) => (
                  <div key={role} className="flex items-start justify-between gap-2">
                    <span className="text-[#78716C] dark:text-[#A8A29E] w-20 shrink-0">{role}</span>
                    <span className="font-mono text-[#1C1917] dark:text-[#FAFAF9] break-all text-right">
                      {(data.models[role] ?? []).join(' → ')}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-[#78716C] dark:text-[#A8A29E]">
                Test AI makes one tiny call per role and counts as 1 daily AI call (max once per 15s).
              </p>
              {testAiError && (
                <div className="rounded-lg bg-[#FEE2E2] dark:bg-[#450A0A] border border-[#B91C1C]/30 p-2.5 text-[#B91C1C] dark:text-[#F87171]">
                  {testAiError}
                </div>
              )}
              {testAiResults && (
                <div
                  data-testid="deployment-test-ai-results"
                  className="divide-y divide-[#E5E1D8] dark:divide-[#2E2A25] rounded-lg border border-[#E5E1D8] dark:border-[#2E2A25] overflow-hidden"
                >
                  {testAiResults.map((r) => (
                    <div key={r.role} className="px-2.5 py-2 bg-white dark:bg-[#1C1917]">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-[#1C1917] dark:text-[#FAFAF9] capitalize">
                            {r.role}
                            {r.model && (
                              <span className="font-mono font-normal text-[#78716C] dark:text-[#A8A29E]">
                                {' '}· {r.model}
                              </span>
                            )}
                          </div>
                          {!r.ok && r.reason && (
                            <div className="text-[#B91C1C] dark:text-[#F87171] break-words">{r.reason}</div>
                          )}
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 font-semibold shrink-0 ${
                            r.ok
                              ? 'text-[#15803D] dark:text-[#34D399]'
                              : 'text-[#B91C1C] dark:text-[#F87171]'
                          }`}
                        >
                          {r.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                          <span>{r.ok ? 'OK' : 'Failed'}</span>
                        </span>
                      </div>
                      {(r.skippedDead ?? []).map((s) => (
                        <div
                          key={`skip-${s.model}`}
                          className="mt-1 text-[11px] text-[#78716C] dark:text-[#A8A29E] break-words"
                        >
                          skipped: {s.model} — marked dead earlier in this process
                          {s.markedAtUtc ? ` at ${s.markedAtUtc}` : ''} because {s.reason}
                        </div>
                      ))}
                      {(r.attempts ?? [])
                        .filter((a) => !a.ok)
                        .map((a) => (
                          <div
                            key={`att-${a.model}`}
                            className="mt-1 text-[11px] font-mono text-[#78716C] dark:text-[#A8A29E] break-words"
                          >
                            {a.model}
                            {a.httpStatus != null ? ` · HTTP ${a.httpStatus}` : ''}
                            {a.error ? ` — ${a.error}` : ''}
                          </div>
                        ))}
                    </div>
                  ))}
                </div>
              )}

              {/* Models visible to this API key (ListModels metadata, owner-auth) */}
              {(availableModels !== null || availableModelsError) && (
                <div
                  data-testid="deployment-available-models"
                  className="rounded-lg border border-[#E5E1D8] dark:border-[#2E2A25] p-2.5 space-y-1.5"
                >
                  <div className="text-[11px] font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                    Models available to this key{availableModels ? ` (${availableModels.length})` : ''}
                  </div>
                  {availableModelsError && (
                    <div className="text-[11px] text-[#B45309] dark:text-[#FBBF24]">{availableModelsError}</div>
                  )}
                  {availableModels && (
                    <div className="max-h-48 overflow-y-auto divide-y divide-[#E5E1D8] dark:divide-[#2E2A25]">
                      {availableModels.map((m) => (
                        <div key={m.name} className="py-1 flex items-start justify-between gap-2 text-[11px]">
                          <div className="min-w-0">
                            <span className="font-mono text-[#1C1917] dark:text-[#FAFAF9]">{m.name}</span>
                            {m.displayName && m.displayName !== m.name && (
                              <span className="text-[#78716C] dark:text-[#A8A29E]"> · {m.displayName}</span>
                            )}
                            <div className="text-[#78716C] dark:text-[#A8A29E] break-all">
                              {(m.methods ?? []).join(', ') || 'no generation methods'}
                            </div>
                          </div>
                          {m.chainRoles.length > 0 && (
                            <span className="shrink-0 font-semibold text-[#0F766E] dark:text-[#5EEAD4]">
                              {m.chainRoles.join('+')}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* S7-lite: Background Alerts Health Section */}
          {data.backgroundAlerts && (
            <div
              data-testid="deployment-bg-alerts-health"
              className="rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] p-3.5 space-y-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                  Background Alerts Health (S7-lite · Reminders Only)
                </span>
                <span
                  data-testid="deployment-scheduler-status"
                  className={`font-semibold ${
                    data.backgroundAlerts.schedulerAppearsActive
                      ? 'text-[#15803D] dark:text-[#34D399]'
                      : 'text-[#78716C] dark:text-[#A8A29E]'
                  }`}
                >
                  {data.backgroundAlerts.schedulerAppearsActive
                    ? 'Cron active (<20m)'
                    : 'Cron idle / unconfigured'}
                </span>
              </div>

              {/* Explicit Production Firestore Auth Status & Clear Error Banner (never silent) */}
              <div
                data-testid="deployment-cron-firestore-auth"
                className={`rounded-lg border p-2.5 text-[11px] space-y-1 ${
                  data.backgroundAlerts.alertStoreReachable
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/50 text-emerald-900 dark:text-emerald-200'
                    : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60 text-rose-900 dark:text-rose-200'
                }`}
              >
                <div className="font-semibold flex items-center justify-between gap-2">
                  <span>Cron Firestore Auth ({data.backgroundAlerts.firestoreAuthMode})</span>
                  <span>
                    {data.backgroundAlerts.alertStoreReachable ? 'Ready' : 'Credentials Missing / Error'}
                  </span>
                </div>
                <div>{data.backgroundAlerts.firestoreAuthSummary}</div>
                {data.backgroundAlerts.firestoreAuthError && (
                  <div data-testid="deployment-cron-auth-error" className="font-medium pt-0.5">
                    Error: {data.backgroundAlerts.firestoreAuthError} — See{' '}
                    <code>docs/BACKGROUND_ALERTS_SETUP.md</code> for fix steps.
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="text-[#78716C] dark:text-[#A8A29E]">BACKGROUND_ALERTS</span>
                  <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                    {data.backgroundAlerts.envBackgroundAlertsOn ? 'ON' : 'OFF'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#78716C] dark:text-[#A8A29E]">CRON_SECRET</span>
                  <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                    {data.backgroundAlerts.envCronSecretSet ? 'Set' : 'Not set'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#78716C] dark:text-[#A8A29E]">VAPID Web Push</span>
                  <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                    {data.backgroundAlerts.vapidConfigured ? 'Configured' : 'Not set'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#78716C] dark:text-[#A8A29E]">In-app master switch</span>
                  <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                    {data.backgroundAlerts.userKillSwitchEnabled ? 'ON' : 'OFF'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#78716C] dark:text-[#A8A29E]">Pushes today</span>
                  <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                    {data.backgroundAlerts.pushesSentToday} / {data.backgroundAlerts.dailyPushCap}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#78716C] dark:text-[#A8A29E]">Subscribed devices</span>
                  <span className="font-mono font-semibold text-[#1C1917] dark:text-[#FAFAF9]">
                    {data.backgroundAlerts.activeSubscriptionCount}
                  </span>
                </div>
              </div>

              <div className="text-[11px] text-[#78716C] dark:text-[#A8A29E] space-y-0.5 pt-1 border-t border-[#E5E1D8] dark:border-[#2E2A25]">
                <div>
                  Last tick:{' '}
                  <span className="font-mono">{data.backgroundAlerts.lastTickAtUtc || 'never'}</span>{' '}
                  · 48h plan synced:{' '}
                  <span className="font-mono">
                    {data.backgroundAlerts.lastPlanGeneratedAtUtc || 'never'}
                  </span>
                  {data.backgroundAlerts.userKillSwitchEnabled &&
                    data.backgroundAlerts.reminderPlanStale && (
                      <span className="text-amber-600 dark:text-amber-400 font-medium">
                        {' '}
                        (stale — open Cadence to refresh)
                      </span>
                    )}
                </div>
                {data.backgroundAlerts.lastError && (
                  <div className="text-[#B91C1C] dark:text-[#F87171]">
                    Last error: {data.backgroundAlerts.lastError}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Short Publish Checklist */}
      <div
        data-testid="publish-checklist-card"
        className="rounded-xl bg-[#F0FDFA] dark:bg-[#134E4A]/40 border border-[#0F766E]/25 p-3.5 space-y-1.5 text-xs"
      >
        <div className="font-semibold text-[#134E4A] dark:text-[#BFDBFE]">
          Publish checklist (iPhone &amp; published URL)
        </div>
        <ol className="list-decimal list-inside space-y-1 text-[#134E4A] dark:text-[#DBEAFE]">
          <li>Add the published URL domain to Firebase Authentication → Authorized domains.</li>
          <li>Set server secrets (GEMINI_API_KEY, SHORTCUT_SECRET, ALLOWED_USER_EMAIL, ALLOWED_USER_UID, AI_DAILY_CALL_CAP).</li>
          <li>For optional S7-lite background reminders (no Google Cloud Console needed), follow <code>docs/BACKGROUND_ALERTS_SETUP.md</code>.</li>
          <li>After publishing any update, tap Reload on the update banner (or reopen the installed iPhone app).</li>
        </ol>
      </div>
    </section>
  );
};

export default DeploymentCheckCard;
