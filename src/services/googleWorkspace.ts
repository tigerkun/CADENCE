import { convertClassroomDueDate, DEFAULT_TIMEZONE, localWallClockToUtcIso } from '../lib/dates';
import {
  GMAIL_DIGEST_CACHE_TTL_MS,
  buildGmailDigestQuery,
  classifyEmailSenderCategory,
  classifyGmailError,
  isNewsletterOrBulkEmail,
  matchesSenderWhitelist,
  normalizeEmailDigestDays,
  parseEmailHeaderAddress,
  sanitizePlainText,
  type EmailDigestDaysWindow,
  type GmailErrorReason,
} from '../lib/emailDigest';
import { isGoogleCalendarWritesEnabled } from '../lib/featureFlags';
import { normalizeGoogleCalendarEvent } from '../lib/semesterCalendar';
import {
  SCHEMA_VERSION,
  type ClassroomAnnouncement,
  type ClassroomMaterial,
  type ClassroomSubmissionState,
  type CollegeEmailDigestItem,
  type Course,
  type GoogleCalendarEvent,
  type SourceAuthState,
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
  reason: GmailErrorReason;
  authState: SourceAuthState;
  apiName?: string;
  missingScope?: string;
  constructor(
    message: string,
    status: number,
    reason?: GmailErrorReason,
    extra?: { authState?: SourceAuthState; apiName?: string; missingScope?: string }
  ) {
    super(message);
    this.status = status;
    this.reason = reason ?? (status === 401 ? 'token_expired' : 'scope_denied');
    this.authState =
      extra?.authState ?? (this.reason === 'token_expired' ? 'expired' : 'missing_scope');
    this.apiName = extra?.apiName;
    this.missingScope = extra?.missingScope;
  }
}

export class WorkspaceApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'WorkspaceApiError';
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
  fetchFn: typeof fetch = fetch,
  serviceName: 'Gmail' | 'Google Classroom' | 'Google Calendar' = 'Gmail'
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
    const errText = await res.text().catch(() => '');
    const classified = classifyGmailError(res.status, errText, serviceName);
    throw new WorkspaceAuthError(classified.message, res.status, classified.reason, {
      authState: classified.authState,
      apiName: classified.apiName,
      missingScope: classified.missingScope,
    });
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new WorkspaceApiError(
      res.status,
      `${serviceName} API error (${res.status}): ${errText.slice(0, 200)}`
    );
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
    params.fetchFn ?? fetch,
    'Google Calendar'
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
  updateTime?: string;
  lastActivityUtc?: string;
}

export interface ClassroomSyncOutput {
  classroomCourses: ClassroomCourseSummary[];
  mergedTasks: TaskItem[];
  announcements: ClassroomAnnouncement[];
  fromCache?: boolean;
}

interface RawClassroomMaterial {
  driveFile?: { driveFile?: { title?: string; alternateLink?: string } };
  youtubeVideo?: { title?: string; alternateLink?: string };
  link?: { title?: string; url?: string };
  form?: { title?: string; formUrl?: string };
}

