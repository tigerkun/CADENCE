import { convertClassroomDueDate, DEFAULT_TIMEZONE, localWallClockToUtcIso } from '../lib/dates';
import { isGoogleCalendarWritesEnabled } from '../lib/featureFlags';
import { normalizeGoogleCalendarEvent } from '../lib/semesterCalendar';
import {
  SCHEMA_VERSION,
  type ClassroomSubmissionState,
  type CollegeEmailDigestItem,
  type GoogleCalendarEvent,
  type TaskItem,
} from '../types/cadence';

/**
 * S3 + Efficiency #3: Browser-Direct Google Workspace API Calls.
 * - Google OAuth Bearer tokens stay strictly in browser memory (NEVER localStorage/server logs).
 * - TTL caching: Primary Calendar 5 min, Classroom 15 min, minimal `fields=` projections, parallel fetches.
 * - Gmail: headers-only unless user clicks a whitelisted message; body discarded immediately after extraction.
 * - ALL write calls strictly gated by `isGoogleCalendarWritesEnabled()` (OFF by default).
 */

export const GOOGLE_CALENDAR_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const GOOGLE_CLASSROOM_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

const readCache = new Map<string, CacheEntry<unknown>>();

export function clearGoogleReadCache(): void {
  readCache.clear();
}

function getCached<T>(key: string, nowMs = Date.now()): T | null {
  const hit = readCache.get(key);
  if (!hit) return null;
  if (nowMs >= hit.expiresAtMs) {
    readCache.delete(key);
    return null;
  }
  return hit.value as T;
}

function setCached<T>(key: string, value: T, ttlMs: number, nowMs = Date.now()): void {
  readCache.set(key, { value, expiresAtMs: nowMs + ttlMs });
}

export class WorkspaceAuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class WorkspaceWriteFlagError extends Error {
  constructor(
    message = 'Google Calendar writes are disabled (feature flag googleCalendarWritesEnabled is OFF).'
  ) {
    super(message);
    this.name = 'WorkspaceWriteFlagError';
  }
}

function assertGoogleWritesEnabled(): void {
  if (!isGoogleCalendarWritesEnabled()) {
    throw new WorkspaceWriteFlagError();
  }
}

async function gFetch<T>(
  url: string,
  accessToken: string,
  init?: RequestInit,
  fetchFn: typeof fetch = fetch
): Promise<T> {
  const res = await fetchFn(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (res.status === 401 || res.status === 403) {
    throw new WorkspaceAuthError(
      res.status === 401
        ? 'Google session expired. Tap Reconnect Google to refresh.'
        : 'Permission denied by Google API or workspace admin.',
      res.status
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Google API error (${res.status}): ${errText.slice(0, 200)}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ---------------- Primary Calendar Read (calendar.events.readonly, 5-min TTL + minimal fields) ----------------
export async function fetchPrimaryCalendarRange(
  accessToken: string,
  params: {
    rangeStartLocal: string;
    rangeEndLocal: string;
    timeZone?: string;
    forceRefresh?: boolean;
    nowMs?: number;
    fetchFn?: typeof fetch;
  }
): Promise<GoogleCalendarEvent[]> {
  const tz = params.timeZone ?? DEFAULT_TIMEZONE;
  const nowMs = params.nowMs ?? Date.now();
  const cacheKey = `gcal:${params.rangeStartLocal}:${params.rangeEndLocal}:${tz}`;

  if (!params.forceRefresh) {
    const cached = getCached<GoogleCalendarEvent[]>(cacheKey, nowMs);
    if (cached) return cached;
  }

  const timeMin = localWallClockToUtcIso(params.rangeStartLocal, '00:00', tz);
  const timeMax = localWallClockToUtcIso(params.rangeEndLocal, '23:59', tz);
  const query = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    timeMin,
    timeMax,
    maxResults: '250',
    fields: 'items(id,summary,location,htmlLink,start,end)',
  });

  const data = await gFetch<{
    items?: Array<{
      id: string;
      summary?: string;
      location?: string;
      htmlLink?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    }>;
  }>(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?${query.toString()}`,
    accessToken,
    undefined,
    params.fetchFn ?? fetch
  );

  const normalized = (data.items ?? [])
    .map((ev) => normalizeGoogleCalendarEvent(ev, tz))
    .filter((ev): ev is GoogleCalendarEvent => ev !== null);

  setCached(cacheKey, normalized, GOOGLE_CALENDAR_CACHE_TTL_MS, nowMs);
  return normalized;
}

export async function fetchPrimaryCalendarEvents(
  accessToken: string,
  daysAhead = 30,
  timeZone: string = DEFAULT_TIMEZONE,
  opts?: { forceRefresh?: boolean; nowMs?: number; fetchFn?: typeof fetch }
): Promise<GoogleCalendarEvent[]> {
  const nowMs = opts?.nowMs ?? Date.now();
  const cacheKey = `gcal:rolling:${daysAhead}:${timeZone}`;

  if (!opts?.forceRefresh) {
    const cached = getCached<GoogleCalendarEvent[]>(cacheKey, nowMs);
    if (cached) return cached;
  }

  const timeMin = new Date(nowMs - 24 * 3600 * 1000).toISOString();
  const timeMax = new Date(nowMs + daysAhead * 86400 * 1000).toISOString();
  const params = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    timeMin,
    timeMax,
    maxResults: '150',
    fields: 'items(id,summary,location,htmlLink,start,end)',
  });
  const data = await gFetch<{
    items?: Array<{
      id: string;
      summary?: string;
      location?: string;
      htmlLink?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    }>;
  }>(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
    accessToken,
    undefined,
    opts?.fetchFn ?? fetch
  );

  const normalized = (data.items ?? [])
    .map((ev) => normalizeGoogleCalendarEvent(ev, timeZone))
    .filter((ev): ev is GoogleCalendarEvent => ev !== null);

  setCached(cacheKey, normalized, GOOGLE_CALENDAR_CACHE_TTL_MS, nowMs);
  return normalized;
}

// ---------------- B3: Dedicated Secondary "Cadence" Calendar (calendar.app.created) — FLAG-GATED ----------------
export async function ensureCadenceCalendar(
  accessToken: string,
  existingCalendarId?: string,
  timeZone: string = DEFAULT_TIMEZONE
): Promise<string> {
  assertGoogleWritesEnabled();
  if (existingCalendarId) {
    try {
      await gFetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(existingCalendarId)}?fields=id`,
        accessToken
      );
      return existingCalendarId;
    } catch {
      // Calendar was deleted externally — recreate cleanly
    }
  }

  const created = await gFetch<{ id: string }>(
    'https://www.googleapis.com/calendar/v3/calendars?fields=id',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        summary: 'Cadence',
        description: 'Dedicated reminder calendar for Cadence homework, hostel mess meals, exams, and dues.',
        timeZone,
      }),
    }
  );
  return created.id;
}

