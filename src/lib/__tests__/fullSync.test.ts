import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { runFullSync, type FullSyncStore } from '../../services/fullSync';
import type { MailMessageDoc, SyncCursor, SyncStateDoc } from '../../types/cadence';

// ---------- mocked fetch ----------

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface MockGmail {
  profileHistoryId?: string;
  listPages?: Array<{ ids: string[]; nextPageToken?: string }>;
  historyPages?: Array<
    | { added: string[]; deleted?: string[]; historyId?: string; nextPageToken?: string }
    | { status: number }
  >;
  meta?: Record<string, { from: string; subject: string; extraHeaders?: Record<string, string> }>;
  /** Per-message-id HTTP status override for the metadata endpoint (e.g. 401, 404, 429). */
  metaStatus?: Record<string, number>;
  /** Force every Classroom endpoint to return this status (e.g. 401 auth error). */
  classroomStatus?: number;
}

function makeMeta(id: string, m: { from: string; subject: string; extraHeaders?: Record<string, string> }) {
  const headers = [
    { name: 'From', value: m.from },
    { name: 'Subject', value: m.subject },
    ...Object.entries(m.extraHeaders ?? {}).map(([name, value]) => ({ name, value })),
  ];
  return {
    id,
    threadId: `t_${id}`,
    labelIds: ['INBOX'],
    snippet: `snippet ${id}`,
    internalDate: String(Date.parse('2026-01-15T10:00:00Z')),
    payload: { headers },
  };
}

function mockFetch(
  gmail: MockGmail,
  classroom?: {
    courseId?: string;
    courses?: Array<{ id: string; name: string; courseState?: string; updateTime?: string }>;
    announcements?: unknown[];
    courseWork?: unknown[];
  },
  recordedUrls?: string[]
): typeof fetch {
  let listCall = 0;
  let historyCall = 0;
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    recordedUrls?.push(url);
    if (url.includes('/profile')) {
      return jsonResponse({ historyId: gmail.profileHistoryId ?? 'h100', emailAddress: 'me@vitbhopal.ac.in' });
    }
    if (url.includes('/history')) {
      const page = gmail.historyPages?.[historyCall];
      historyCall += 1;
      if (!page) return jsonResponse({ history: [], historyId: gmail.profileHistoryId ?? 'h100' });
      if ('status' in page) return jsonResponse({ error: { message: 'Requested entity was not found.' } }, page.status);
      return jsonResponse({
        history: [
          {
            id: 'h1',
            messagesAdded: page.added.map((id) => ({ message: { id, threadId: `t_${id}` } })),
            messagesDeleted: (page.deleted ?? []).map((id) => ({ message: { id, threadId: `t_${id}` } })),
          },
        ],
        historyId: page.historyId ?? gmail.profileHistoryId ?? 'h100',
        nextPageToken: page.nextPageToken,
      });
    }
    if (/\/messages\/[^/?]+\?/.test(url)) {
      const id = decodeURIComponent(url.split('/messages/')[1].split('?')[0]);
      const forced = gmail.metaStatus?.[id];
      if (forced) return jsonResponse({ error: { message: `forced ${forced}` } }, forced);
      const m = gmail.meta?.[id];
      if (!m) return jsonResponse({ error: { message: 'not found' } }, 404);
      return jsonResponse(makeMeta(id, m));
    }
    if (url.includes('/messages?')) {
      const page = gmail.listPages?.[listCall] ?? { ids: [], nextPageToken: undefined };
      listCall += 1;
      return jsonResponse({
        messages: page.ids.map((id) => ({ id })),
        nextPageToken: page.nextPageToken,
        resultSizeEstimate: page.ids.length,
      });
    }
    // Classroom
    if (gmail.classroomStatus) {
      return jsonResponse({ error: { message: 'classroom failure', errors: [{ reason: 'authError' }] } }, gmail.classroomStatus);
    }
    if (url.includes('/announcements')) {
      return jsonResponse({ announcements: classroom?.announcements ?? [] });
    }
    if (url.includes('/courseWork/-/studentSubmissions')) {
      return jsonResponse({ studentSubmissions: [] });
    }
    if (url.includes('/courseWork')) {
      return jsonResponse({ courseWork: classroom?.courseWork ?? [] });
    }
    if (url.includes('/courses?')) {
      return jsonResponse({
        courses:
          classroom?.courses ??
          [
            { id: classroom?.courseId ?? 'c1', name: 'CS101', courseState: 'ACTIVE', updateTime: '2026-01-01T00:00:00Z' },
          ],
      });
    }
    return jsonResponse({ error: { message: `unmocked ${url}` } }, 500);
  }) as typeof fetch;
}

