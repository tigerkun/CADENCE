import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isGoogleCalendarWritesEnabled } from '../featureFlags';
import { createPersistentDailyAiQuota } from '../firestoreAiQuota';
import {
  MAX_VOICE_RECORD_SECONDS,
  isLikelyAudioFormatRejection,
  normalizeVoiceAudioMimeType,
  shouldAutoStopRecording,
  shouldUseMediaRecorderTimeslice,
} from '../voiceAudio';
import {
  BENCHMARK_COURSES,
  BENCHMARK_REFERENCE_NOW_ISO,
  VOICE_BENCHMARK_FIXTURES,
  scoreVoiceBenchmarkFixture,
} from '../voiceBenchmarkFixtures';
import { executeSingleMultimodalVoiceExtraction } from '../voiceExtraction';
import {
  buildOfflineTypedReviewItem,
  buildReviewItemsFromCandidates,
  extractSharedCaptureText,
  resolveCalendarAlertStartUtc,
  resolveReminderLaterThatDay,
  resolveVoiceCourseMatch,
  shouldAutoProcessOfflineQueue,
} from '../voiceReview';

/**
 * In-memory fake Firestore REST v1 server supporting beginTransaction, get, commit, rollback
 * so we can test server restarts, contention retries, cap enforcement, and IST date resets deterministically.
 */
function createMockFirestoreRestFetch(opts?: { failFirstCommitWith409?: boolean }) {
  const docs = new Map<string, Record<string, { stringValue?: string; integerValue?: string }>>();
  let txSeq = 0;
  let commitAttempts = 0;
  let failedOnce = false;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      return new Response(JSON.stringify({ error: 'Unauthenticated' }), { status: 401 });
    }

    if (url.endsWith(':beginTransaction') && method === 'POST') {
      txSeq += 1;
      return new Response(JSON.stringify({ transaction: `tx_${txSeq}` }), { status: 200 });
    }

    if (url.endsWith(':rollback') && method === 'POST') {
      return new Response('{}', { status: 200 });
    }

    if (url.endsWith(':commit') && method === 'POST') {
      commitAttempts += 1;
      if (opts?.failFirstCommitWith409 && !failedOnce) {
        failedOnce = true;
        return new Response(JSON.stringify({ error: 'ABORTED' }), { status: 409 });
      }
      const body = JSON.parse(String(init?.body || '{}')) as {
        writes?: Array<{
          update?: { name: string; fields: Record<string, { stringValue?: string; integerValue?: string }> };
        }>;
      };
      for (const w of body.writes ?? []) {
        if (w.update) {
          docs.set(w.update.name, w.update.fields);
        }
      }
      return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
    }

    if (url.endsWith(':batchGet') && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}')) as { documents?: string[] };
      const results = (body.documents ?? []).map((docPath) => {
        const existing = docs.get(docPath);
        if (!existing) return { missing: docPath };
        return { found: { name: docPath, fields: existing } };
      });
      return new Response(JSON.stringify(results), { status: 200 });
    }

    if (method === 'GET') {
      const marker = '/v1/';
      const idx = url.indexOf(marker);
      const docPath = url.slice(idx + marker.length).split('?')[0];
      const existing = docs.get(docPath);
      if (!existing) {
        return new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 });
      }
      return new Response(JSON.stringify({ name: docPath, fields: existing }), { status: 200 });
    }

    return new Response('Not Found', { status: 404 });
  };

  return { fetchImpl, docs, getCommitAttempts: () => commitAttempts };
}

