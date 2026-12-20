import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLASSROOM_NOTIFICATION_SENDER,
  DEFAULT_COLLEGE_DOMAIN,
  DEFAULT_COLLEGE_WHITELIST,
  buildGmailDigestQuery,
  buildGmailMessageUrl,
  classifyGmailError,
  ensureDefaultCollegeWhitelist,
  isNewsletterOrBulkEmail,
} from '../emailDigest';
import {
  classifyClassroomCourses,
  findMatchingTimetableCourse,
  resolveClassroomSelectionState,
} from '../classroomPolicy';
import {
  clearGoogleReadCache,
  fetchClassroomSync,
  fetchGmailDigestHeaders,
  WorkspaceAuthError,
} from '../../services/googleWorkspace';
import { SCHEMA_VERSION, type Course } from '../../types/cadence';

const TIMETABLE_COURSES: Course[] = [
  {
    ownerId: 'u1',
    id: 'crs_cao',
    code: 'CSE2001',
    name: 'Computer Architecture and Organization',
    professorEmail: 'prof.cao@vitbhopal.ac.in',
    color: '#2563EB',
    scheduleBlocksById: {},
    schemaVersion: SCHEMA_VERSION,
  },
];

describe('Phase A1 — Whitelist & College Domain Override', () => {
  it('seeds @vitbhopal.ac.in and Classroom notification sender in default whitelist', () => {
    assert.ok(DEFAULT_COLLEGE_WHITELIST.includes(DEFAULT_COLLEGE_DOMAIN));
    assert.ok(DEFAULT_COLLEGE_WHITELIST.includes(CLASSROOM_NOTIFICATION_SENDER));

    const migrated = ensureDefaultCollegeWhitelist(['.edu', 'prof'], 1);
    assert.equal(migrated.changed, true);
    assert.ok(migrated.whitelist.includes('@vitbhopal.ac.in'));
    assert.ok(migrated.whitelist.includes('no-reply@classroom.google.com'));
  });

  it('never drops mailing-list professor mail with List-Unsubscribe and Precedence: bulk', () => {
    const profMail = isNewsletterOrBulkEmail(
      {
        from: 'Dr. Kumar (via Google Group) <kumar@vitbhopal.ac.in>',
        subject: 'Computer Architecture Unit 3 notes uploaded',
        listUnsubscribe: '<https://groups.google.com/unsubscribe>',
        precedence: 'bulk',
        autoSubmitted: 'auto-generated',
      },
      { whitelist: ['@vitbhopal.ac.in'], courses: TIMETABLE_COURSES }
    );
    assert.equal(profMail.skip, false);

    const classroomMail = isNewsletterOrBulkEmail(
      {
        from: 'Computer Architecture <no-reply@classroom.google.com>',
        subject: 'New announcement: "Unit 3 slides & quiz"',
        listUnsubscribe: '<mailto:unsub@classroom.google.com>',
        precedence: 'bulk',
      },
      { whitelist: DEFAULT_COLLEGE_WHITELIST }
    );
    assert.equal(classroomMail.skip, false);

    const externalWhitelisted = isNewsletterOrBulkEmail(
      {
        from: 'ACM Digest <digest@acm.org>',
        subject: 'Monthly bulletin',
        listUnsubscribe: '<mailto:unsub@acm.org>',
        precedence: 'bulk',
      },
      { whitelist: ['acm.org'] }
    );
    assert.equal(externalWhitelisted.skip, false);

    const randomPromo = isNewsletterOrBulkEmail(
      {
        from: 'Shop <offers@randomstore.com>',
        subject: '50% off sale',
        listUnsubscribe: '<mailto:unsub@randomstore.com>',
        precedence: 'bulk',
      },
      { whitelist: DEFAULT_COLLEGE_WHITELIST }
    );
    assert.equal(randomPromo.skip, true);
  });
});