// ---------- in-memory store ----------

function makeStore(initial?: Partial<SyncStateDoc>) {
  const state: { cursors: Record<string, SyncCursor> } = { cursors: initial?.cursors ?? {} };
  const mail = new Map<string, MailMessageDoc>();
  const posts = new Map<string, unknown>();
  const removed: string[] = [];
  const store: FullSyncStore = {
    readState: async () => ({
      ownerId: 'u1',
      cursors: state.cursors,
      updatedAtUtc: '2026-01-01T00:00:00Z',
      schemaVersion: 1,
    }),
    writeState: async (_uid, cursors, usage) => {
      state.cursors = cursors;
      (state as { usage?: unknown }).usage = usage;
    },
    writeMail: async (_uid, docs) => {
      for (const d of docs) mail.set(d.id, d);
      return docs.length;
    },
    writePosts: async (_uid, docs) => {
      for (const d of docs) posts.set(d.id, d);
      return docs.length;
    },
    markMailRemoved: async (_uid, ids) => {
      for (const id of ids) {
        removed.push(id);
        const doc = mail.get(id);
        if (doc) mail.set(id, { ...doc, removedAtUtc: '2026-02-01T00:00:00Z' });
      }
    },
    getMail: async (_uid, id) => mail.get(id) ?? null,
  };
  return { store, state, mail, posts, removed };
}

const OWNER = 'u1';
const WHITELIST = ['@vitbhopal.ac.in', 'classroom.google.com'];
const baseParams = {
  accessToken: 'tok',
  ownerId: OWNER,
  whitelist: WHITELIST,
  nowMs: Date.parse('2026-02-01T12:00:00Z'),
};