describe('Adjustment #1 — Persistent Firestore Daily AI Call Counter', () => {
  it('persists counts across simulated server restarts, enforces cap, and resets on IST local date rollover', async () => {
    const mockFs = createMockFirestoreRestFetch();

    const day1Ms = Date.parse('2026-11-30T10:00:00.000Z'); // 15:30 IST on 2026-11-30
    const day2Ms = Date.parse('2026-11-30T19:00:00.000Z'); // 00:30 IST on 2026-12-01!

    // Server Instance 1 consumes 2 calls
    const server1 = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 3,
      alertThresholdRatio: 0.65,
      timeZone: 'Asia/Kolkata',
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      fetchImpl: mockFs.fetchImpl,
    });

    const r1 = await server1.consume({ uid: 'owner_1', idToken: 'tok_valid', authVia: 'firebase' }, day1Ms);
    assert.equal(r1.allowed, true);
    assert.equal(r1.usedToday, 1);
    assert.equal(r1.dateLocal, '2026-11-30');
    assert.equal(r1.source, 'firestore');
    assert.equal(r1.budgetAlertTriggered, false);

    const r2 = await server1.consume({ uid: 'owner_1', idToken: 'tok_valid', authVia: 'firebase' }, day1Ms);
    assert.equal(r2.allowed, true);
    assert.equal(r2.usedToday, 2);
    assert.equal(r2.budgetAlertTriggered, true);

    // Simulate a FULL SERVER RESTART: brand new quota instance pointing to same Firestore doc
    const server2 = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 3,
      alertThresholdRatio: 0.65,
      timeZone: 'Asia/Kolkata',
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      fetchImpl: mockFs.fetchImpl,
    });

    const statusAfterRestart = await server2.getStatus({ uid: 'owner_1', idToken: 'tok_valid' }, day1Ms);
    assert.equal(statusAfterRestart.usedToday, 2);
    assert.equal(statusAfterRestart.source, 'firestore');

    // 3rd call hits cap
    const r3 = await server2.consume({ uid: 'owner_1', idToken: 'tok_valid', authVia: 'firebase' }, day1Ms);
    assert.equal(r3.allowed, true);
    assert.equal(r3.usedToday, 3);

    // 4th call on same IST day is rejected (cap enforced!)
    const r4 = await server2.consume({ uid: 'owner_1', idToken: 'tok_valid', authVia: 'firebase' }, day1Ms);
    assert.equal(r4.allowed, false);
    assert.equal(r4.usedToday, 3);

    // Midnight IST rollover (still 2026-11-30 in UTC, already 2026-12-01 in Asia/Kolkata!) resets atomically to 1
    const rNextDay = await server2.consume({ uid: 'owner_1', idToken: 'tok_valid', authVia: 'firebase' }, day2Ms);
    assert.equal(rNextDay.allowed, true);
    assert.equal(rNextDay.usedToday, 1);
    assert.equal(rNextDay.dateLocal, '2026-12-01');
    assert.equal(rNextDay.source, 'firestore');
  });

  it('retries cleanly on Firestore 409 transaction contention', async () => {
    const mockFs = createMockFirestoreRestFetch({ failFirstCommitWith409: true });
    const quota = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 5,
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      fetchImpl: mockFs.fetchImpl,
    });

    const res = await quota.consume(
      { uid: 'owner_1', idToken: 'tok_valid', authVia: 'firebase' },
      Date.parse('2026-11-30T10:00:00.000Z')
    );
    assert.equal(res.allowed, true);
    assert.equal(res.usedToday, 1);
    assert.equal(res.source, 'firestore');
    assert.equal(mockFs.getCommitAttempts(), 2);
  });

  it('routes Shortcut-only calls through Firestore and holds the cap across a simulated restart (no disk fallback)', async () => {
    const mockFs = createMockFirestoreRestFetch();
    const dayMs = Date.parse('2026-11-30T10:00:00.000Z');

    // Instance 1: 1 in-app call + 1 Shortcut-only call (uses server OAuth2 token, zero local disk files)
    const server1 = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 2,
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      fetchImpl: mockFs.fetchImpl,
      getServerAuthToken: async () => 'server_oauth2_token_1',
    });

    const inApp = await server1.consume({ uid: 'owner_1', idToken: 'tok_user', authVia: 'firebase' }, dayMs);
    assert.equal(inApp.allowed, true);
    assert.equal(inApp.usedToday, 1);
    assert.equal(inApp.source, 'firestore');

    // Simulate FULL CONTAINER RESTART (ephemeral disk wiped, fresh server instance in memory)
    const server2 = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 2,
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      fetchImpl: mockFs.fetchImpl,
      getServerAuthToken: async () => 'server_oauth2_token_2',
    });

    const shortcut1 = await server2.consume({ authVia: 'shortcut' }, dayMs);
    assert.equal(shortcut1.allowed, true);
    assert.equal(shortcut1.usedToday, 2);
    assert.equal(shortcut1.source, 'firestore');

    // Simulate ANOTHER RESTART — Shortcut-only call must still see 2/2 in Firestore and be blocked!
    const server3 = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 2,
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      fetchImpl: mockFs.fetchImpl,
      getServerAuthToken: async () => 'server_oauth2_token_3',
    });

    const shortcutBlocked = await server3.consume({ authVia: 'shortcut' }, dayMs);
    assert.equal(shortcutBlocked.allowed, false);
    assert.equal(shortcutBlocked.usedToday, 2);
    assert.equal(shortcutBlocked.source, 'firestore');
  });

  it('fails closed (never falls back to ephemeral local disk) if Firestore auth is unavailable on Shortcut path', async () => {
    const quota = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 10,
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      getServerAuthToken: async () => null,
    });
    const res = await quota.consume({ authVia: 'shortcut' }, Date.parse('2026-11-30T10:00:00.000Z'));
    assert.equal(res.allowed, false);
    assert.equal(res.source, 'firestore_unavailable');
  });

  it('reports accurate Quota/Firestore health diagnostics for ok, permission_denied, and no_credentials states', async () => {
    const mockFs = createMockFirestoreRestFetch();
    const healthyQuota = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 10,
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      fetchImpl: mockFs.fetchImpl,
      getServerAuthToken: async () => 'valid_server_tok',
    });
    const okHealth = await healthyQuota.checkHealth({ uid: 'owner_1' });
    assert.equal(okHealth.shortcutFirestoreReady, true);
    assert.equal(okHealth.probeStatus, 'ok');
    assert.equal(okHealth.ownerUidPinned, true);

    const deniedQuota = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 10,
      defaultOwnerUid: '',
      firestoreBaseUrl: 'https://mock.firestore.local',
      fetchImpl: async () => new Response('Forbidden', { status: 403 }),
      getServerAuthToken: async () => 'wrong_project_adc_tok',
    });
    const deniedHealth = await deniedQuota.checkHealth({ uid: 'owner_1' });
    assert.equal(deniedHealth.shortcutFirestoreReady, false);
    assert.equal(deniedHealth.probeStatus, 'permission_denied');
    assert.equal(deniedHealth.ownerUidPinned, false);
    assert.match(deniedHealth.detail, /FIREBASE_SERVICE_ACCOUNT_JSON/);

    const missingCredsQuota = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 10,
      firestoreBaseUrl: 'https://mock.firestore.local',
      getServerAuthToken: async () => null,
    });
    const missingHealth = await missingCredsQuota.checkHealth({ uid: 'owner_1' });
    assert.equal(missingHealth.shortcutFirestoreReady, false);
    assert.equal(missingHealth.probeStatus, 'no_credentials');
  });

  it('prefers server OAuth2 token over Firebase ID token when server credentials are available (fixes production beginTransaction 403)', async () => {
    const mockFs = createMockFirestoreRestFetch();
    const seenAuthHeaders: string[] = [];
    const quota = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 10,
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      getServerAuthToken: async () => 'sa_oauth2_token',
      fetchImpl: async (input, init) => {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization || '';
        seenAuthHeaders.push(auth);
        if (String(input).endsWith(':beginTransaction') && auth === 'Bearer firebase_id_token') {
          return new Response(JSON.stringify({ error: { code: 403, message: 'PERMISSION_DENIED' } }), {
            status: 403,
          });
        }
        return mockFs.fetchImpl(input, init);
      },
    });

    const dayMs = Date.parse('2026-12-07T14:50:00.000Z');
    const res = await quota.consume({ uid: 'owner_1', idToken: 'firebase_id_token', authVia: 'firebase' }, dayMs);
    assert.equal(res.allowed, true);
    assert.equal(res.usedToday, 1);
    assert.equal(res.source, 'firestore');
    assert.equal(seenAuthHeaders[0], 'Bearer sa_oauth2_token');

    const status = await quota.getStatus({ uid: 'owner_1', idToken: 'firebase_id_token', authVia: 'firebase' }, dayMs);
    assert.equal(status.usedToday, 1);
    assert.equal(status.source, 'firestore');
  });

  it('falls back to Firebase ID token when configured server token resolver returns null', async () => {
    const mockFs = createMockFirestoreRestFetch();
    const quota = createPersistentDailyAiQuota({
      projectId: 'test-proj',
      dailyCap: 10,
      defaultOwnerUid: 'owner_1',
      firestoreBaseUrl: 'https://mock.firestore.local',
      getServerAuthToken: async () => null,
      fetchImpl: mockFs.fetchImpl,
    });

    const res = await quota.consume(
      { uid: 'owner_1', idToken: 'firebase_id_token', authVia: 'firebase' },
      Date.parse('2026-12-07T14:50:00.000Z')
    );
    assert.equal(res.allowed, true);
    assert.equal(res.usedToday, 1);
    assert.equal(res.source, 'firestore');
  });
});