export async function upsertCadenceCalendarEvent(
  accessToken: string,
  calendarId: string,
  params: {
    eventId?: string;
    summary: string;
    description?: string;
    location?: string;
    startUtc: string;
    durationMinutes?: number;
    popupMinutesBefore?: number;
    recurrenceRule?: string[];
    timeZone?: string;
  }
): Promise<string> {
  assertGoogleWritesEnabled();
  const start = new Date(params.startUtc);
  const end = new Date(start.getTime() + (params.durationMinutes ?? 30) * 60 * 1000);
  const body = {
    summary: params.summary,
    description: params.description,
    location: params.location,
    start: { dateTime: start.toISOString(), timeZone: params.timeZone || DEFAULT_TIMEZONE },
    end: { dateTime: end.toISOString(), timeZone: params.timeZone || DEFAULT_TIMEZONE },
    ...(params.recurrenceRule ? { recurrence: params.recurrenceRule } : {}),
    reminders: {
      useDefault: false,
      overrides: [{ method: 'popup', minutes: params.popupMinutesBefore ?? 15 }],
    },
  };

  if (params.eventId) {
    const updated = await gFetch<{ id: string }>(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(params.eventId)}?fields=id`,
      accessToken,
      { method: 'PATCH', body: JSON.stringify(body) }
    );
    return updated.id;
  }

  const created = await gFetch<{ id: string }>(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?fields=id`,
    accessToken,
    { method: 'POST', body: JSON.stringify(body) }
  );
  return created.id;
}

export async function deleteCadenceCalendarEvent(
  accessToken: string,
  calendarId: string,
  eventId: string
): Promise<void> {
  assertGoogleWritesEnabled();
  await gFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    accessToken,
    { method: 'DELETE' }
  );
}