describe('runFullSync — gmail backfill', () => {
  it('fresh run lists, fetches metadata, writes whitelisted docs, completes cursor', async () => {
    const { store, state, mail } = makeStore();
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h100',
        listPages: [{ ids: ['m1', 'm2'] }],
        meta: {
          m1: { from: 'Prof Rao <rao@vitbhopal.ac.in>', subject: 'Assignment 3 due' },
          m2: { from: 'Exam Cell <exam@vitbhopal.ac.in>', subject: 'Mid-sem schedule' },
        },
      }),
      store,
      classroom: { enabled: false },
    });
    assert.equal(res.ok, true);
    assert.equal(mail.size, 2);
    assert.equal(mail.get('m1')?.whitelisted, true);
    assert.equal(mail.get('m1')?.senderCategory, 'Professor');
    assert.equal(res.gmail?.mode, 'backfill');
    const cur = state.cursors['gmail'];
    assert.equal(cur?.backfillComplete, true);
    assert.equal(cur?.historyId, 'h100');
    assert.equal(cur?.failCount, 0);
  });

  it('marks bulk/newsletter senders as skipped with reason', async () => {
    const { store, mail } = makeStore();
    await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h1',
        listPages: [{ ids: ['n1'] }],
        meta: {
          n1: {
            from: 'News <newsletter@example.com>',
            subject: 'Weekly digest',
            extraHeaders: { 'List-Unsubscribe': '<mailto:u@example.com>' },
          },
        },
      }),
      store,
      classroom: { enabled: false },
    });
    const doc = mail.get('n1');
    assert.equal(doc?.whitelisted, false);
    assert.ok(doc?.bulkSkippedReason);
  });

  it('never stores OTP/security-code mail; counts it as skippedOtp', async () => {
    const { store, mail, state } = makeStore();
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h1',
        listPages: [{ ids: ['otp1', 'keep1'] }],
        meta: {
          otp1: {
            from: 'Bank Alerts <alerts@bank.example>',
            subject: 'Your OTP is 483920',
            extraHeaders: {},
          },
          keep1: { from: 'Prof Rao <rao@vitbhopal.ac.in>', subject: 'Assignment 3 due' },
        },
      }),
      store,
      classroom: { enabled: false },
    });
    assert.equal(res.ok, true);
    assert.equal(mail.has('otp1'), false, 'OTP mail must not be stored');
    assert.equal(mail.has('keep1'), true);
    assert.equal(res.gmail?.skippedOtp, 1);
    const cur = state.cursors['gmail'];
    assert.equal(cur?.lastRunStats?.skippedOtp, 1);
    assert.equal(cur?.lastRunStats?.gmailEstimate !== undefined, true);
  });

  it('keeps professor mail that mentions OTP without a digit code', async () => {
    const { store, mail } = makeStore();
    await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h1',
        listPages: [{ ids: ['p1'] }],
        meta: {
          p1: {
            from: 'Prof Rao <rao@vitbhopal.ac.in>',
            subject: 'Never share your OTP with anyone',
            extraHeaders: {},
          },
        },
      }),
      store,
      classroom: { enabled: false },
    });
    const doc = mail.get('p1');
    assert.ok(doc, 'professor mail stored');
  });

  it('records estimated Firestore usage on syncState', async () => {
    const { store, state } = makeStore();
    await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h1',
        listPages: [{ ids: ['m1'] }],
        meta: { m1: { from: 'a@vitbhopal.ac.in', subject: 's' } },
      }),
      store,
      classroom: { enabled: false },
    });
    const usage = (state as { usage?: { reads: number; writes: number; date: string } }).usage;
    assert.ok(usage, 'usage estimate persisted');
    assert.ok(usage!.reads >= 1);
    assert.ok(usage!.writes >= 2, 'state write + doc write counted');
  });

  it('cancel mid-backfill keeps a resumable cursor', async () => {
    const { store, state, mail } = makeStore();
    const ids = Array.from({ length: 8 }, (_, i) => `c${i}`);
    const meta: MockGmail['meta'] = {};
    for (const id of ids) meta![id] = { from: 'p@vitbhopal.ac.in', subject: 'HW' };
    let cancelled = false;
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h9',
        listPages: [
          { ids: ids.slice(0, 4), nextPageToken: 'p2' },
          { ids: ids.slice(4) },
        ],
        meta,
      }),
      store,
      classroom: { enabled: false },
      isCancelled: () => {
        if (!cancelled && mail.size >= 4) cancelled = true;
        return cancelled;
      },
    });
    assert.equal(res.cancelled, true);
    const cur = state.cursors['gmail'];
    assert.equal(cur?.backfillComplete, false, 'cursor stays resumable');
    assert.ok(cur?.pageToken === 'p2' || cur?.pageToken === null);
  });

  it('respects soft cap: capped run persists pageToken, next run resumes', async () => {
    const { store, state, mail } = makeStore();
    const ids = Array.from({ length: 6 }, (_, i) => `m${i}`);
    const meta: MockGmail['meta'] = {};
    for (const id of ids) meta![id] = { from: 'Prof <p@vitbhopal.ac.in>', subject: 'HW' };
    const gmail: MockGmail = {
      profileHistoryId: 'h9',
      listPages: [{ ids: ids.slice(0, 4), nextPageToken: 'p2' }, { ids: ids.slice(4) }],
      meta,
    };
    const fetchFn = mockFetch(gmail);
    const r1 = await runFullSync({ ...baseParams, fetchFn, store, maxDocsPerRun: 3, classroom: { enabled: false } });
    assert.equal(r1.gmail?.capped, true);
    assert.equal(state.cursors['gmail']?.pageToken, 'p2');
    assert.equal(state.cursors['gmail']?.backfillComplete, false);

    const r2 = await runFullSync({ ...baseParams, fetchFn, store, maxDocsPerRun: 3, classroom: { enabled: false } });
    assert.equal(r2.gmail?.mode, 'backfill');
    assert.equal(state.cursors['gmail']?.backfillComplete, true);
    assert.equal(mail.size, 6);
  });
});