function extractClassroomMaterials(raw?: RawClassroomMaterial[]): ClassroomMaterial[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: ClassroomMaterial[] = [];
  for (const item of raw) {
    if (item.driveFile?.driveFile) {
      out.push({
        kind: 'driveFile',
        title: item.driveFile.driveFile.title || 'Drive file',
        url: item.driveFile.driveFile.alternateLink,
      });
    } else if (item.youtubeVideo) {
      out.push({
        kind: 'youtubeVideo',
        title: item.youtubeVideo.title || 'YouTube video',
        url: item.youtubeVideo.alternateLink,
      });
    } else if (item.link) {
      out.push({
        kind: 'link',
        title: item.link.title || item.link.url || 'Link',
        url: item.link.url,
      });
    } else if (item.form) {
      out.push({
        kind: 'form',
        title: item.form.title || 'Google Form',
        url: item.form.formUrl,
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

async function fetchClassroomPages<TPage extends { nextPageToken?: string }>(
  buildUrl: (pageToken?: string) => string,
  accessToken: string,
  fetchFn: typeof fetch,
  maxPages = 5
): Promise<TPage[]> {
  const pages: TPage[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < maxPages; i += 1) {
    const res = await gFetch<TPage>(
      buildUrl(pageToken),
      accessToken,
      undefined,
      fetchFn,
      'Google Classroom'
    );
    pages.push(res);
    if (!res.nextPageToken) break;
    pageToken = res.nextPageToken;
  }
  return pages;
}

const CLASSROOM_ANNOUNCEMENTS_WINDOW_MS = 120 * 24 * 60 * 60 * 1000;

export async function fetchClassroomSync(
  accessToken: string,
  ownerId: string,
  existingTasks: TaskItem[],
  timeZone: string = DEFAULT_TIMEZONE,
  opts?: {
    forceRefresh?: boolean;
    nowMs?: number;
    fetchFn?: typeof fetch;
    selectedCourseIds?: string[];
    hiddenCourseIds?: string[];
    deletedExternalIds?: string[];
    permanentExcludedCourseIds?: string[];
    academicTerm?: { semesterStartDate?: string; semesterEndDate?: string };
  }
): Promise<ClassroomSyncOutput> {
  const nowMs = opts?.nowMs ?? Date.now();
  const fetchFn = opts?.fetchFn ?? fetch;
  const hasExplicitSelection = Array.isArray(opts?.selectedCourseIds);
  const selectedSorted = hasExplicitSelection
    ? Array.from(new Set(opts!.selectedCourseIds!.map((id) => id.trim()).filter(Boolean))).sort()
    : null;
  const hiddenSorted = Array.from(
    new Set((opts?.hiddenCourseIds ?? []).map((id) => id.trim()).filter(Boolean))
  ).sort();
  const permanentSorted = Array.from(
    new Set((opts?.permanentExcludedCourseIds ?? []).map((id) => id.trim()).filter(Boolean))
  ).sort();
  const deletedSet = new Set(
    (opts?.deletedExternalIds ?? []).map((id) => id.trim()).filter(Boolean)
  );
  const permanentSet = new Set(permanentSorted);
  const termStartRaw = opts?.academicTerm?.semesterStartDate;
  const termStartMs = termStartRaw ? Date.parse(`${termStartRaw}T00:00:00`) : NaN;
  const inCurrentTerm = (c: ClassroomCourseSummary): boolean => {
    const activityIso = c.lastActivityUtc || c.updateTime;
    const ts = activityIso ? Date.parse(activityIso) : NaN;
    if (!Number.isFinite(ts)) return true; // unknown age → keep
    if (!Number.isFinite(termStartMs)) return true;
    return ts >= termStartMs;
  };
  const cacheScopeKey = selectedSorted
    ? `sel:${selectedSorted.join(',')}`
    : hiddenSorted.length > 0
    ? `hid:${hiddenSorted.join(',')}`
    : 'all';
  const cacheKey = `gclassroom:${ownerId}:${timeZone}:${cacheScopeKey}`;

  if (!opts?.forceRefresh) {
    const cached = getCached<ClassroomSyncOutput>(cacheKey, nowMs);
    if (cached) return { ...cached, fromCache: true };
  }

  // Strictly fetch ACTIVE classes only (never ARCHIVED, PROVISIONED, DECLINED, SUSPENDED)
  const coursePages = await fetchClassroomPages<{
    courses?: Array<{
      id: string;
      name: string;
      section?: string;
      courseState?: string;
      updateTime?: string;
    }>;
    nextPageToken?: string;
  }>(
    (pageToken) => {
      const qs = new URLSearchParams({
        courseStates: 'ACTIVE',
        pageSize: '100',
        fields: 'courses(id,name,section,courseState,updateTime),nextPageToken',
      });
      if (pageToken) qs.set('pageToken', pageToken);
      return `https://classroom.googleapis.com/v1/courses?${qs.toString()}`;
    },
    accessToken,
    fetchFn,
    5
  );

  const classroomCourses: ClassroomCourseSummary[] = coursePages
    .flatMap((p) => p.courses ?? [])
    .filter((c) => !c.courseState || c.courseState === 'ACTIVE')
    // Bug E: never resurface permanently excluded classes or previous-term
    // classes (activity before the current semester start).
    .filter((c) => !permanentSet.has(c.id))
    .filter((c) => inCurrentTerm(c))
    .map((c) => ({
      id: c.id,
      name: c.name,
      section: c.section,
      updateTime: c.updateTime,
      lastActivityUtc: c.updateTime,
    }));

  const selectedSet = selectedSorted ? new Set(selectedSorted) : null;
  const hiddenSet = new Set([...hiddenSorted, ...permanentSorted]);
  const targetCourses = selectedSet
    ? classroomCourses.filter((c) => selectedSet.has(c.id))
    : classroomCourses.filter((c) => !hiddenSet.has(c.id));

  const nowIso = new Date(nowMs).toISOString();
  const cutoff120dMs = nowMs - CLASSROOM_ANNOUNCEMENTS_WINDOW_MS;
  const existingByExternalId = new Map(
    existingTasks.filter((t) => t.externalId).map((t) => [t.externalId!, t])
  );

  const mergedTasks: TaskItem[] = [];
  const announcements: ClassroomAnnouncement[] = [];
  let firstAuthError: WorkspaceAuthError | null = null;

  // Process selected ACTIVE courses in bounded batches of 6 (no 40-course cap)
  for (let i = 0; i < targetCourses.length; i += 6) {
    const batch = targetCourses.slice(i, i + 6);
    await Promise.all(
      batch.map(async (course) => {
        const courseEncoded = encodeURIComponent(course.id);
        const [cwRes, subRes, annRes] = await Promise.allSettled([
          fetchClassroomPages<{
            courseWork?: Array<{
              id: string;
              title: string;
              description?: string;
              dueDate?: { year?: number; month?: number; day?: number };
              dueTime?: { hours?: number; minutes?: number };
              maxPoints?: number;
              topicId?: string;
              alternateLink?: string;
              updateTime?: string;
              materials?: RawClassroomMaterial[];
            }>;
            nextPageToken?: string;
          }>(
            (pageToken) => {
              const qs = new URLSearchParams({
                pageSize: '100',
                fields:
                  'courseWork(id,title,description,dueDate,dueTime,maxPoints,topicId,alternateLink,updateTime,materials),nextPageToken',
              });
              if (pageToken) qs.set('pageToken', pageToken);
              return `https://classroom.googleapis.com/v1/courses/${courseEncoded}/courseWork?${qs.toString()}`;
            },
            accessToken,
            fetchFn,
            5
          ),
          fetchClassroomPages<{
            studentSubmissions?: Array<{
              courseWorkId: string;
              state?: ClassroomSubmissionState;
              late?: boolean;
              assignedGrade?: number;
            }>;
            nextPageToken?: string;
          }>(
            (pageToken) => {
              const qs = new URLSearchParams({
                userId: 'me',
                pageSize: '100',
                fields: 'studentSubmissions(courseWorkId,state,late,assignedGrade),nextPageToken',
              });
              if (pageToken) qs.set('pageToken', pageToken);
              return `https://classroom.googleapis.com/v1/courses/${courseEncoded}/courseWork/-/studentSubmissions?${qs.toString()}`;
            },
            accessToken,
            fetchFn,
            5
          ),
          fetchClassroomPages<{
            announcements?: Array<{
              id: string;
              text?: string;
              creationTime?: string;
              updateTime?: string;
              alternateLink?: string;
              materials?: RawClassroomMaterial[];
            }>;
            nextPageToken?: string;
          }>(
            (pageToken) => {
              const qs = new URLSearchParams({
                pageSize: '100',
                fields:
                  'announcements(id,text,creationTime,updateTime,alternateLink,materials),nextPageToken',
              });
              if (pageToken) qs.set('pageToken', pageToken);
              return `https://classroom.googleapis.com/v1/courses/${courseEncoded}/announcements?${qs.toString()}`;
            },
            accessToken,
            fetchFn,
            5
          ),
        ]);

        for (const r of [cwRes, subRes, annRes]) {
          if (r.status === 'rejected' && r.reason instanceof WorkspaceAuthError && !firstAuthError) {
            firstAuthError = r.reason;
          }
        }

        let latestActivityMs = course.updateTime ? Date.parse(course.updateTime) : 0;
        const subByCwId = new Map<
          string,
          { state?: ClassroomSubmissionState; late?: boolean; assignedGrade?: number | null }
        >();
        if (subRes.status === 'fulfilled') {
          for (const page of subRes.value) {
            for (const s of page.studentSubmissions ?? []) {
              subByCwId.set(s.courseWorkId, {
                state: s.state,
                late: s.late,
                assignedGrade: typeof s.assignedGrade === 'number' ? s.assignedGrade : null,
              });
            }
          }
        }

        if (cwRes.status === 'fulfilled') {
          for (const page of cwRes.value) {
            for (const cw of page.courseWork ?? []) {
              const cwTs = cw.updateTime ? Date.parse(cw.updateTime) : 0;
              if (Number.isFinite(cwTs) && cwTs > latestActivityMs) latestActivityMs = cwTs;

              const extId = `classroom_${course.id}_${cw.id}`;
              if (deletedSet.has(extId)) continue;
              const prev = existingByExternalId.get(extId);
              const { dueAtUtc, hasDueTime } = convertClassroomDueDate(
                { dueDate: cw.dueDate, dueTime: cw.dueTime },
                timeZone
              );
              const subInfo = subByCwId.get(cw.id);
              const subState = subInfo?.state;
              const isSubmitted = subState === 'TURNED_IN' || subState === 'RETURNED';

              mergedTasks.push({
                ownerId,
                id: prev?.id ?? `task_gc_${cw.id}`,
                externalId: extId,
                classroomCourseId: course.id,
                classroomSubmissionState: subState,
                classroomLate: subInfo?.late,
                classroomAssignedGrade: subInfo?.assignedGrade ?? null,
                classroomTopicId: cw.topicId,
                classroomAlternateLink: cw.alternateLink,
                classroomMaterials: extractClassroomMaterials(cw.materials),
                calendarEventId: prev?.calendarEventId,
                title: cw.title || 'Classroom Assignment',
                notes: prev?.notes ?? (cw.description ? cw.description.slice(0, 1500) : undefined),
                source: 'classroom',
                courseId: prev?.courseId,
                subjectLabel: course.name,
                dueAtUtc,
                hasDueTime,
                remindAtUtc: prev?.remindAtUtc,
                weightPct: prev?.weightPct ?? null,
                effort: prev?.effort ?? 'medium',
                completed: isSubmitted || (prev?.completed ?? false),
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
        }

        if (annRes.status === 'fulfilled') {
          for (const page of annRes.value) {
            for (const ann of page.announcements ?? []) {
              const annIso = ann.updateTime || ann.creationTime || nowIso;
              const annTs = Date.parse(annIso);
              if (Number.isFinite(annTs) && annTs > latestActivityMs) latestActivityMs = annTs;
              if (Number.isFinite(annTs) && annTs < cutoff120dMs) continue;
              const materials = extractClassroomMaterials(ann.materials);
              if (ann.text || materials) {
                announcements.push({
                  id: ann.id,
                  courseId: course.id,
                  courseName: course.name,
                  text: (ann.text || '').slice(0, 2400),
                  creationTime: ann.creationTime,
                  updateTime: annIso,
                  alternateLink: ann.alternateLink,
                  materials,
                });
              }
            }
          }
        }

        if (latestActivityMs > 0) {
          course.lastActivityUtc = new Date(latestActivityMs).toISOString();
        }
      })
    );
  }

  if (firstAuthError) {
    throw firstAuthError;
  }

  announcements.sort((a, b) => Date.parse(b.updateTime) - Date.parse(a.updateTime));

  const output: ClassroomSyncOutput = {
    classroomCourses,
    mergedTasks,
    announcements,
    fromCache: false,
  };
  setCached(cacheKey, output, GOOGLE_CLASSROOM_CACHE_TTL_MS, nowMs);
  return output;
}

// ---------------- S5a: Privacy-Minimized Read-Only Gmail Pull (15-min TTL, Metadata-First, Whitelist Override) ----------------

export interface GmailDigestFetchResult {
  items: CollegeEmailDigestItem[];
  skippedNewsletters: number;
  skippedNonWhitelisted: number;
  resultSizeEstimate: number;
  fetchedMessageCount: number;
  fromCache: boolean;
}

export async function fetchGmailDigestHeaders(
  accessToken: string,
  params: {
    whitelist: string[];
    courses?: Course[];
    daysWindow?: EmailDigestDaysWindow;
    includeBankAlerts?: boolean;
    bankSenders?: string[];
    includeUpdates?: boolean;
    includePromotions?: boolean;
    includeSocial?: boolean;
    includeSent?: boolean;
    existingDigest?: CollegeEmailDigestItem[];
    forceRefresh?: boolean;
    nowMs?: number;
    maxResults?: number;
    fetchFn?: typeof fetch;
  }
): Promise<GmailDigestFetchResult> {
  const fetchFn = params.fetchFn ?? fetch;
  const nowMs = params.nowMs ?? Date.now();
  const daysWindow = normalizeEmailDigestDays(params.daysWindow);
  const query = buildGmailDigestQuery({
    whitelist: params.whitelist,
    courses: params.courses,
    daysWindow,
    includeBankAlerts: params.includeBankAlerts,
    bankSenders: params.bankSenders,
    includeUpdates: params.includeUpdates ?? true,
    includePromotions: params.includePromotions ?? false,
    includeSocial: params.includeSocial ?? false,
    includeSent: params.includeSent ?? false,
  });

  const cacheKey = `gmail:digest:${daysWindow}:${query}`;
  if (!params.forceRefresh) {
    const cached = getCached<GmailDigestFetchResult>(cacheKey, nowMs);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  const maxMessages = Math.max(20, Math.min(500, params.maxResults ?? 250));
  const messageIds: string[] = [];
  let pageToken: string | undefined;
  let resultSizeEstimate = 0;

  while (messageIds.length < maxMessages) {
    const pageLimit = Math.min(100, maxMessages - messageIds.length);
    const qs = new URLSearchParams({
      maxResults: String(pageLimit),
      q: query,
      fields: 'messages(id),nextPageToken,resultSizeEstimate',
    });
    if (pageToken) qs.set('pageToken', pageToken);
    const listRes = await gFetch<{
      messages?: Array<{ id: string }>;
      nextPageToken?: string;
      resultSizeEstimate?: number;
    }>(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?${qs.toString()}`,
      accessToken,
      undefined,
      fetchFn,
      'Gmail'
    );
    if (typeof listRes.resultSizeEstimate === 'number' && resultSizeEstimate === 0) {
      resultSizeEstimate = listRes.resultSizeEstimate;
    }
    for (const m of listRes.messages ?? []) {
      messageIds.push(m.id);
    }
    if (!listRes.nextPageToken || (listRes.messages ?? []).length === 0) break;
    pageToken = listRes.nextPageToken;
  }

  if (resultSizeEstimate < messageIds.length) {
    resultSizeEstimate = messageIds.length;
  }

  const prevById = new Map((params.existingDigest ?? []).map((e) => [e.id, e]));
  const nowIso = new Date(nowMs).toISOString();
  const items: CollegeEmailDigestItem[] = [];
  let skippedNewsletters = 0;
  let skippedNonWhitelisted = 0;
  const enforceWhitelist =
    params.whitelist.length > 0 || (params.courses ?? []).some((c) => Boolean(c.professorEmail));

  const metadataFields =
    'format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence&metadataHeaders=Auto-Submitted&fields=id,snippet,internalDate,payload/headers';

  let firstAuthError: WorkspaceAuthError | null = null;
  for (let i = 0; i < messageIds.length; i += 15) {
    const batch = messageIds.slice(i, i + 15);
    const settled = await Promise.allSettled(
      batch.map(async (msgId) => {
        const meta = await gFetch<{
          id: string;
          snippet?: string;
          internalDate?: string;
          payload?: { headers?: Array<{ name: string; value: string }> };
        }>(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}?${metadataFields}`,
          accessToken,
          undefined,
          fetchFn,
          'Gmail'
        );

        const getH = (n: string) =>
          meta.payload?.headers?.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value ?? '';
        const rawFrom = getH('From');
        const parsedFrom = parseEmailHeaderAddress(rawFrom);
        const from =
          parsedFrom.displayName && parsedFrom.email && parsedFrom.displayName !== parsedFrom.email
            ? `${parsedFrom.displayName} <${parsedFrom.email}>`
            : parsedFrom.email || parsedFrom.displayName || sanitizePlainText(rawFrom, 180);
        const subject = sanitizePlainText(getH('Subject'), 220) || '(No subject)';
        const listUnsubscribe = getH('List-Unsubscribe');
        const precedence = getH('Precedence');
        const autoSubmitted = getH('Auto-Submitted');

        // A1: Pass whitelist & courses so whitelisted/college senders NEVER get dropped by bulk heuristics
        const bulkCheck = isNewsletterOrBulkEmail(
          {
            from: rawFrom,
            subject,
            listUnsubscribe,
            precedence,
            autoSubmitted,
          },
          { whitelist: params.whitelist, courses: params.courses }
        );
        if (bulkCheck.skip) {
          skippedNewsletters += 1;
          return;
        }

        const senderCategory = classifyEmailSenderCategory(rawFrom, subject);
        const bankSenderMatch =
          Boolean(params.includeBankAlerts) &&
          (senderCategory === 'Bank/UPI' ||
            matchesSenderWhitelist(rawFrom, params.bankSenders ?? [], []));
        if (
          enforceWhitelist &&
          !bankSenderMatch &&
          !matchesSenderWhitelist(rawFrom, params.whitelist, params.courses ?? [])
        ) {
          skippedNonWhitelisted += 1;
          return;
        }

        const prev = prevById.get(meta.id);
        items.push({
          id: meta.id,
          from,
          senderCategory,
          subject,
          dateUtc: meta.internalDate
            ? new Date(Number(meta.internalDate)).toISOString()
            : nowIso,
          snippet: sanitizePlainText(meta.snippet || '', 260),
          firstSeenAtUtc: prev?.firstSeenAtUtc ?? nowIso,
          opened: prev?.opened ?? false,
        });
      })
    );
    for (const s of settled) {
      if (s.status === 'rejected' && s.reason instanceof WorkspaceAuthError && !firstAuthError) {
        firstAuthError = s.reason;
      }
    }
  }

  if (firstAuthError && items.length === 0) {
    throw firstAuthError;
  }

  items.sort((a, b) => Date.parse(b.dateUtc) - Date.parse(a.dateUtc));
  const result: GmailDigestFetchResult = {
    items,
    skippedNewsletters,
    skippedNonWhitelisted,
    resultSizeEstimate,
    fetchedMessageCount: messageIds.length,
    fromCache: false,
  };
  setCached(cacheKey, result, GMAIL_DIGEST_CACHE_TTL_MS, nowMs);
  return result;
}

export async function fetchWhitelistedGmailDigest(
  accessToken: string,
  whitelist: string[],
  includeBankAlerts: boolean,
  existingDigest: CollegeEmailDigestItem[],
  opts?: {
    courses?: Course[];
    daysWindow?: EmailDigestDaysWindow;
    bankSenders?: string[];
    includeUpdates?: boolean;
    includePromotions?: boolean;
    includeSocial?: boolean;
    includeSent?: boolean;
    forceRefresh?: boolean;
    nowMs?: number;
    fetchFn?: typeof fetch;
  }
): Promise<CollegeEmailDigestItem[]> {
  const res = await fetchGmailDigestHeaders(accessToken, {
    whitelist,
    courses: opts?.courses,
    daysWindow: opts?.daysWindow,
    includeBankAlerts,
    bankSenders: opts?.bankSenders,
    includeUpdates: opts?.includeUpdates,
    includePromotions: opts?.includePromotions,
    includeSocial: opts?.includeSocial,
    includeSent: opts?.includeSent,
    existingDigest,
    forceRefresh: opts?.forceRefresh,
    nowMs: opts?.nowMs,
    fetchFn: opts?.fetchFn,
  });
  return res.items;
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

interface GmailMimePart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailMimePart[];
}

function extractTextFromMimeParts(part?: GmailMimePart): { plain?: string; html?: string } {
  if (!part) return {};
  if (part.mimeType === 'text/plain' && part.body?.data) {
    return { plain: decodeBase64Url(part.body.data) };
  }
  if (part.mimeType === 'text/html' && part.body?.data) {
    return { html: decodeBase64Url(part.body.data) };
  }
  let plain: string | undefined;
  let html: string | undefined;
  for (const child of part.parts ?? []) {
    const nested = extractTextFromMimeParts(child);
    if (!plain && nested.plain) plain = nested.plain;
    if (!html && nested.html) html = nested.html;
  }
  if (!plain && !html && part.body?.data) {
    plain = decodeBase64Url(part.body.data);
  }
  return { plain, html };
}

export async function fetchSingleEmailPlainBody(
  accessToken: string,
  messageId: string,
  opts?: { fetchFn?: typeof fetch }
): Promise<string> {
  const msg = await gFetch<{
    snippet?: string;
    payload?: GmailMimePart;
  }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full&fields=snippet,payload(mimeType,body/data,parts(mimeType,body/data,parts(mimeType,body/data)))`,
    accessToken,
    undefined,
    opts?.fetchFn ?? fetch
  );

  const extracted = extractTextFromMimeParts(msg.payload);
  const rawText = extracted.plain || extracted.html || msg.snippet || '';
  return sanitizePlainText(rawText, 4000);
}

// ---------------- Phase B: bounded incremental sync fetchers ----------------
// These feed the Firestore-backed sync engine (src/lib/syncEngine.ts). They are
// metadata-first, page-capped, and never fetch message bodies.

/** Current Gmail historyId — the anchor for incremental history.list sync. */
export async function fetchGmailProfile(
  accessToken: string,
  opts?: { fetchFn?: typeof fetch }
): Promise<{ historyId?: string; emailAddress?: string; messagesTotal?: number }> {
  const data = await gFetch<{
    historyId?: string;
    emailAddress?: string;
    messagesTotal?: number;
    threadsTotal?: number;
  }>(
    'https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=historyId,emailAddress,messagesTotal,threadsTotal',
    accessToken,
    undefined,
    opts?.fetchFn ?? fetch,
    'Gmail'
  );
  return {
    historyId: data.historyId,
    emailAddress: data.emailAddress,
    messagesTotal: data.messagesTotal,
  };
}

export interface GmailHistoryPage {
  /** Message ids added since startHistoryId (from messagesAdded). */
  addedMessageIds: string[];
  /** Message ids permanently deleted since startHistoryId. */
  deletedMessageIds: string[];
  /** Gmail's latest historyId after this page — safe cursor to persist. */
  historyId?: string;
  nextPageToken?: string;
}

/**
 * One page of users.history.list. Throws WorkspaceApiError(404) when the
 * stored startHistoryId expired — caller must fall back to backfill.
 */
export async function fetchGmailHistoryPage(
  accessToken: string,
  params: {
    startHistoryId: string;
    pageToken?: string;
    maxResults?: number;
    historyTypes?: string[];
    fetchFn?: typeof fetch;
  }
): Promise<GmailHistoryPage> {
  const qs = new URLSearchParams({
    startHistoryId: params.startHistoryId,
    maxResults: String(Math.max(1, Math.min(500, params.maxResults ?? 100))),
    fields:
      'history(id,messagesAdded/message(id,threadId),messagesDeleted/message(id,threadId)),nextPageToken,historyId',
  });
  if (params.pageToken) qs.set('pageToken', params.pageToken);
  if (params.historyTypes?.length) qs.set('historyTypes', params.historyTypes.join(','));

  const data = await gFetch<{
    history?: Array<{
      id?: string;
      messagesAdded?: Array<{ message?: { id?: string; threadId?: string } }>;
      messagesDeleted?: Array<{ message?: { id?: string; threadId?: string } }>;
    }>;
    nextPageToken?: string;
    historyId?: string;
  }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/history?${qs.toString()}`,
    accessToken,
    undefined,
    params.fetchFn ?? fetch,
    'Gmail'
  );

  const added = new Set<string>();
  const deleted = new Set<string>();
  for (const h of data.history ?? []) {
    for (const m of h.messagesAdded ?? []) {
      if (m.message?.id) added.add(m.message.id);
    }
    for (const m of h.messagesDeleted ?? []) {
      if (m.message?.id) deleted.add(m.message.id);
    }
  }
  // A message both added-then-deleted nets out as deleted.
  for (const id of added) {
    if (deleted.has(id)) added.delete(id);
  }
  return {
    addedMessageIds: [...added],
    deletedMessageIds: [...deleted],
    historyId: data.historyId,
    nextPageToken: data.nextPageToken,
  };
}

export interface GmailMessageMeta {
  id: string;
  threadId?: string;
  labelIds: string[];
  snippet?: string;
  /** internalDate as epoch ms. */
  internalDateMs?: number;
  /** Lowercased header name → value (first occurrence wins). */
  headers: Record<string, string>;
}

const GMAIL_META_FIELDS =
  'id,threadId,labelIds,snippet,internalDate,payload/headers';

/** Metadata-only fetch for one message (no body). Used by the sync engine. */
export async function fetchGmailMessageMetadata(
  accessToken: string,
  messageId: string,
  opts?: { fetchFn?: typeof fetch }
): Promise<GmailMessageMeta> {
  const meta = await gFetch<{
    id: string;
    threadId?: string;
    labelIds?: string[];
    snippet?: string;
    internalDate?: string;
    payload?: { headers?: Array<{ name: string; value: string }> };
  }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence&metadataHeaders=Auto-Submitted&fields=${GMAIL_META_FIELDS}`,
    accessToken,
    undefined,
    opts?.fetchFn ?? fetch,
    'Gmail'
  );
  const headers: Record<string, string> = {};
  for (const h of meta.payload?.headers ?? []) {
    const key = (h.name || '').toLowerCase();
    if (key && !(key in headers)) headers[key] = h.value ?? '';
  }
  const internalMs = meta.internalDate ? Number(meta.internalDate) : NaN;
  return {
    id: meta.id,
    threadId: meta.threadId,
    labelIds: meta.labelIds ?? [],
    snippet: meta.snippet,
    internalDateMs: Number.isFinite(internalMs) ? internalMs : undefined,
    headers,
  };
}

/** Raw Classroom post fetched for persistence (pre-ownerId/timestamps). */
export interface ClassroomPostRaw {
  id: string;
  courseId: string;
  courseName: string;
  kind: 'announcement' | 'courseWork';
  text: string;
  title?: string;
  dueDate?: string;
  maxPoints?: number;
  creationTime?: string;
  updateTime: string;
  alternateLink?: string;
  topicId?: string;
  materials?: ClassroomMaterial[];
  submissionState?: ClassroomSubmissionState;
}

export interface ClassroomPostsResult {
  posts: ClassroomPostRaw[];
  /** Per-course newest updateTime seen — becomes the course watermark. */
  courseWatermarks: Record<string, string>;
  coursesSynced: number;
  coursesFailed: number;
  /** Posts kept per course (after watermark filtering) — Coverage Report. */
  perCourseFetched?: Record<string, number>;
  /** ACTIVE courses excluded by selectedCourseIds/hiddenCourseIds. */
  excludedCourses?: Array<{ id: string; name: string }>;
  /**
   * Every course courses.list returned (all states requested explicitly),
   * for the Coverage Report "Classroom courses seen" debug section.
   * Sync itself still targets ACTIVE courses only.
   */
  coursesSeen?: Array<{ id: string; name: string; section?: string; state: string }>;
}

/**
 * Fetch announcements + courseWork for target ACTIVE courses, optionally only
 * items newer than `sinceIso` (client-side watermark — Classroom has no
 * updateTime filter param). Bounded: maxPagesPerEndpoint pages per endpoint,
 * courses processed in batches of 6 like fetchClassroomSync.
 */
export async function fetchClassroomPosts(
  accessToken: string,
  opts: {
    selectedCourseIds?: string[];
    hiddenCourseIds?: string[];
    sinceIso?: string;
    /** Per-course watermark override (courseId → ISO); falls back to sinceIso. */
    sinceIsoByCourse?: Record<string, string>;
    courseIds?: string[];
    maxPagesPerEndpoint?: number;
    maxCourses?: number;
    fetchFn?: typeof fetch;
    nowMs?: number;
  } = {}
): Promise<ClassroomPostsResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const nowMs = opts.nowMs ?? Date.now();
  const maxPages = Math.max(1, Math.min(10, opts.maxPagesPerEndpoint ?? 5));
  const sinceMs = opts.sinceIso ? Date.parse(opts.sinceIso) : NaN;

  // Course list. Request ALL states explicitly so the Coverage Report can show
  // every course grouped by state; sync targets still filter to ACTIVE below
  // (ARCHIVED/PROVISIONED/DECLINED/SUSPENDED are never fetched for posts).
  const ALL_COURSE_STATES = ['ACTIVE', 'ARCHIVED', 'PROVISIONED', 'DECLINED', 'SUSPENDED'] as const;
  const coursePages = await fetchClassroomPages<{
    courses?: Array<{
      id: string;
      name: string;
      section?: string;
      courseState?: string;
      updateTime?: string;
    }>;
    nextPageToken?: string;
  }>(
    (pageToken) => {
      const qs = new URLSearchParams({
        pageSize: '100',
        fields: 'courses(id,name,section,courseState,updateTime),nextPageToken',
      });
      for (const st of ALL_COURSE_STATES) qs.append('courseStates', st);
      if (pageToken) qs.set('pageToken', pageToken);
      return `https://classroom.googleapis.com/v1/courses?${qs.toString()}`;
    },
    accessToken,
    fetchFn,
    maxPages
  );

  const allCourses = coursePages.flatMap((p) => p.courses ?? []);
  const coursesSeen = allCourses.map((c) => ({
    id: c.id,
    name: c.name || c.id,
    ...(c.section ? { section: c.section } : {}),
    state: c.courseState || 'ACTIVE',
  }));

  let courses = allCourses.filter((c) => !c.courseState || c.courseState === 'ACTIVE');

  const courseIdFilter = opts.courseIds?.length
    ? new Set(opts.courseIds.map((s) => s.trim()).filter(Boolean))
    : null;
  if (courseIdFilter) courses = courses.filter((c) => courseIdFilter.has(c.id));

  const selectedSet = Array.isArray(opts.selectedCourseIds)
    ? new Set(opts.selectedCourseIds.map((s) => s.trim()).filter(Boolean))
    : null;
  const hiddenSet = new Set((opts.hiddenCourseIds ?? []).map((s) => s.trim()).filter(Boolean));
  let target = selectedSet
    ? courses.filter((c) => selectedSet.has(c.id))
    : courses.filter((c) => !hiddenSet.has(c.id));
  const maxCourses = opts.maxCourses ?? 40;
  const syncedCandidateIds = new Set(target.map((c) => c.id));
  target = target.slice(0, Math.max(1, maxCourses));
  // ACTIVE courses the user excluded via selection/hidden lists (Coverage Report).
  const excludedCourses = courses
    .filter((c) => !syncedCandidateIds.has(c.id))
    .map((c) => ({ id: c.id, name: c.name || c.id }));

  const posts: ClassroomPostRaw[] = [];
  const courseWatermarks: Record<string, string> = {};
  const perCourseFetched: Record<string, number> = {};
  const bumpFetched = (courseId: string) => {
    perCourseFetched[courseId] = (perCourseFetched[courseId] ?? 0) + 1;
  };
  let coursesFailed = 0;

  const isNewer = (iso: string | undefined, courseSinceMs: number): boolean => {
    if (!iso) return true;
    if (!Number.isFinite(courseSinceMs)) return true;
    const t = Date.parse(iso);
    return !Number.isFinite(t) || t > courseSinceMs;
  };

  for (let i = 0; i < target.length; i += 6) {
    const batch = target.slice(i, i + 6);
    await Promise.all(
      batch.map(async (course) => {
        const courseEncoded = encodeURIComponent(course.id);
        const courseName = course.name || course.id;
        let watermark = course.updateTime ?? '';
        const courseSinceIso = opts.sinceIsoByCourse?.[course.id] ?? opts.sinceIso;
        const courseSinceMs = courseSinceIso ? Date.parse(courseSinceIso) : NaN;
        const bump = (iso?: string) => {
          if (iso && (!watermark || iso > watermark)) watermark = iso;
        };
        try {
          const [annPages, cwPages, subPages] = await Promise.all([
            fetchClassroomPages<{
              announcements?: Array<{
                id: string; text?: string; creationTime?: string; updateTime?: string;
                alternateLink?: string; materials?: RawClassroomMaterial[];
              }>;
              nextPageToken?: string;
            }>(
              (pageToken) => {
                const qs = new URLSearchParams({
                  pageSize: '100',
                  fields: 'announcements(id,text,creationTime,updateTime,alternateLink,materials),nextPageToken',
                });
                if (pageToken) qs.set('pageToken', pageToken);
                return `https://classroom.googleapis.com/v1/courses/${courseEncoded}/announcements?${qs.toString()}`;
              },
              accessToken,
              fetchFn,
              maxPages
            ),
            fetchClassroomPages<{
              courseWork?: Array<{
                id: string; title?: string; description?: string;
                dueDate?: { year?: number; month?: number; day?: number };
                dueTime?: { hours?: number; minutes?: number };
                maxPoints?: number; topicId?: string; alternateLink?: string;
                updateTime?: string; materials?: RawClassroomMaterial[];
              }>;
              nextPageToken?: string;
            }>(
              (pageToken) => {
                const qs = new URLSearchParams({
                  pageSize: '100',
                  fields:
                    'courseWork(id,title,description,dueDate,dueTime,maxPoints,topicId,alternateLink,updateTime,materials),nextPageToken',
                });
                if (pageToken) qs.set('pageToken', pageToken);
                return `https://classroom.googleapis.com/v1/courses/${courseEncoded}/courseWork?${qs.toString()}`;
              },
              accessToken,
              fetchFn,
              maxPages
            ),
            fetchClassroomPages<{
              studentSubmissions?: Array<{
                courseWorkId: string; state?: ClassroomSubmissionState;
              }>;
              nextPageToken?: string;
            }>(
              (pageToken) => {
                const qs = new URLSearchParams({
                  userId: 'me',
                  pageSize: '100',
                  fields: 'studentSubmissions(courseWorkId,state),nextPageToken',
                });
                if (pageToken) qs.set('pageToken', pageToken);
                return `https://classroom.googleapis.com/v1/courses/${courseEncoded}/courseWork/-/studentSubmissions?${qs.toString()}`;
              },
              accessToken,
              fetchFn,
              maxPages
            ),
          ]);

          const subByCwId = new Map<string, ClassroomSubmissionState | undefined>();
          for (const page of subPages) {
            for (const s of page.studentSubmissions ?? []) {
              subByCwId.set(s.courseWorkId, s.state);
            }
          }

          for (const page of annPages) {
            for (const ann of page.announcements ?? []) {
              bump(ann.updateTime ?? ann.creationTime);
              const updateTime = ann.updateTime || ann.creationTime || new Date(nowMs).toISOString();
              if (!isNewer(updateTime, courseSinceMs)) continue;
              const materials = extractClassroomMaterials(ann.materials);
              if (!ann.text && !materials?.length) continue;
              posts.push({
                id: `${course.id}:ann:${ann.id}`,
                courseId: course.id,
                courseName,
                kind: 'announcement',
                text: (ann.text || '').slice(0, 2400),
                creationTime: ann.creationTime,
                updateTime,
                alternateLink: ann.alternateLink,
                materials,
              });
              bumpFetched(course.id);
            }
          }

          for (const page of cwPages) {
            for (const cw of page.courseWork ?? []) {
              bump(cw.updateTime);
              const updateTime = cw.updateTime || new Date(nowMs).toISOString();
              if (!isNewer(updateTime, courseSinceMs)) continue;
              const { dueAtUtc } = convertClassroomDueDate(
                { dueDate: cw.dueDate, dueTime: cw.dueTime },
                DEFAULT_TIMEZONE
              );
              const materials = extractClassroomMaterials(cw.materials);
              posts.push({
                id: `${course.id}:cw:${cw.id}`,
                courseId: course.id,
                courseName,
                kind: 'courseWork',
                text: (cw.description || cw.title || '').slice(0, 2400),
                title: cw.title,
                dueDate: dueAtUtc ?? undefined,
                maxPoints: cw.maxPoints,
                updateTime,
                alternateLink: cw.alternateLink,
                topicId: cw.topicId,
                materials,
                submissionState: subByCwId.get(cw.id),
              });
              bumpFetched(course.id);
            }
          }

          if (watermark) courseWatermarks[course.id] = watermark;
        } catch (err) {
          // Auth failures are not per-course transient errors — surface them
          // so the sync records lastError and the UI can offer Reconnect.
          if (err instanceof WorkspaceAuthError) throw err;
          coursesFailed += 1;
        }
      })
    );
  }

  return {
    posts,
    courseWatermarks,
    coursesSynced: target.length - coursesFailed,
    coursesFailed,
    perCourseFetched,
    excludedCourses,
    coursesSeen,
  };
}

export interface GmailMessageListPage {
  messageIds: string[];
  nextPageToken?: string;
  resultSizeEstimate?: number;
}

/**
 * One page of users.messages.list for the bounded backfill. `query` is the
 * same digest query used by fetchGmailDigestHeaders. Page token is persisted
 * in the sync cursor so a capped run resumes mid-list.
 */
export async function fetchGmailMessageListPage(
  accessToken: string,
  params: {
    query: string;
    pageToken?: string;
    maxResults?: number;
    fetchFn?: typeof fetch;
  }
): Promise<GmailMessageListPage> {
  const qs = new URLSearchParams({
    q: params.query,
    maxResults: String(Math.max(1, Math.min(500, params.maxResults ?? 100))),
    fields: 'messages(id),nextPageToken,resultSizeEstimate',
  });
  if (params.pageToken) qs.set('pageToken', params.pageToken);
  const data = await gFetch<{
    messages?: Array<{ id: string }>;
    nextPageToken?: string;
    resultSizeEstimate?: number;
  }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?${qs.toString()}`,
    accessToken,
    undefined,
    params.fetchFn ?? fetch,
    'Gmail'
  );
  return {
    messageIds: (data.messages ?? []).map((m) => m.id),
    nextPageToken: data.nextPageToken,
    resultSizeEstimate: data.resultSizeEstimate,
  };
}