describe('Spike (a) — iOS Safari Audio MIME Normalization & Fallback Guards', () => {
  it('normalizes iOS Safari MP4/M4A MIME types cleanly for Gemini inlineData', () => {
    assert.equal(normalizeVoiceAudioMimeType('audio/mp4;codecs=mp4a.40.2'), 'audio/mp4');
    assert.equal(normalizeVoiceAudioMimeType('audio/x-m4a'), 'audio/mp4');
    assert.equal(normalizeVoiceAudioMimeType('audio/m4a'), 'audio/mp4');
    assert.equal(normalizeVoiceAudioMimeType('video/mp4'), 'audio/mp4');
    assert.equal(normalizeVoiceAudioMimeType('audio/webm;codecs=opus'), 'audio/webm');
    assert.equal(normalizeVoiceAudioMimeType('audio/x-wav'), 'audio/wav');
    assert.equal(normalizeVoiceAudioMimeType(''), 'audio/mp4');
  });

  it('disables MediaRecorder timeslice for iOS audio/mp4 to prevent fragmented MP4 containers', () => {
    assert.equal(shouldUseMediaRecorderTimeslice('audio/mp4'), false);
    assert.equal(shouldUseMediaRecorderTimeslice('audio/mp4;codecs=mp4a.40.2'), false);
    assert.equal(shouldUseMediaRecorderTimeslice('audio/aac'), false);
    assert.equal(shouldUseMediaRecorderTimeslice('audio/webm;codecs=opus'), true);
    assert.equal(shouldUseMediaRecorderTimeslice('audio/ogg'), true);
  });

  it('only flags genuine audio format rejections for WAV fallback (never 401/403/429)', () => {
    assert.equal(isLikelyAudioFormatRejection('INVALID_ARGUMENT: Unsupported MIME type audio/mp4', 400), true);
    assert.equal(isLikelyAudioFormatRejection('Unable to decode audio codec', 422), true);
    assert.equal(isLikelyAudioFormatRejection('Daily AI cap reached', 429), false);
    assert.equal(isLikelyAudioFormatRejection('Unauthorized audio request', 401), false);
    assert.equal(isLikelyAudioFormatRejection('Forbidden', 403), false);
    assert.equal(isLikelyAudioFormatRejection('Gemini API key is not configured', 503), false);
  });
});

