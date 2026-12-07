import { convertClassroomDueDate, DEFAULT_TIMEZONE, localWallClockToUtcIso } from '../lib/dates';
import {
  GMAIL_DIGEST_CACHE_TTL_MS,
  buildGmailDigestQuery,
  classifyEmailSenderCategory,
  classifyGmailError,
  isNewsletterOrBulkEmail,
  matchesSenderWhitelist,
  parseEmailHeaderAddress,
  sanitizePlainText,
  type GmailErrorReason,
} from '../lib/emailDigest';
import { isGoogleCalendarWritesEnabled } from '../lib/featureFlags';
import { normalizeGoogleCalendarEvent } from '../lib/semesterCalendar';
import {
  SCHEMA_VERSION,
  type ClassroomAnnouncement,
  type ClassroomSubmissionState,
  type CollegeEmailDigestItem,
  type Course,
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
  reason: GmailErrorReason;
  constructor(message: string, status: number, reason?: GmailErrorReason) {
    super(message);
    this.status = status;
    this.reason = reason ?? (status === 401 ? 'token_expired' : 'scope_denied');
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
    const errText = await res.text().catch(() => '');
    const classified = classifyGmailError(res.status, errText);
    throw new WorkspaceAuthError(classified.message, res.status, classified.reason);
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
  announcements: ClassroomAnnouncement[];
}

async function fetchClassroomPages<TPage extends { nextPageToken?: string }>(
  buildUrl: (pageToken?: string) => string,
  accessToken: string,
  fetchFn: typeof fetch,
  maxPages = 4
): Promise<TPage[]> {
  const pages: TPage[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < maxPages; i += 1) {
    const res = await gFetch<TPage>(buildUrl(pageToken), accessToken, undefined, fetchFn);
    pages.push(res);
    if (!res.nextPageToken) break;
    pageToken = res.nextPageToken;
  }
  return pages;
}

export async function fetchClassroomSync(
  accessToken: string,
  ownerId: string,
  existingTasks: TaskItem[],
  timeZone: string = DEFAULT_TIMEZONE,
  opts?: { forceRefresh?: boolean; nowMs?: number; fetchFn?: typeof fetch; hiddenCourseIds?: string[] }
): Promise<ClassroomSyncOutput> {
  const nowMs = opts?.nowMs ?? Date.now();
  const fetchFn = opts?.fetchFn ?? fetch;
  const hiddenSorted = Array.from(new Set((opts?.hiddenCourseIds ?? []).map((id) => id.trim()).filter(Boolean))).sort();
  const hiddenSet = new Set(hiddenSorted);
  const cacheKey = hiddenSorted.length > 0
    ? `gclassroom:${ownerId}:${timeZone}:${hiddenSorted.join(',')}`
    : `gclassroom:${ownerId}:${timeZone}`;

  if (!opts?.forceRefresh) {
    const cached = getCached<ClassroomSyncOutput>(cacheKey, nowMs);
    if (cached) return cached;
  }

  // Strictly fetch ACTIVE classes only (never ARCHIVED, PROVISIONED, DECLINED, SUSPENDED)
  const coursePages = await fetchClassroomPages<{
    courses?: Array<{ id: string; name: string; section?: string; courseState?: string }>;
    nextPageToken?: string;
  }>(
    (pageToken) => {
      const qs = new URLSearchParams({
        courseStates: 'ACTIVE',
        pageSize: '100',
        fields: 'courses(id,name,section,courseState),nextPageToken',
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
    .map((c) => ({
      id: c.id,
      name: c.name,
      section: c.section,
    }));

  const visibleCourses = classroomCourses.filter((c) => !hiddenSet.has(c.id)).slice(0, 40);

  const nowIso = new Date(nowMs).toISOString();
  const existingByExternalId = new Map(
    existingTasks.filter((t) => t.externalId).map((t) => [t.externalId!, t])
  );

  const mergedTasks: TaskItem[] = [];
  const announcements: ClassroomAnnouncement[] = [];

  // Process visible ACTIVE courses in bounded batches of 6 so large active lists never get truncated
  for (let i = 0; i < visibleCourses.length; i += 6) {
    const batch = visibleCourses.slice(i, i + 6);
    await Promise.allSettled(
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
            }>;
            nextPageToken?: string;
          }>(
            (pageToken) => {
              const qs = new URLSearchParams({
                pageSize: '100',
                fields: 'courseWork(id,title,description,dueDate,dueTime,maxPoints),nextPageToken',
              });
              if (pageToken) qs.set('pageToken', pageToken);
              return `https://classroom.googleapis.com/v1/courses/${courseEncoded}/courseWork?${qs.toString()}`;
            },
            accessToken,
            fetchFn,
            3
          ),
          fetchClassroomPages<{
            studentSubmissions?: Array<{
              courseWorkId: string;
              state?: ClassroomSubmissionState;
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
            3
          ),
          gFetch<{
            announcements?: Array<{ id: string; text?: string; updateTime?: string; alternateLink?: string }>;
          }>(
            `https://classroom.googleapis.com/v1/courses/${courseEncoded}/announcements?pageSize=15&fields=announcements(id,text,updateTime,alternateLink)`,
            accessToken,
            undefined,
            fetchFn
          ),
        ]);

        const subByCwId = new Map<string, ClassroomSubmissionState>();
        if (subRes.status === 'fulfilled') {
          for (const page of subRes.value) {
            for (const s of page.studentSubmissions ?? []) {
              if (s.state) subByCwId.set(s.courseWorkId, s.state);
            }
          }
        }

        if (cwRes.status === 'fulfilled') {
          for (const page of cwRes.value) {
            for (const cw of page.courseWork ?? []) {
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
                classroomCourseId: course.id,
                classroomSubmissionState: subState,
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
          for (const ann of annRes.value.announcements ?? []) {
            if (ann.text) {
              announcements.push({
                id: ann.id,
                courseId: course.id,
                courseName: course.name,
                text: ann.text.slice(0, 800),
                updateTime: ann.updateTime || nowIso,
                alternateLink: ann.alternateLink,
              });
            }
          }
        }
      })
    );
  }

  announcements.sort((a, b) => Date.parse(b.updateTime) - Date.parse(a.updateTime));

  const output: ClassroomSyncOutput = { classroomCourses, mergedTasks, announcements };
  setCached(cacheKey, output, GOOGLE_CLASSROOM_CACHE_TTL_MS, nowMs);
  return output;
}

// ---------------- S5a: Privacy-Minimized Read-Only Gmail Pull (15-min TTL, Metadata-First, Newsletter Skip) ----------------

export interface GmailDigestFetchResult {
  items: CollegeEmailDigestItem[];
  skippedNewsletters: number;
  skippedNonWhitelisted: number;
  fromCache: boolean;
}

export async function fetchGmailDigestHeaders(
  accessToken: string,
  params: {
    whitelist: string[];
    courses?: Course[];
    daysWindow?: 7 | 14 | 30;
    includeBankAlerts?: boolean;
    bankSenders?: string[];
    existingDigest?: CollegeEmailDigestItem[];
    forceRefresh?: boolean;
    nowMs?: number;
    maxResults?: number;
    fetchFn?: typeof fetch;
  }
): Promise<GmailDigestFetchResult> {
  const fetchFn = params.fetchFn ?? fetch;
  const nowMs = params.nowMs ?? Date.now();
  const daysWindow = params.daysWindow === 7 || params.daysWindow === 30 ? params.daysWindow : 14;
  const query = buildGmailDigestQuery({
    whitelist: params.whitelist,
    courses: params.courses,
    daysWindow,
    includeBankAlerts: params.includeBankAlerts,
    bankSenders: params.bankSenders,
  });

  const cacheKey = `gmail:digest:${daysWindow}:${query}`;
  if (!params.forceRefresh) {
    const cached = getCached<GmailDigestFetchResult>(cacheKey, nowMs);
    if (cached) {
      return { ...cached, fromCache: true };
    }
  }

  const maxResults = Math.max(5, Math.min(30, params.maxResults ?? 20));
  const listRes = await gFetch<{ messages?: Array<{ id: string }> }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}&q=${encodeURIComponent(query)}&fields=messages(id)`,
    accessToken,
    undefined,
    fetchFn
  );

  const prevById = new Map((params.existingDigest ?? []).map((e) => [e.id, e]));
  const nowIso = new Date(nowMs).toISOString();
  const items: CollegeEmailDigestItem[] = [];
  let skippedNewsletters = 0;
  let skippedNonWhitelisted = 0;
  const enforceWhitelist =
    params.whitelist.length > 0 || (params.courses ?? []).some((c) => Boolean(c.professorEmail));

  const metadataFields =
    'format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence&metadataHeaders=Auto-Submitted&fields=id,snippet,internalDate,payload/headers';

  await Promise.allSettled(
    (listRes.messages ?? []).slice(0, maxResults).map(async (m) => {
      const meta = await gFetch<{
        id: string;
        snippet?: string;
        internalDate?: string;
        payload?: { headers?: Array<{ name: string; value: string }> };
      }>(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?${metadataFields}`,
        accessToken,
        undefined,
        fetchFn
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

      // Skip newsletters / bulk mail BEFORE any body fetch or AI call
      const bulkCheck = isNewsletterOrBulkEmail({
        from: rawFrom,
        subject,
        listUnsubscribe,
        precedence,
        autoSubmitted,
      });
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

  items.sort((a, b) => Date.parse(b.dateUtc) - Date.parse(a.dateUtc));
  const result: GmailDigestFetchResult = {
    items,
    skippedNewsletters,
    skippedNonWhitelisted,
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
    daysWindow?: 7 | 14 | 30;
    bankSenders?: string[];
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
