import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { DEFAULT_FEATURE_FLAGS, resetFeatureFlags } from '../featureFlags';
import { buildSemesterIcsExport, parseIcsCalendarFile } from '../ics';
import type {
  CalendarSyncTransport,
  CalendarSyncTransportError,
  GoogleCalendarEventBody,
} from '../semesterCalendar';
import {
  buildSemesterSyncPreview,
  runSemesterCalendarSync,
} from '../../services/cadenceCalendarSync';
import {
  clearGoogleReadCache,
  ensureCadenceCalendar,
  fetchClassroomSync,
  fetchPrimaryCalendarRange,
  GOOGLE_CALENDAR_CACHE_TTL_MS,
  GOOGLE_CLASSROOM_CACHE_TTL_MS,
  WorkspaceWriteFlagError,
} from '../../services/googleWorkspace';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type Course,
  type GymDay,
  type TaskItem,
} from '../../types/cadence';

function httpErr(status: number, message: string): CalendarSyncTransportError {
  const err = new Error(message) as CalendarSyncTransportError;
  err.status = status;
  return err;
}

const TERM: AcademicTerm = {
  ownerId: 'u1',
  semesterStartDate: '2026-08-03',
  semesterEndDate: '2026-12-18',
  updatedAtUtc: '2026-08-01T00:00:00.000Z',
  schemaVersion: SCHEMA_VERSION,
};

const REAL_EVENT: AcademicEvent = {
  ownerId: 'u1',
  id: 'ae_diwali_2026',
  type: 'break',
  title: 'Diwali Break',
  startDate: '2026-11-07',
  endDate: '2026-11-11',
  allDay: true,
  source: 'ics',
  confidence: 'high',
  confirmed: true,
  isSample: false,
  schemaVersion: SCHEMA_VERSION,
};

const SAMPLE_EVENT: AcademicEvent = {
  ...REAL_EVENT,
  id: 'ae_sample_1',
  title: 'Sample Orientation',
  isSample: true,
};

const LOW_CONF_UNCONFIRMED: AcademicEvent = {
  ...REAL_EVENT,
  id: 'ae_low_conf',
  title: 'Uncertain Quiz Date',
  confidence: 'low',
  confirmed: false,
};

const REAL_TASK: TaskItem = {
  ownerId: 'u1',
  id: 't_os_lab',
  title: 'OS Lab 4 Submission',
  source: 'manual',
  dueAtUtc: '2026-11-15T18:29:00.000Z',
  hasDueTime: true,
  effort: 'medium',
  completed: false,
  archived: false,
  subtasksById: {},
  updatedAtUtc: '2026-11-01T00:00:00.000Z',
  isSample: false,
  schemaVersion: SCHEMA_VERSION,
};

const GYM_DAYS: GymDay[] = [
  {
    ownerId: 'u1',
    dayOfWeek: 1,
    focusTitle: 'Push Day',
    startLocal: '17:30',
    endLocal: '18:45',
    exercises: [
      {
        exerciseId: 'barbell_bench_press',
        sets: 4,
        reps: '8',
        weightKg: 60,
        restSeconds: 120,
        completedSets: 0,
      },
    ],
    schemaVersion: SCHEMA_VERSION,
  },
];