describe('Adjustment #3 — 8:00 PM Habit Nudges are strictly in-app banner only', () => {
  it('contains zero browser Notification API calls in App.tsx and DailyHabitsPanel.tsx', () => {
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const panelSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/DailyHabitsPanel.tsx'), 'utf8');
    assert.equal(appSrc.includes('window.Notification'), false);
    assert.equal(panelSrc.includes('window.Notification'), false);
    assert.equal(panelSrc.includes('requestPermission'), false);
  });
});

describe('S2 Evidence Checklist — Voice-to-Task End-to-End Verification', () => {
  const refNow = new Date(BENCHMARK_REFERENCE_NOW_ISO); // Sun Nov 29, 2026 11:30 IST

  it('builds editable review-sheet items before saving with deterministic dates and past-date guard', () => {
    const items = buildReviewItemsFromCandidates(
      [
        {
          title: 'DBMS lab record',
          courseId: null,
          subjectHint: 'DBMS',
          relativeDateExpr: { kind: 'weekday', weekday: 5, weekOffset: 0, timeLocal: '17:00' },
          effort: 'medium',
          weightPct: 10,
        },
        {
          title: 'Stale past homework',
          courseId: 'c_cs301',
          relativeDateExpr: { kind: 'absolute', isoDate: '2026-11-28', timeLocal: '17:00' },
          effort: 'low',
        },
      ],
      BENCHMARK_COURSES,
      'Asia/Kolkata',
      null,
      refNow
    );

    assert.equal(items.length, 2);
    assert.equal(items[0].courseId, 'c_cs304');
    assert.equal(items[0].dateLocal, '2026-12-04');
    assert.equal(items[0].timeLocal, '17:00');
    assert.equal(items[0].rejectedPastError, null);
    assert.equal(items[0].selected, true);
    assert.ok(items[1].rejectedPastError?.includes('past'));
  });

  it('links courses by code, acronym (DBMS), and professor, and flags ambiguous multi-course matches', () => {
    // Acronym match: DBMS -> Database Management Systems Lab
    const dbms = resolveVoiceCourseMatch(
      { title: 'DBMS lab record', courseId: null, subjectHint: 'DBMS' },
      BENCHMARK_COURSES
    );
    assert.equal(dbms.courseId, 'c_cs304');
    assert.equal(dbms.needsSubjectConfirmation, false);
    assert.deepEqual(dbms.ambiguousCourseIds, []);

    // Professor match: Prof. Deshmukh -> MA202
    const prof = resolveVoiceCourseMatch(
      { title: 'Tutorial 6', courseId: null, subjectHint: 'Prof Deshmukh' },
      BENCHMARK_COURSES
    );
    assert.equal(prof.courseId, 'c_ma202');
    assert.equal(prof.needsSubjectConfirmation, false);

    // Ambiguous: "Lab record" matches both DBMS Lab and OS Lab -> asks user with candidate IDs
    const ambig = resolveVoiceCourseMatch(
      { title: 'Submit lab record tomorrow', courseId: null, subjectHint: 'lab' },
      BENCHMARK_COURSES
    );
    assert.equal(ambig.courseId, '');
    assert.equal(ambig.needsSubjectConfirmation, true);
    assert.ok(ambig.ambiguousCourseIds.includes('c_cs304'));
    assert.ok(ambig.ambiguousCourseIds.includes('c_cs305'));
  });

  it('resolves reminder later that day and respects flag-gated Google Calendar writes (OFF by default)', () => {
    const rem = resolveReminderLaterThatDay('20:00', refNow, 'Asia/Kolkata');
    assert.ok(rem);
    assert.equal(rem.dateLocal, '2026-11-29');
    assert.equal(rem.timeLocal, '20:00');
    assert.equal(rem.isFuture, true);

    const items = buildReviewItemsFromCandidates(
      [
        {
          title: 'Revise DBMS joins',
          courseId: 'c_cs304',
          relativeDateExpr: { kind: 'weekday', weekday: 5, weekOffset: 0, timeLocal: '17:00' },
          remindTimeLocal: '20:00',
          effort: 'low',
        },
      ],
      BENCHMARK_COURSES,
      'Asia/Kolkata',
      null,
      refNow
    );
    assert.equal(items[0].addCalendarAlert, true);
    assert.equal(items[0].reminderDateLocal, '2026-11-29');
    assert.equal(items[0].reminderTimeLocal, '20:00');

    const alertTarget = resolveCalendarAlertStartUtc(items[0], 'Asia/Kolkata');
    assert.ok(alertTarget);
    assert.equal(alertTarget.isLaterTodayReminder, true);
    // 20:00 IST on 2026-11-29 == 14:30 UTC
    assert.equal(alertTarget.startUtc, '2026-11-29T14:30:00.000Z');
    // Flag remains OFF by default
    assert.equal(isGoogleCalendarWritesEnabled(), false);
  });

  it('supports typed fallback offline with automatic course linking', () => {
    const offlineItem = buildOfflineTypedReviewItem(
      'CS301 problem set 5 dynamic programming',
      BENCHMARK_COURSES,
      '',
      refNow
    );
    assert.equal(offlineItem.title, 'CS301 problem set 5 dynamic programming');
    assert.equal(offlineItem.courseId, 'c_cs301');
    assert.equal(offlineItem.needsSubjectConfirmation, false);
    assert.equal(offlineItem.selected, true);
  });

  it('parses Web Share Target query params and exposes /api/ai/extract Share Sheet endpoint', () => {
    assert.equal(
      extractSharedCaptureText('?share_title=Prof+Announcement&share_text=DBMS+lab+due+Friday+5pm'),
      'Prof Announcement\nDBMS lab due Friday 5pm'
    );
    assert.equal(extractSharedCaptureText('?dictate=1'), null);

    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    assert.ok(serverSrc.includes("app.post('/api/ai/extract'"));
    assert.ok(serverSrc.includes("app.get('/api/extract/pending'"));
    assert.ok(serverSrc.includes("app.post('/api/extract/ack'"));
  });

  it('enforces 90s recording cap and deletes raw audio on save and discard', () => {
    assert.equal(MAX_VOICE_RECORD_SECONDS, 90);
    assert.equal(shouldAutoStopRecording(89), false);
    assert.equal(shouldAutoStopRecording(90), true);

    const sheetSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/VoiceCaptureSheet.tsx'), 'utf8');
    assert.ok(sheetSrc.includes('shouldAutoStopRecording'));
    // Raw blob cleared + IndexedDB entry removed on both save and discard
    const nullClears = sheetSrc.match(/recordedBlobRef\.current\s*=\s*null/g) ?? [];
    assert.ok(nullClears.length >= 3);
    assert.ok(sheetSrc.includes('await deletePendingVoiceRecording(activePendingId)'));
  });

  it('triggers offline voice queue processing automatically on reconnect when sheet is closed', () => {
    assert.equal(
      shouldAutoProcessOfflineQueue({
        wasOnline: false,
        isOnline: true,
        pendingCount: 2,
        sheetAlreadyOpen: false,
      }),
      true
    );
    assert.equal(
      shouldAutoProcessOfflineQueue({
        wasOnline: true,
        isOnline: true,
        pendingCount: 2,
        sheetAlreadyOpen: false,
      }),
      false
    );
    assert.equal(
      shouldAutoProcessOfflineQueue({
        wasOnline: false,
        isOnline: true,
        pendingCount: 0,
        sheetAlreadyOpen: false,
      }),
      false
    );
    assert.equal(
      shouldAutoProcessOfflineQueue({
        wasOnline: false,
        isOnline: true,
        pendingCount: 1,
        sheetAlreadyOpen: true,
      }),
      false
    );
  });

  it('runs a single multimodal Gemini call returning both transcript and structured tasks', async () => {
    let callCount = 0;
    let capturedMime = '';
    const result = await executeSingleMultimodalVoiceExtraction({
      generate: async (req) => {
        callCount += 1;
        const firstPart = req.contents.parts[0];
        if ('inlineData' in firstPart) {
          capturedMime = firstPart.inlineData.mimeType;
        }
        return {
          text: JSON.stringify({
            transcript: 'DBMS lab record due Friday 5 pm.',
            tasks: [
              {
                title: 'DBMS lab record',
                courseId: 'c_cs304',
                subjectHint: 'DBMS',
                relativeDateExpr: { kind: 'weekday', weekday: 5, weekOffset: 0, timeLocal: '17:00' },
                effort: 'medium',
              },
            ],
          }),
        };
      },
      courses: BENCHMARK_COURSES.map((c) => ({ id: c.id, code: c.code, name: c.name, professor: c.professor })),
      localNowLabel: '2026-11-29 11:30',
      timeZone: 'Asia/Kolkata',
      audioBase64: Buffer.from('fake-mp4-bytes').toString('base64'),
      mimeType: 'audio/mp4;codecs=mp4a.40.2',
    });

    assert.equal(callCount, 1);
    assert.equal(capturedMime, 'audio/mp4');
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.data.transcript, 'DBMS lab record due Friday 5 pm.');
      assert.equal(result.data.tasks.length, 1);
      assert.equal(result.data.tasks[0].courseId, 'c_cs304');
    }
  });

  it('scores voice model benchmark fixtures deterministically (including Friday midnight and ambiguous lab)', () => {
    assert.equal(VOICE_BENCHMARK_FIXTURES.length, 10);

    const dbmsFixture = VOICE_BENCHMARK_FIXTURES[0];
    const scoreDbms = scoreVoiceBenchmarkFixture(dbmsFixture, {
      title: 'DBMS lab record',
      courseId: 'c_cs304',
      relativeDateExpr: { kind: 'weekday', weekday: 5, weekOffset: 0, timeLocal: '17:00' },
      effort: 'medium',
    });
    assert.equal(scoreDbms.overallOk, true);

    const midnightFixture = VOICE_BENCHMARK_FIXTURES[2];
    const scoreMidnight = scoreVoiceBenchmarkFixture(midnightFixture, {
      title: 'OS shell assignment',
      courseId: 'c_cs305',
      relativeDateExpr: { kind: 'weekday', weekday: 5, weekOffset: 0, isMidnightPhrase: true },
      effort: 'high',
    });
    assert.equal(scoreMidnight.overallOk, true);
    assert.equal(scoreMidnight.actualTimeLocal, '23:59');

    const ambigFixture = VOICE_BENCHMARK_FIXTURES[6];
    const scoreAmbig = scoreVoiceBenchmarkFixture(ambigFixture, {
      title: 'Submit lab record',
      courseId: null,
      subjectHint: 'lab',
      relativeDateExpr: { kind: 'offsetDays', daysOffset: 1, timeLocal: '18:00' },
      needsSubjectConfirmation: true,
      effort: 'medium',
    });
    assert.equal(scoreAmbig.overallOk, true);
    assert.equal(scoreAmbig.actualCourseId, null);
  });
});