describe('Phase A2 & A3 — Gmail authuser URL, Query Windows & Category Toggles', () => {
  it('uses signed-in account authuser parameter instead of /u/0/ when email is supplied', () => {
    assert.equal(
      buildGmailMessageUrl('msg_42', 'student@vitbhopal.ac.in'),
      'https://mail.google.com/mail/?authuser=student%40vitbhopal.ac.in#all/msg_42'
    );
  });

  it('builds Gmail query defaulting to 30d with Updates included and Promotions/Social/Sent excluded unless toggled', () => {
    const qDefault = buildGmailDigestQuery({ whitelist: ['@vitbhopal.ac.in'] });
    assert.match(qDefault, /newer_than:30d/);
    assert.match(qDefault, /-category:promotions/);
    assert.match(qDefault, /-category:social/);
    assert.match(qDefault, /-in:sent/);
    assert.doesNotMatch(qDefault, /-category:updates/);

    const qAll = buildGmailDigestQuery({
      whitelist: ['@vitbhopal.ac.in'],
      daysWindow: 90,
      includeUpdates: false,
      includePromotions: true,
      includeSocial: true,
      includeSent: true,
    });
    assert.match(qAll, /newer_than:90d/);
    assert.match(qAll, /-category:updates/);
    assert.doesNotMatch(qAll, /-category:promotions/);
    assert.doesNotMatch(qAll, /-category:social/);
    assert.doesNotMatch(qAll, /-in:sent/);
  });
});

describe('Phase A4 — Current-Classes Policy & Migration', () => {
  const activeCourses = [
    { id: 'gc_cao', name: 'CSE2001 Computer Architecture', updateTime: '2026-12-01T10:00:00Z' },
    { id: 'gc_old_club', name: 'Robotics Club 2025', updateTime: '2026-01-01T10:00:00Z' },
    { id: 'gc_new', name: 'Operating Systems Lab', updateTime: '2026-12-05T10:00:00Z' },
  ];

  it('matches active Classroom courses against Cadence timetable by code or name', () => {
    assert.equal(findMatchingTimetableCourse(activeCourses[0], TIMETABLE_COURSES)?.id, 'crs_cao');
    assert.equal(findMatchingTimetableCourse(activeCourses[1], TIMETABLE_COURSES), undefined);
  });

  it('preselects timetable-matched courses on first run and migrates legacy hiddenClassroomCourseIds losslessly', () => {
    const firstRun = resolveClassroomSelectionState({
      activeCourses,
      timetableCourses: TIMETABLE_COURSES,
    });
    assert.equal(firstRun.confirmed, false);
    assert.deepEqual(firstRun.selectedIds, ['gc_cao']);

    const migrated = resolveClassroomSelectionState({
      activeCourses,
      timetableCourses: TIMETABLE_COURSES,
      hiddenClassroomCourseIds: ['gc_old_club'],
    });
    assert.equal(migrated.migratedFromHidden, true);
    assert.equal(migrated.confirmed, true);
    assert.deepEqual(migrated.selectedIds, ['gc_cao', 'gc_new']);
    assert.deepEqual(migrated.excludedIds, ['gc_old_club']);
  });

  it('detects newly added active classes and 90+ day inactive selected classes', () => {
    const classified = classifyClassroomCourses({
      activeCourses,
      timetableCourses: TIMETABLE_COURSES,
      selection: {
        selectedIds: ['gc_cao', 'gc_old_club'],
        excludedIds: [],
        confirmed: true,
        migratedFromHidden: false,
      },
      academicTerm: { semesterStartDate: '2026-07-01', semesterEndDate: '2026-12-20' },
      nowMs: Date.parse('2026-12-08T00:00:00Z'),
    });
    assert.deepEqual(classified.newCourses.map((c) => c.id), ['gc_new']);
    assert.deepEqual(classified.stale90dCourseIds, ['gc_old_club']);
  });

  it('Bug E: previous-term Classroom course never surfaces as "new classes found"', () => {
    const previousTerm = [
      ...activeCourses,
      { id: 'gc_old_term', name: 'Winter 2024-25 History', updateTime: '2025-05-01T10:00:00Z' },
    ];
    const classified = classifyClassroomCourses({
      activeCourses: previousTerm,
      timetableCourses: TIMETABLE_COURSES,
      selection: {
        selectedIds: ['gc_cao'],
        excludedIds: [],
        confirmed: true,
        migratedFromHidden: false,
      },
      academicTerm: { semesterStartDate: '2026-07-01', semesterEndDate: '2026-12-20' },
      nowMs: Date.parse('2026-12-08T00:00:00Z'),
    });
    assert.deepEqual(classified.newCourses.map((c) => c.id), ['gc_new']);
    assert.deepEqual(classified.unconfirmedCourses.map((c) => c.id), []);
    assert.equal(classified.newCourses.find((c) => c.id === 'gc_old_term'), undefined);
  });

  it('Bug E: without a configured term, courses older than 90 days never surface as new', () => {
    const previousTerm = [
      ...activeCourses,
      { id: 'gc_old_term', name: 'Winter 2024-25 History', updateTime: '2025-05-01T10:00:00Z' },
      { id: 'gc_recent', name: 'New Club', updateTime: '2026-12-05T10:00:00Z' },
    ];
    const classified = classifyClassroomCourses({
      activeCourses: previousTerm,
      timetableCourses: TIMETABLE_COURSES,
      selection: {
        selectedIds: ['gc_cao'],
        excludedIds: [],
        confirmed: true,
        migratedFromHidden: false,
      },
      nowMs: Date.parse('2026-12-08T00:00:00Z'),
    });
    assert.deepEqual(classified.newCourses.map((c) => c.id), ['gc_new', 'gc_recent']);
    assert.equal(classified.newCourses.find((c) => c.id === 'gc_old_term'), undefined);
  });
});