// B3 & S7: Delete entire secondary Cadence calendar on "Delete All My Data" (flag-gated)
export async function deleteEntireCadenceCalendar(
  accessToken: string,
  calendarId: string
): Promise<void> {
  assertGoogleWritesEnabled();
  await gFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}`,
    accessToken,
    { method: 'DELETE' }
  );
}

// ---------------- Google Classroom Sync (15-min TTL cache + minimal fields + parallel fetch) ----------------
export interface ClassroomCourseSummary {
  id: string;
  name: string;
  section?: string;
}

export interface ClassroomSyncOutput {
  classroomCourses: ClassroomCourseSummary[];
  mergedTasks: TaskItem[];
  announcements: Array<{ id: string; courseName: string; text: string; updateTime: string }>;
}

export async function fetchClassroomSync(
  accessToken: string,
  ownerId: string,
  existingTasks: TaskItem[],
  timeZone: string = DEFAULT_TIMEZONE,
  opts?: { forceRefresh?: boolean; nowMs?: number; fetchFn?: typeof fetch }
): Promise<ClassroomSyncOutput> {
  const nowMs = opts?.nowMs ?? Date.now();
  const fetchFn = opts?.fetchFn ?? fetch;
  const cacheKey = `gclassroom:${ownerId}:${timeZone}`;

  if (!opts?.forceRefresh) {
    const cached = getCached<ClassroomSyncOutput>(cacheKey, nowMs);
    if (cached) return cached;
  }

  const coursesRes = await gFetch<{
    courses?: Array<{ id: string; name: string; section?: string; courseState?: string }>;
  }>(
    'https://classroom.googleapis.com/v1/courses?courseStates=ACTIVE&pageSize=25&fields=courses(id,name,section)',
    accessToken,
    undefined,
    fetchFn
  );

  const classroomCourses: ClassroomCourseSummary[] = (coursesRes.courses ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    section: c.section,
  }));

  const nowIso = new Date(nowMs).toISOString();
  const existingByExternalId = new Map(
    existingTasks.filter((t) => t.externalId).map((t) => [t.externalId!, t])
  );

  const mergedTasks: TaskItem[] = [];
  const announcements: Array<{ id: string; courseName: string; text: string; updateTime: string }> = [];

  await Promise.allSettled(
    classroomCourses.slice(0, 12).map(async (course) => {
      const [cwRes, subRes, annRes] = await Promise.allSettled([
        gFetch<{
          courseWork?: Array<{
            id: string;
            title: string;
            description?: string;
            dueDate?: { year?: number; month?: number; day?: number };
            dueTime?: { hours?: number; minutes?: number };
            maxPoints?: number;
          }>;
        }>(
          `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(course.id)}/courseWork?pageSize=25&fields=courseWork(id,title,description,dueDate,dueTime,maxPoints)`,
          accessToken,
          undefined,
          fetchFn
        ),
        gFetch<{
          studentSubmissions?: Array<{
            courseWorkId: string;
            state?: ClassroomSubmissionState;
          }>;
        }>(
          `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(course.id)}/courseWork/-/studentSubmissions?userId=me&pageSize=40&fields=studentSubmissions(courseWorkId,state)`,
          accessToken,
          undefined,
          fetchFn
        ),
        gFetch<{
          announcements?: Array<{ id: string; text?: string; updateTime?: string }>;
        }>(
          `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(course.id)}/announcements?pageSize=5&fields=announcements(id,text,updateTime)`,
          accessToken,
          undefined,
          fetchFn
        ),
      ]);

      const subByCwId = new Map<string, ClassroomSubmissionState>();
      if (subRes.status === 'fulfilled') {
        for (const s of subRes.value.studentSubmissions ?? []) {
          if (s.state) subByCwId.set(s.courseWorkId, s.state);
        }
      }

      if (cwRes.status === 'fulfilled') {
        for (const cw of cwRes.value.courseWork ?? []) {
          const extId = `classroom_${course.id}_${cw.id}`;
          const prev = existingByExternalId.get(extId);
          const { dueAtUtc, hasDueTime } = convertClassroomDueDate(
            { dueDate: cw.dueDate, dueTime: cw.dueTime },
            timeZone
          );
          const subState = subByCwId.get(cw.id);
          const isSubmitted = subState === 'TURNED_IN' || subState === 'RETURNED';

          mergedTasks.push({
            ownerId,
            id: prev?.id ?? `task_gc_${cw.id}`,
            externalId: extId,
            classroomSubmissionState: subState,
            calendarEventId: prev?.calendarEventId,
            title: cw.title || 'Classroom Assignment',
            notes: prev?.notes ?? (cw.description ? cw.description.slice(0, 1500) : undefined),
            source: 'classroom',
            courseId: prev?.courseId,
            subjectLabel: prev?.subjectLabel ?? course.name,
            dueAtUtc,
            hasDueTime,
            remindAtUtc: prev?.remindAtUtc,
            weightPct: prev?.weightPct ?? null,
            effort: prev?.effort ?? 'medium',
            completed: prev?.completed || isSubmitted,
            archived: prev?.archived ?? false,
            subtasksById: prev?.subtasksById ?? {},
            firstSeenAt: prev?.firstSeenAt ?? nowIso,
            openedAt: prev?.openedAt ?? null,
            lastSyncedAt: nowIso,
            updatedAtUtc: nowIso,
            isSample: false,
            schemaVersion: SCHEMA_VERSION,
          });
        }
      }

      if (annRes.status === 'fulfilled') {
        for (const ann of annRes.value.announcements ?? []) {
          if (ann.text) {
            announcements.push({
              id: ann.id,
              courseName: course.name,
              text: ann.text.slice(0, 400),
              updateTime: ann.updateTime || nowIso,
            });
          }
        }
      }
    })
  );

  const output: ClassroomSyncOutput = { classroomCourses, mergedTasks, announcements };
  setCached(cacheKey, output, GOOGLE_CLASSROOM_CACHE_TTL_MS, nowMs);
  return output;
}

// ---------------- S2: Privacy-Minimized Gmail Pull (Whitelisted Senders -> Headers -> Body Only on Demand) ----------------
function classifySender(from: string, subject: string): CollegeEmailDigestItem['senderCategory'] {
  const lower = `${from} ${subject}`.toLowerCase();
  if (/upi|bank|debited|credited|hdfc|sbi|icici|axis|paytm|gpay|phonepe/.test(lower)) return 'Bank/UPI';
  if (/exam|midsem|endsem|controller|coe/.test(lower)) return 'Exam Cell';
  if (/placement|tpo|intern|career/.test(lower)) return 'Placement';
  if (/prof|dr\.|faculty|lecturer/.test(lower)) return 'Professor';
  return 'College';
}

export async function fetchWhitelistedGmailDigest(
  accessToken: string,
  whitelist: string[],
  includeBankAlerts: boolean,
  existingDigest: CollegeEmailDigestItem[],
  opts?: { fetchFn?: typeof fetch }
): Promise<CollegeEmailDigestItem[]> {
  const fetchFn = opts?.fetchFn ?? fetch;
  const terms = [...whitelist.map((w) => w.trim()).filter(Boolean)];
  if (includeBankAlerts) {
    terms.push('debited', 'UPI');
  }
  const qParts =
    terms.length > 0
      ? `newer_than:10d (${terms.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')})`
      : 'newer_than:7d (assignment OR exam OR lecture OR timetable)';

  const listRes = await gFetch<{ messages?: Array<{ id: string }> }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=15&q=${encodeURIComponent(qParts)}&fields=messages(id)`,
    accessToken,
    undefined,
    fetchFn
  );

  const prevById = new Map(existingDigest.map((e) => [e.id, e]));
  const nowIso = new Date().toISOString();
  const items: CollegeEmailDigestItem[] = [];

  await Promise.allSettled(
    (listRes.messages ?? []).slice(0, 12).map(async (m) => {
      const meta = await gFetch<{
        id: string;
        snippet?: string;
        internalDate?: string;
        payload?: { headers?: Array<{ name: string; value: string }> };
      }>(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&fields=id,snippet,internalDate,payload/headers`,
        accessToken,
        undefined,
        fetchFn
      );

      const getH = (n: string) =>
        meta.payload?.headers?.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value ?? '';
      const from = getH('From');
      const subject = getH('Subject') || '(No subject)';
      const prev = prevById.get(meta.id);

      items.push({
        id: meta.id,
        from,
        senderCategory: classifySender(from, subject),
        subject,
        dateUtc: meta.internalDate
          ? new Date(Number(meta.internalDate)).toISOString()
          : nowIso,
        snippet: (meta.snippet || '').slice(0, 260),
        firstSeenAtUtc: prev?.firstSeenAtUtc ?? nowIso,
        opened: prev?.opened ?? false,
      });
    })
  );

  items.sort((a, b) => Date.parse(b.dateUtc) - Date.parse(a.dateUtc));
  return items;
}

function decodeBase64Url(input: string): string {
  try {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

export async function fetchSingleEmailPlainBody(
  accessToken: string,
  messageId: string,
  opts?: { fetchFn?: typeof fetch }
): Promise<string> {
  const msg = await gFetch<{
    snippet?: string;
    payload?: {
      mimeType?: string;
      body?: { data?: string };
      parts?: Array<{ mimeType?: string; body?: { data?: string } }>;
    };
  }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full&fields=snippet,payload(mimeType,body/data,parts(mimeType,body/data))`,
    accessToken,
    undefined,
    opts?.fetchFn ?? fetch
  );

  if (msg.payload?.body?.data) {
    return decodeBase64Url(msg.payload.body.data).slice(0, 4000);
  }
  const plainPart = msg.payload?.parts?.find((p) => p.mimeType === 'text/plain' && p.body?.data);
  if (plainPart?.body?.data) {
    return decodeBase64Url(plainPart.body.data).slice(0, 4000);
  }
  return (msg.snippet || '').slice(0, 1500);
}