describe('runFullSync — gmail incremental', () => {
  function seededStore() {
    const { store, state, mail, removed } = makeStore();
    state.cursors['gmail'] = {
      historyId: 'h50',
      backfillComplete: true,
      failCount: 0,
      lastSyncCompletedAtUtc: '2026-01-31T00:00:00Z',
    };
    mail.set('old1', {
      ownerId: OWNER, id: 'old1', from: 'a@vitbhopal.ac.in', subject: 's', snippet: '',
      receivedAtUtc: '2026-01-01T00:00:00Z', labelIds: [], whitelisted: true,
      senderCategory: 'College', firstSeenAtUtc: '2026-01-01T00:00:00Z',
      updatedAtUtc: '2026-01-01T00:00:00Z', schemaVersion: 1,
    });
    return { store, state, mail, removed };
  }

  it('history.list adds new mail and marks deletions removed', async () => {
    const { store, state, mail, removed } = seededStore();
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h60',
        historyPages: [{ added: ['n1'], deleted: ['old1'], historyId: 'h60' }],
        meta: { n1: { from: 'Prof <p@vitbhopal.ac.in>', subject: 'New HW' } },
      }),
      store,
      classroom: { enabled: false },
    });
    assert.equal(res.gmail?.mode, 'incremental');
    assert.equal(mail.has('n1'), true);
    assert.deepEqual(removed, ['old1']);
    assert.equal(mail.get('old1')?.removedAtUtc !== undefined, true);
    assert.equal(state.cursors['gmail']?.historyId, 'h60');
  });

  it('expired historyId (404) falls back to backfill', async () => {
    const { store, state } = seededStore();
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h200',
        historyPages: [{ status: 404 }],
        listPages: [{ ids: ['b1'] }],
        meta: { b1: { from: 'a@vitbhopal.ac.in', subject: 'Backfill' } },
      }),
      store,
      classroom: { enabled: false },
    });
    assert.equal(res.gmail?.mode, 'backfill');
    assert.equal(state.cursors['gmail']?.historyId, 'h200');
    assert.equal(state.cursors['gmail']?.backfillComplete, true);
  });

  it('skips rewriting unchanged docs and preserves AI verdicts on re-fetch', async () => {
    const { store, state, mail } = seededStore();
    // Stored doc identical to what the builder will produce for m1, plus an
    // AI verdict and opened stamp that must survive the re-fetch.
    mail.set('m1', {
      ownerId: OWNER,
      id: 'm1',
      threadId: 't_m1',
      from: 'Prof <p@vitbhopal.ac.in>',
      fromEmail: 'p@vitbhopal.ac.in',
      fromDomain: 'vitbhopal.ac.in',
      subject: 'HW',
      snippet: 'snippet m1',
      receivedAtUtc: '2026-01-15T10:00:00.000Z',
      labelIds: ['INBOX'],
      whitelisted: true,
      senderCategory: 'Professor',
      classification: 'ai',
      classificationReason: 'whitelist_match',
      aiCategory: 'assignment',
      aiActionable: true,
      aiClassifiedAtUtc: '2026-01-20T00:00:00Z',
      openedAtUtc: '2026-01-21T00:00:00Z',
      firstSeenAtUtc: '2026-01-15T10:00:00Z',
      updatedAtUtc: '2026-01-15T10:00:00Z',
      schemaVersion: 1,
    });
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h60',
        historyPages: [{ added: ['m1'], historyId: 'h60' }],
        meta: { m1: { from: 'Prof <p@vitbhopal.ac.in>', subject: 'HW' } },
      }),
      store,
      classroom: { enabled: false },
    });
    assert.equal(res.gmail?.mode, 'incremental');
    assert.equal(res.gmail?.written, 0, 'unchanged doc must not be rewritten');
    const after = mail.get('m1')!;
    assert.equal(after.aiClassifiedAtUtc, '2026-01-20T00:00:00Z');
    assert.equal(after.aiActionable, true);
    assert.equal(after.classification, 'ai');
    assert.equal(after.openedAtUtc, '2026-01-21T00:00:00Z');
  });
});