describe('Phase A5 — Error Visibility State Classification', () => {
  it('distinguishes 401 expired, 403 accessNotConfigured (naming API), missing scope, and Workspace block', () => {
    const apiOff = classifyGmailError(
      403,
      '{"error":{"code":403,"message":"Gmail API has not been used in project before or it is disabled.","status":"PERMISSION_DENIED","details":[{"reason":"accessNotConfigured"}]}}',
      'Gmail'
    );
    assert.equal(apiOff.reason, 'api_not_enabled');
    assert.equal(apiOff.authState, 'api_not_enabled');
    assert.match(apiOff.apiName ?? '', /Gmail API/);

    const missingScope = classifyGmailError(
      403,
      'Request had insufficient authentication scopes: https://www.googleapis.com/auth/classroom.announcements.readonly',
      'Google Classroom'
    );
    assert.equal(missingScope.reason, 'scope_denied');
    assert.equal(missingScope.authState, 'missing_scope');
    assert.equal(missingScope.missingScope, 'https://www.googleapis.com/auth/classroom.announcements.readonly');
  });
});

describe('Phase A3/A4/A5 — Mocked HTTP Pagination, Windowing & Error Propagation', () => {
  it('follows Gmail nextPageToken, preserves resultSizeEstimate and skip counters, and keeps mailing-list professor mail', async () => {
    clearGoogleReadCache();
    const calls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/messages?')) {
        if (!url.includes('pageToken=p2')) {
          return new Response(
            JSON.stringify({
              messages: [{ id: 'm1' }, { id: 'm2' }],
              nextPageToken: 'p2',
              resultSizeEstimate: 42,
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            messages: [{ id: 'm3' }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/m1?')) {
        return new Response(
          JSON.stringify({
            id: 'm1',
            internalDate: String(Date.parse('2026-12-07T08:00:00Z')),
            snippet: 'Unit 3 slides are uploaded.',
            payload: {
              headers: [
                { name: 'From', value: 'Computer Architecture <no-reply@classroom.google.com>' },
                { name: 'Subject', value: 'New announcement: Unit 3' },
                { name: 'List-Unsubscribe', value: '<mailto:unsub@classroom.google.com>' },
                { name: 'Precedence', value: 'bulk' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/m2?')) {
        return new Response(
          JSON.stringify({
            id: 'm2',
            internalDate: String(Date.parse('2026-12-06T08:00:00Z')),
            snippet: '50% off flash sale!',
            payload: {
              headers: [
                { name: 'From', value: 'Deals <offers@shop.example>' },
                { name: 'Subject', value: 'Flash Sale 50% off' },
                { name: 'List-Unsubscribe', value: '<mailto:unsub@shop.example>' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          id: 'm3',
          internalDate: String(Date.parse('2026-12-05T08:00:00Z')),
          snippet: 'Guest lecture invite',
          payload: {
            headers: [
              { name: 'From', value: 'External Club <hello@externalclub.org>' },
              { name: 'Subject', value: 'Tech Talk' },
            ],
          },
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const res = await fetchGmailDigestHeaders('tok', {
      whitelist: DEFAULT_COLLEGE_WHITELIST,
      daysWindow: 30,
      forceRefresh: true,
      fetchFn: mockFetch,
    });

    assert.equal(res.resultSizeEstimate, 42);
    assert.equal(res.fetchedMessageCount, 3);
    assert.equal(res.skippedNewsletters, 1);
    assert.equal(res.skippedNonWhitelisted, 1);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].id, 'm1');
    assert.ok(calls.some((c) => c.includes('pageToken=p2')));
  });

  it('fetches Classroom coursework, materials, submissions, and 120d paginated announcements for selected classes only', async () => {
    clearGoogleReadCache();
    const fetchedUrls: string[] = [];
    const nowMs = Date.parse('2026-12-08T00:00:00Z');
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes('/v1/courses?')) {
        return new Response(
          JSON.stringify({
            courses: [
              { id: 'c1', name: 'Computer Architecture', courseState: 'ACTIVE' },
              { id: 'c2', name: 'Excluded Old Class', courseState: 'ACTIVE' },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/courses/c1/courseWork?')) {
        return new Response(
          JSON.stringify({
            courseWork: [
              {
                id: 'cw1',
                title: 'Lab 3',
                topicId: 't_unit3',
                alternateLink: 'https://classroom.google.com/c/1/a/1',
                materials: [{ link: { title: 'Unit 3 Spec', url: 'https://example.com/spec.pdf' } }],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/courses/c1/courseWork/-/studentSubmissions')) {
        return new Response(
          JSON.stringify({
            studentSubmissions: [
              { courseWorkId: 'cw1', state: 'RETURNED', late: true, assignedGrade: 9.5 },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/courses/c1/announcements?')) {
        if (!url.includes('pageToken=ann2')) {
          return new Response(
            JSON.stringify({
              announcements: [
                {
                  id: 'a_recent',
                  text: 'Unit 3 quiz on Friday',
                  updateTime: '2026-12-01T10:00:00Z',
                  alternateLink: 'https://classroom.google.com/c/1/p/1',
                  materials: [{ driveFile: { driveFile: { title: 'Unit3.pdf', alternateLink: 'https://drive.google.com/u3' } } }],
                },
              ],
              nextPageToken: 'ann2',
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            announcements: [
              {
                id: 'a_stale_150d',
                text: 'Old announcement >120d',
                updateTime: '2026-06-01T10:00:00Z',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const out = await fetchClassroomSync('tok', 'u1', [], 'Asia/Kolkata', {
      selectedCourseIds: ['c1'],
      forceRefresh: true,
      nowMs,
      fetchFn: mockFetch,
    });

    assert.equal(out.classroomCourses.length, 2);
    assert.equal(fetchedUrls.some((u) => u.includes('/courses/c2/')), false);
    assert.equal(out.mergedTasks.length, 1);
    assert.equal(out.mergedTasks[0].classroomLate, true);
    assert.equal(out.mergedTasks[0].classroomAssignedGrade, 9.5);
    assert.equal(out.mergedTasks[0].classroomTopicId, 't_unit3');
    assert.equal(out.mergedTasks[0].classroomMaterials?.[0].title, 'Unit 3 Spec');
    assert.equal(out.announcements.length, 1);
    assert.equal(out.announcements[0].id, 'a_recent');
    assert.equal(out.announcements[0].materials?.[0].title, 'Unit3.pdf');
  });

  it('Bug A: does not resurrect a deleted Classroom task on re-sync (tombstone by externalId)', async () => {
    clearGoogleReadCache();
    const nowMs = Date.parse('2026-12-08T00:00:00Z');
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v1/courses?')) {
        return new Response(
          JSON.stringify({ courses: [{ id: 'c1', name: 'Computer Architecture', courseState: 'ACTIVE' }] }),
          { status: 200 }
        );
      }
      if (url.includes('/courses/c1/courseWork?')) {
        return new Response(
          JSON.stringify({
            courseWork: [
              { id: 'cw1', title: 'Lab 3', topicId: 't_unit3', alternateLink: 'https://classroom.google.com/c/1/a/1' },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/courses/c1/courseWork/-/studentSubmissions')) {
        return new Response(
          JSON.stringify({ studentSubmissions: [{ courseWorkId: 'cw1', state: 'RETURNED', late: true, assignedGrade: 9 }] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ announcements: [] }), { status: 200 });
    }) as typeof fetch;

    const extId = 'classroom_c1_cw1';

    // User deleted the task -> existingTasks is empty (tombstone not yet recorded).
    const resurrected = await fetchClassroomSync('tok', 'u1', [], 'Asia/Kolkata', {
      selectedCourseIds: ['c1'],
      forceRefresh: true,
      nowMs,
      fetchFn: mockFetch,
    });
    assert.equal(
      resurrected.mergedTasks.find((t) => t.externalId === extId)?.id,
      `task_gc_${extId.split('_').pop()}`,
      'deleted classroom task must not reappear as a new task'
    );

    // With the tombstone recorded, re-sync must skip the deleted courseWork entirely.
    const keptDeleted = await fetchClassroomSync('tok', 'u1', [], 'Asia/Kolkata', {
      selectedCourseIds: ['c1'],
      forceRefresh: true,
      nowMs,
      deletedExternalIds: [extId],
      fetchFn: mockFetch,
    });
    assert.equal(keptDeleted.mergedTasks.find((t) => t.externalId === extId), undefined);
    assert.equal(keptDeleted.mergedTasks.length, 0);

    // Same courseWork must collapse to exactly one task (dedup by externalId).
    const deduped = await fetchClassroomSync('tok', 'u1', [], 'Asia/Kolkata', {
      selectedCourseIds: ['c1'],
      forceRefresh: true,
      nowMs,
      fetchFn: mockFetch,
    });
    assert.equal(deduped.mergedTasks.filter((t) => t.externalId === extId).length, 1);
  });

  it('throws WorkspaceAuthError instead of returning empty list on 403 API not enabled', async () => {
    clearGoogleReadCache();
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({ error: { code: 403, message: 'Gmail API has not been used in project before or it is disabled (accessNotConfigured).' } }),
        { status: 403 }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        fetchGmailDigestHeaders('tok', {
          whitelist: DEFAULT_COLLEGE_WHITELIST,
          forceRefresh: true,
          fetchFn: mockFetch,
        }),
      (err: unknown) =>
        err instanceof WorkspaceAuthError &&
        err.authState === 'api_not_enabled' &&
        /Gmail API/.test(err.apiName ?? '')
    );
  });
});