const COURSES: Course[] = [
  {
    ownerId: 'u1',
    id: 'c_cs301',
    code: 'CS301',
    name: 'Algorithms',
    color: '#2563EB',
    location: 'LH-201',
    scheduleBlocksById: {
      b1: { blockId: 'b1', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' },
    },
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
  },
];

describe('M2: Feature-Flagged Google Calendar Sync & Mocked Client Tests', () => {
  beforeEach(() => {
    resetFeatureFlags();
    clearGoogleReadCache();
  });

  it('keeps googleCalendarWritesEnabled OFF by default and blocks live writes', async () => {
    assert.equal(DEFAULT_FEATURE_FLAGS.googleCalendarWritesEnabled, false);
    assert.equal(DEFAULT_FEATURE_FLAGS.trustRoutineReminderWrites, false);

    let insertCalls = 0;
    const mockTransport: CalendarSyncTransport = {
      async insertEvent(body) {
        insertCalls += 1;
        return { id: body.id };
      },
      async updateEvent(eventId) {
        return { id: eventId };
      },
      async deleteEvent() {},
    };

    const output = await runSemesterCalendarSync({
      academicEvents: [REAL_EVENT, SAMPLE_EVENT, LOW_CONF_UNCONFIRMED],
      tasks: [REAL_TASK],
      gymDays: GYM_DAYS,
      courses: COURSES,
      dayOrderOverrides: [],
      term: TERM,
      transportOverride: mockTransport,
    });

    assert.equal(output.blockedByFlag, true);
    assert.equal(insertCalls, 0);
    assert.equal(output.preview.writesEnabled, false);
    assert.equal(output.preview.classSeriesCount, 0); // includeClasses default OFF
    assert.equal(output.preview.skippedSampleCount, 1);
    assert.equal(output.preview.skippedUnconfirmedLowConfidenceCount, 1);

    await assert.rejects(
      () => ensureCadenceCalendar('fake-token'),
      (err: unknown) => err instanceof WorkspaceWriteFlagError
    );
  });

  it('executes idempotent double-sync with 409 recovery, 429 retry, and zero duplicates via mocked transport', async () => {
    const remoteStore = new Map<string, GoogleCalendarEventBody>();
    let rateLimitedOnce = false;
    let updateCalls = 0;

    const mockTransport: CalendarSyncTransport = {
      async insertEvent(body) {
        if (!rateLimitedOnce) {
          rateLimitedOnce = true;
          throw httpErr(429, 'Rate limit exceeded');
        }
        if (remoteStore.has(body.id)) {
          throw httpErr(409, 'Conflict: deterministic id already exists');
        }
        remoteStore.set(body.id, body);
        return { id: body.id };
      },
      async updateEvent(eventId, body) {
        updateCalls += 1;
        remoteStore.set(eventId, body);
        return { id: eventId };
      },
      async deleteEvent(eventId) {
        remoteStore.delete(eventId);
      },
    };

    const firstRun = await runSemesterCalendarSync({
      academicEvents: [REAL_EVENT, SAMPLE_EVENT, LOW_CONF_UNCONFIRMED],
      tasks: [REAL_TASK],
      gymDays: GYM_DAYS,
      courses: COURSES,
      dayOrderOverrides: [],
      term: TERM,
      allowWritesOverride: true,
      transportOverride: mockTransport,
      sleepFn: async () => {},
    });

    assert.equal(firstRun.blockedByFlag, false);
    assert.ok(firstRun.result);
    assert.equal(firstRun.result.created, 3); // 1 real event + 1 real task + 1 gym series (classes OFF)
    assert.equal(firstRun.result.failed, 0);
    assert.equal(rateLimitedOnce, true);
    assert.equal(remoteStore.size, 3);

    // Second run hits 409 on every deterministic ID and recovers via updateEvent with status: 'confirmed' — zero duplicates
    const secondRun = await runSemesterCalendarSync({
      academicEvents: [REAL_EVENT, SAMPLE_EVENT, LOW_CONF_UNCONFIRMED],
      tasks: [REAL_TASK],
      gymDays: GYM_DAYS,
      courses: COURSES,
      dayOrderOverrides: [],
      term: TERM,
      allowWritesOverride: true,
      transportOverride: mockTransport,
      sleepFn: async () => {},
    });

    assert.equal(secondRun.result?.created, 0);
    assert.equal(secondRun.result?.updated, 3);
    assert.equal(secondRun.result?.failed, 0);
    assert.equal(updateCalls, 3);
    assert.equal(remoteStore.size, 3);
    for (const storedBody of remoteStore.values()) {
      assert.equal(storedBody.status, 'confirmed');
    }

    // Opt-in includeClasses adds class series cleanly
    const withClasses = buildSemesterSyncPreview({
      academicEvents: [REAL_EVENT],
      tasks: [REAL_TASK],
      gymDays: GYM_DAYS,
      courses: COURSES,
      dayOrderOverrides: [],
      term: TERM,
      includeClasses: true,
    });
    assert.equal(withClasses.preview.classSeriesCount, 1);
  });
});

describe('Efficiency #3: Cached Google Calendar (5m) & Classroom (15m) Reads', () => {
  beforeEach(() => {
    clearGoogleReadCache();
  });

  it('caches Primary Calendar reads for 5 minutes and passes minimal fields= parameter', async () => {
    let fetchCount = 0;
    let lastUrl = '';
    const mockFetch = (async (input: string | URL) => {
      fetchCount += 1;
      lastUrl = String(input);
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'ev1',
              summary: 'Advisor Sync',
              start: { date: '2026-11-10' },
              end: { date: '2026-11-11' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const t0 = Date.UTC(2026, 10, 10, 6, 0, 0);
    const first = await fetchPrimaryCalendarRange('tok', {
      rangeStartLocal: '2026-11-01',
      rangeEndLocal: '2026-11-30',
      nowMs: t0,
      fetchFn: mockFetch,
    });
    assert.equal(first.length, 1);
    assert.equal(fetchCount, 1);
    assert.ok(lastUrl.includes('fields='));

    // Within 5 min -> cache hit (0 network calls)
    const second = await fetchPrimaryCalendarRange('tok', {
      rangeStartLocal: '2026-11-01',
      rangeEndLocal: '2026-11-30',
      nowMs: t0 + GOOGLE_CALENDAR_CACHE_TTL_MS - 1000,
      fetchFn: mockFetch,
    });
    assert.equal(second.length, 1);
    assert.equal(fetchCount, 1);

    // After 5 min -> cache expired -> refetches
    await fetchPrimaryCalendarRange('tok', {
      rangeStartLocal: '2026-11-01',
      rangeEndLocal: '2026-11-30',
      nowMs: t0 + GOOGLE_CALENDAR_CACHE_TTL_MS + 1000,
      fetchFn: mockFetch,
    });
    assert.equal(fetchCount, 2);
  });

  it('caches Classroom sync for 15 minutes and refetches only on expiry or forceRefresh', async () => {
    let fetchCount = 0;
    const mockFetch = (async (input: string | URL) => {
      fetchCount += 1;
      const url = String(input);
      if (url.includes('/courses?')) {
        return new Response(JSON.stringify({ courses: [{ id: 'c1', name: 'Algorithms' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const t0 = Date.UTC(2026, 10, 10, 6, 0, 0);
    await fetchClassroomSync('tok', 'u1', [], 'Asia/Kolkata', { nowMs: t0, fetchFn: mockFetch });
    const initialCalls = fetchCount;
    assert.ok(initialCalls >= 1);

    // Within 15 minutes -> 0 additional fetches
    await fetchClassroomSync('tok', 'u1', [], 'Asia/Kolkata', {
      nowMs: t0 + GOOGLE_CLASSROOM_CACHE_TTL_MS - 1000,
      fetchFn: mockFetch,
    });
    assert.equal(fetchCount, initialCalls);

    // After 15 minutes -> refetches
    await fetchClassroomSync('tok', 'u1', [], 'Asia/Kolkata', {
      nowMs: t0 + GOOGLE_CLASSROOM_CACHE_TTL_MS + 1000,
      fetchFn: mockFetch,
    });
    assert.equal(fetchCount, initialCalls * 2);
  });
});

describe('M2 Fallback: .ics Export & Re-Import Round-Trip', () => {
  it('converts inclusive endDate to exclusive ICS DTEND (+1d) and back to inclusive on import, skipping sample & unconfirmed rows', () => {
    const icsText = buildSemesterIcsExport({
      academicEvents: [REAL_EVENT, SAMPLE_EVENT, LOW_CONF_UNCONFIRMED],
      tasks: [REAL_TASK],
      gymDays: GYM_DAYS,
      courses: COURSES,
      includeClasses: false,
      semesterStartDate: TERM.semesterStartDate,
      semesterEndDate: TERM.semesterEndDate,
    });

    // Exclusive DTEND for 2026-11-11 inclusive MUST be 20261112
    assert.ok(icsText.includes('DTSTART;VALUE=DATE:20261107'));
    assert.ok(icsText.includes('DTEND;VALUE=DATE:20261112'));
    assert.equal(icsText.includes('Sample Orientation'), false);
    assert.equal(icsText.includes('Uncertain Quiz Date'), false);

    const parsed = parseIcsCalendarFile(icsText);
    const diwali = parsed.events.find((e) => e.title === 'Diwali Break');
    assert.ok(diwali);
    assert.equal(diwali.startDate, '2026-11-07');
    assert.equal(diwali.endDate, '2026-11-11'); // Inclusive restored cleanly
  });

  it('paginates >12 ACTIVE Classroom courses, respects hiddenCourseIds, and returns courseId on tasks and announcements', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/v1/courses?')) {
        if (!url.includes('pageToken=')) {
          const firstBatch = Array.from({ length: 13 }, (_, idx) => ({
            id: `c_${idx + 1}`,
            name: `Course ${idx + 1}`,
            courseState: 'ACTIVE',
          }));
          return new Response(JSON.stringify({ courses: firstBatch, nextPageToken: 'p2' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            courses: [
              { id: 'c_14', name: 'Today Course 14', courseState: 'ACTIVE' },
              { id: 'c_old_arch', name: 'Old Archived', courseState: 'ARCHIVED' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/courses/c_14/courseWork?')) {
        return new Response(
          JSON.stringify({
            courseWork: [
              {
                id: 'cw_today',
                title: 'Due Today Task',
                dueDate: { year: 2026, month: 12, day: 7 },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/courses/c_14/announcements?')) {
        return new Response(
          JSON.stringify({
            announcements: [
              { id: 'ann_1', text: 'Quiz at 5 PM today', updateTime: '2026-12-07T08:00:00Z' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const out = await fetchClassroomSync('tok', 'u_pag', [], 'Asia/Kolkata', {
      forceRefresh: true,
      fetchFn: mockFetch,
      hiddenCourseIds: ['c_1'],
    });

    // c_1 was hidden, c_old_arch was ARCHIVED; c_14 (past the old 12-course cutoff!) MUST be synced
    assert.equal(out.classroomCourses.some((c) => c.id === 'c_old_arch'), false);
    assert.equal(out.classroomCourses.some((c) => c.id === 'c_14'), true);
    assert.equal(requestedUrls.some((u) => u.includes('/courses/c_1/courseWork')), false);
    const dueTodayTask = out.mergedTasks.find((t) => t.title === 'Due Today Task');
    assert.ok(dueTodayTask);
    assert.equal(dueTodayTask.classroomCourseId, 'c_14');
    assert.equal(out.announcements.length, 1);
    assert.equal(out.announcements[0].courseId, 'c_14');
  });
});