describe('runFullSync — classroom', () => {
  it('writes posts and stores per-course watermark; second run filters by watermark', async () => {
    const { store, state, posts } = makeStore();
    const classroom = {
      announcements: [
        { id: 'a1', text: 'Class cancelled Friday', creationTime: '2026-01-20T00:00:00Z', updateTime: '2026-01-20T00:00:00Z' },
      ],
      courseWork: [
        { id: 'w1', title: 'Lab 4', updateTime: '2026-01-21T00:00:00Z', dueDate: { year: 2026, month: 2, day: 1 } },
      ],
    };
    const fetchFn = mockFetch({ profileHistoryId: 'h1', listPages: [{ ids: [] }] }, classroom);
    const r1 = await runFullSync({ ...baseParams, fetchFn, store, gmail: { enabled: false } });
    assert.equal(r1.classroom?.coursesSynced, 1);
    assert.equal(posts.size, 2);
    const wm = state.cursors['classroom']?.watermarks?.['c1'];
    assert.ok(wm);

    // Second run: same items are now <= watermark → filtered out.
    const r2 = await runFullSync({ ...baseParams, fetchFn, store, gmail: { enabled: false } });
    assert.equal(r2.classroom?.fetched, 0);
    assert.equal(posts.size, 2);
  });

  it('never fetches or stores posts for ARCHIVED or hidden/excluded courses', async () => {
    const { store, posts } = makeStore();
    const recordedUrls: string[] = [];
    const classroom = {
      courses: [
        { id: 'c1', name: 'CS101', courseState: 'ACTIVE', updateTime: '2026-01-01T00:00:00Z' },
        { id: 'c2', name: 'Old Class', courseState: 'ARCHIVED', updateTime: '2026-01-01T00:00:00Z' },
        { id: 'c3', name: 'Hidden Class', courseState: 'ACTIVE', updateTime: '2026-01-01T00:00:00Z' },
      ],
      announcements: [
        { id: 'a1', text: 'Only from c1', creationTime: '2026-01-20T00:00:00Z', updateTime: '2026-01-20T00:00:00Z' },
      ],
      courseWork: [],
    };
    const fetchFn = mockFetch({ profileHistoryId: 'h1', listPages: [{ ids: [] }] }, classroom, recordedUrls);
    const res = await runFullSync({
      ...baseParams,
      fetchFn,
      store,
      gmail: { enabled: false },
      classroom: { hiddenCourseIds: ['c3'] },
    });
    assert.equal(res.classroom?.coursesSynced, 1);
    assert.ok(recordedUrls.some((u) => u.includes('/courses/c1/')));
    assert.equal(recordedUrls.some((u) => u.includes('/courses/c2/')), false, 'ARCHIVED course endpoints must never be fetched');
    assert.equal(recordedUrls.some((u) => u.includes('/courses/c3/')), false, 'hidden course endpoints must never be fetched');
    for (const p of posts.values() as Iterable<{ courseId: string }>) {
      assert.equal(p.courseId, 'c1');
    }
  });

  it('with selectedCourseIds, only those ACTIVE courses are fetched', async () => {
    const { store } = makeStore();
    const recordedUrls: string[] = [];
    const classroom = {
      courses: [
        { id: 'c1', name: 'CS101', courseState: 'ACTIVE', updateTime: '2026-01-01T00:00:00Z' },
        { id: 'c9', name: 'Other', courseState: 'ACTIVE', updateTime: '2026-01-01T00:00:00Z' },
      ],
      announcements: [],
      courseWork: [],
    };
    const fetchFn = mockFetch({ profileHistoryId: 'h1', listPages: [{ ids: [] }] }, classroom, recordedUrls);
    const res = await runFullSync({
      ...baseParams,
      fetchFn,
      store,
      gmail: { enabled: false },
      classroom: { selectedCourseIds: ['c1'] },
    });
    assert.equal(res.classroom?.coursesSynced, 1);
    assert.equal(recordedUrls.some((u) => u.includes('/courses/c9/')), false);
  });
});

