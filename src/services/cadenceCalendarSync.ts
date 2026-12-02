import { isGoogleCalendarWritesEnabled } from '../lib/featureFlags';
import {
  buildSemesterSyncPlan,
  executeIdempotentSemesterSync,
  type CalendarSyncTransport,
  type CalendarSyncTransportError,
  type GoogleCalendarEventBody,
  type PlannedCalendarEventPayload,
  type SemesterSyncPreviewCounts,
  type SemesterSyncResult,
} from '../lib/semesterCalendar';
import { ensureCadenceCalendar } from './googleWorkspace';
import type {
  AcademicEvent,
  AcademicTerm,
  Course,
  DayOrderOverride,
  GymDay,
  TaskItem,
} from '../types/cadence';

export interface SemesterSyncPreviewSummary {
  totalItems: number;
  academicEventsCount: number;
  tasksCount: number;
  gymSeriesCount: number;
  classSeriesCount: number;
  dayOrderSwapCount: number;
  skippedSampleCount: number;
  skippedUnconfirmedLowConfidenceCount: number;
  writesEnabled: boolean;
  counts: SemesterSyncPreviewCounts;
}

export interface RunSemesterSyncOutput {
  blockedByFlag: boolean;
  preview: SemesterSyncPreviewSummary;
  plan: PlannedCalendarEventPayload[];
  result?: SemesterSyncResult;
  calendarId?: string;
}

/**
 * Compute a zero-network dry-run preview of everything Cadence would sync to its
 * dedicated secondary "Cadence" Google Calendar.
 */
export function buildSemesterSyncPreview(params: {
  academicEvents: AcademicEvent[];
  tasks: TaskItem[];
  gymDays: GymDay[];
  courses: Course[];
  dayOrderOverrides: DayOrderOverride[];
  term: AcademicTerm;
  includeClasses?: boolean;
  timeZone?: string;
}): { plan: PlannedCalendarEventPayload[]; preview: SemesterSyncPreviewSummary } {
  const { items, counts } = buildSemesterSyncPlan({
    academicEvents: params.academicEvents,
    tasks: params.tasks,
    gymDays: params.gymDays,
    courses: params.courses,
    dayOrderOverrides: params.dayOrderOverrides,
    term: params.term,
    includeClasses: params.includeClasses ?? false, // A5: default OFF
    timeZone: params.timeZone,
  });

  const skippedSampleCount =
    params.academicEvents.filter((e) => e.isSample).length +
    params.tasks.filter((t) => t.isSample).length +
    (params.includeClasses ? params.courses.filter((c) => c.isSample).length : 0);

  const skippedUnconfirmedLowConfidenceCount = params.academicEvents.filter(
    (e) => !e.isSample && e.confidence === 'low' && !e.confirmed
  ).length;

  const preview: SemesterSyncPreviewSummary = {
    totalItems: counts.totalOperations,
    academicEventsCount: counts.holidaysAndBreaks + counts.exams + counts.otherAcademicEvents,
    tasksCount: counts.deadlinesAndHomework,
    gymSeriesCount: counts.gymSeries,
    classSeriesCount: counts.classSeries,
    dayOrderSwapCount: counts.overrideClasses,
    skippedSampleCount,
    skippedUnconfirmedLowConfidenceCount,
    writesEnabled: isGoogleCalendarWritesEnabled(),
    counts,
  };

  return { plan: items, preview };
}

function makeTransportError(status: number, message: string): CalendarSyncTransportError {
  const err = new Error(message) as CalendarSyncTransportError;
  err.status = status;
  return err;
}

/**
 * Browser-direct Google Calendar transport implementing `CalendarSyncTransport`.
 * STRICTLY checks `isGoogleCalendarWritesEnabled()` before every mutating HTTP call.
 */
export function createGoogleCalendarSyncTransport(
  accessToken: string,
  calendarId: string,
  opts?: { allowWritesOverride?: boolean; fetchFn?: typeof fetch }
): CalendarSyncTransport {
  const fetchFn = opts?.fetchFn ?? fetch;

  const assertWritesAllowed = () => {
    const allowed = opts?.allowWritesOverride ?? isGoogleCalendarWritesEnabled();
    if (!allowed) {
      throw new Error(
        'Google Calendar writes are disabled by feature flag (googleCalendarWritesEnabled = false).'
      );
    }
  };

  const callGoogle = async (
    url: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body?: GoogleCalendarEventBody
  ): Promise<{ id?: string }> => {
    assertWritesAllowed();
    const res = await fetchFn(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => res.statusText);
      throw makeTransportError(res.status, `Google Calendar sync failed (${res.status}): ${txt.slice(0, 160)}`);
    }
    if (res.status === 204) return {};
    return (await res.json().catch(() => ({}))) as { id?: string };
  };

  return {
    async insertEvent(body) {
      const res = await callGoogle(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
        'POST',
        body
      );
      return { id: res.id || body.id };
    },
    async updateEvent(eventId, body) {
      const res = await callGoogle(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
        'PUT',
        body
      );
      return { id: res.id || eventId };
    },
    async deleteEvent(eventId) {
      await callGoogle(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
        'DELETE'
      );
    },
  };
}

/**
 * M2 Orchestrator: runs idempotent semester calendar sync ONLY when
 * `googleCalendarWritesEnabled` is ON (or explicitly overridden in unit tests with a mocked transport).
 */
export async function runSemesterCalendarSync(params: {
  accessToken?: string | null;
  existingCalendarId?: string;
  academicEvents: AcademicEvent[];
  tasks: TaskItem[];
  gymDays: GymDay[];
  courses: Course[];
  dayOrderOverrides: DayOrderOverride[];
  term: AcademicTerm;
  includeClasses?: boolean;
  obsoleteEventIds?: string[];
  timeZone?: string;
  /** Test-only injection for mocked client unit tests */
  transportOverride?: CalendarSyncTransport;
  /** Test-only override for verifying write path without enabling live writes */
  allowWritesOverride?: boolean;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<RunSemesterSyncOutput> {
  const { plan, preview } = buildSemesterSyncPreview({
    academicEvents: params.academicEvents,
    tasks: params.tasks,
    gymDays: params.gymDays,
    courses: params.courses,
    dayOrderOverrides: params.dayOrderOverrides,
    term: params.term,
    includeClasses: params.includeClasses ?? false,
    timeZone: params.timeZone,
  });

  const writesAllowed = params.allowWritesOverride ?? isGoogleCalendarWritesEnabled();
  if (!writesAllowed) {
    return {
      blockedByFlag: true,
      preview: { ...preview, writesEnabled: false },
      plan,
    };
  }

  let calendarId = params.existingCalendarId || 'cadence_mock_cal';
  let transport: CalendarSyncTransport;

  if (params.transportOverride) {
    transport = params.transportOverride;
  } else {
    if (!params.accessToken) {
      throw new Error('Connect Google first to sync with your Cadence calendar.');
    }
    calendarId = await ensureCadenceCalendar(
      params.accessToken,
      params.existingCalendarId,
      params.timeZone
    );
    transport = createGoogleCalendarSyncTransport(params.accessToken, calendarId, {
      allowWritesOverride: writesAllowed,
    });
  }

  const result = await executeIdempotentSemesterSync({
    plannedItems: plan,
    obsoleteEventIds: params.obsoleteEventIds ?? [],
    transport,
    sleepFn: params.sleepFn,
  });

  return {
    blockedByFlag: false,
    preview: { ...preview, writesEnabled: true },
    plan,
    result,
    calendarId,
  };
}