describe('runFullSync — auth failure resilience (Bug B)', () => {
  it('classroom auth error still writes syncState with lastError and partial gmail progress', async () => {
    const { store, state, mail } = makeStore();
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch(
        {
          profileHistoryId: 'h1',
          listPages: [{ ids: ['g1'] }],
          meta: { g1: { from: 'a@vitbhopal.ac.in', subject: 's' } },
          classroomStatus: 401,
        },
        undefined
      ),
      store,
    });
    assert.equal(res.ok, false);
    assert.equal(res.classroom?.mode, 'error');
    assert.ok(res.classroom?.error);
    // syncState MUST exist even though the classroom leg auth-failed.
    const cur = state.cursors['classroom'];
    assert.ok(cur, 'classroom cursor persisted');
    assert.equal(cur?.failCount, 1);
    assert.ok(cur?.lastError);
    assert.equal(state.cursors['gmail']?.backfillComplete, true);
    assert.equal(mail.size, 1, 'gmail docs written before classroom failure are kept');
  });

  it('gmail metadata 401 aborts the run: backfill NOT marked complete, error persisted, state written', async () => {
    const { store, state, mail } = makeStore();
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h1',
        listPages: [{ ids: ['ok1', 'bad1', 'ok2'] }],
        meta: {
          ok1: { from: 'a@vitbhopal.ac.in', subject: 'one' },
          ok2: { from: 'b@vitbhopal.ac.in', subject: 'two' },
        },
        metaStatus: { bad1: 401 },
      }),
      store,
      classroom: { enabled: false },
    });
    assert.equal(res.ok, false);
    assert.ok(res.gmail?.error, 'gmail leg reports the auth error');
    const cur = state.cursors['gmail'];
    assert.ok(cur, 'gmail cursor persisted despite auth failure');
    assert.notEqual(cur?.backfillComplete, true, 'backfill must not complete with unfetched messages');
    assert.ok(cur?.lastError);
    assert.ok(cur?.failCount && cur.failCount >= 1);
  });

  it('gmail profile auth error still persists syncState (previously threw before writeState)', async () => {
    const { store, state } = makeStore();
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/profile')) {
        return jsonResponse({ error: { message: 'unauthorized' } }, 401);
      }
      return jsonResponse({ error: { message: 'unmocked' } }, 500);
    }) as typeof fetch;
    const res = await runFullSync({ ...baseParams, fetchFn, store, classroom: { enabled: false } });
    assert.equal(res.ok, false);
    assert.equal(res.gmail?.mode, 'error');
    assert.ok(state.cursors['gmail']?.lastError, 'lastError recorded on cursor');
  });

  it('non-fatal metadata failures (404 deleted messages) are counted as metaFailed, run completes', async () => {
    const { store, state } = makeStore();
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch({
        profileHistoryId: 'h1',
        listPages: [{ ids: ['live1', 'gone1'] }],
        meta: { live1: { from: 'a@vitbhopal.ac.in', subject: 's' } },
        // gone1 has no meta entry → 404 → non-fatal skip
      }),
      store,
      classroom: { enabled: false },
    });
    assert.equal(res.ok, true);
    assert.equal(res.gmail?.metaFailed, 1);
    assert.equal(state.cursors['gmail']?.lastRunStats?.metaFailed, 1);
    assert.equal(state.cursors['gmail']?.backfillComplete, true);
  });
});

describe('runFullSync — large-window coverage (mail hole regression)', () => {
  it('stores all docs for a ~224-message window (204 whitelisted + 20 skipped)', async () => {
    const { store, state, mail } = makeStore();
    // 3 list pages of ~100 ids → 224 total, matching a real 30-day window.
    const ids: string[] = [];
    const meta: MockGmail['meta'] = {};
    for (let i = 0; i < 204; i++) {
      const id = `w${i}`;
      ids.push(id);
      meta![id] = { from: `Sender ${i} <s${i}@vitbhopal.ac.in>`, subject: `Notice ${i}` };
    }
    for (let i = 0; i < 20; i++) {
      const id = `n${i}`;
      ids.push(id);
      meta![id] = {
        from: `News <news${i}@bulk.example>`,
        subject: `Digest ${i}`,
        extraHeaders: { 'List-Unsubscribe': '<mailto:x@bulk.example>' },
      };
    }
    const gmail: MockGmail = {
      profileHistoryId: 'h300',
      listPages: [
        { ids: ids.slice(0, 100), nextPageToken: 'p2' },
        { ids: ids.slice(100, 200), nextPageToken: 'p3' },
        { ids: ids.slice(200) },
      ],
      meta,
    };
    const res = await runFullSync({
      ...baseParams,
      fetchFn: mockFetch(gmail),
      store,
      classroom: { enabled: false },
    });
    assert.equal(res.ok, true);
    assert.equal(res.gmail?.mode, 'backfill');
    assert.equal(mail.size, 224, 'every listed message must produce a stored doc');
    const whitelisted = [...mail.values()].filter((d) => d.whitelisted).length;
    assert.equal(whitelisted, 204);
    assert.equal(res.gmail?.added, 224, 'every listed id counted');
    assert.equal(state.cursors['gmail']?.backfillComplete, true);
    assert.equal(typeof state.cursors['gmail']?.lastRunStats?.gmailEstimate, 'number');
  });

  it('interrupted backfill resumes from cursor and completes without duplicates', async () => {
    const { store, state, mail } = makeStore();
    const ids: string[] = [];
    const meta: MockGmail['meta'] = {};
    for (let i = 0; i < 50; i++) {
      const id = `r${i}`;
      ids.push(id);
      meta![id] = { from: 'a@vitbhopal.ac.in', subject: `HW ${i}` };
    }
    const gmail: MockGmail = {
      profileHistoryId: 'h400',
      listPages: [
        { ids: ids.slice(0, 30), nextPageToken: 'p2' },
        { ids: ids.slice(30) },
      ],
      meta,
    };
    // Run 1: metadata 401 on page-2 ids → abort, cursor keeps page-1 progress.
    const page2Ids = new Set(ids.slice(30));
    const metaStatus: Record<string, number> = {};
    for (const id of page2Ids) metaStatus[id] = 401;
    gmail.metaStatus = metaStatus;
    const fetchFn1 = mockFetch(gmail);
    const r1 = await runFullSync({ ...baseParams, fetchFn: fetchFn1, store, classroom: { enabled: false } });
    assert.equal(r1.ok, false);
    assert.equal(state.cursors['gmail']?.backfillComplete, false);
    const afterFail = mail.size;
    assert.ok(afterFail > 0 && afterFail < 50, `partial progress kept (${afterFail}/50)`);

    // Run 2: healthy fetch resumes and finishes the remaining ids.
    delete gmail.metaStatus;
    const r2 = await runFullSync({ ...baseParams, fetchFn: mockFetch(gmail), store, classroom: { enabled: false } });
    assert.equal(r2.ok, true);
    assert.equal(state.cursors['gmail']?.backfillComplete, true);
    assert.equal(mail.size, 50, 'resume completes the window exactly once');
  });
});
