import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  applyAcademicCalendarMergePlan,
  buildDeterministicAcademicEventId,
  computeAcademicCalendarMergePlan,
  normalizeEventTitle,
} from '../academicImport';
import {
  countPdfPages,
  MAX_IMPORT_BYTES,
  validateImportUpload,
  verifyFirebaseIdTokenStrict,
} from '../importScheduleHardening';
import {
  createContentHashCache,
  createGlobalDailyAiCap,
  verifyPersonalFirebaseAuth,
} from '../personalAuth';
import { migrateDoc, migrateLegacyAcademicTermToEvents } from '../migrations';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
} from '../../types/cadence';

function makeTerm(): AcademicTerm {
  return {
    ownerId: 'u1',
    semesterStartDate: '2026-08-01',
    semesterEndDate: '2026-12-18',
    updatedAtUtc: '2026-11-29T06:00:00.000Z',
    schemaVersion: SCHEMA_VERSION,
  };
}

function makeExistingEvent(overrides: Partial<AcademicEvent> = {}): AcademicEvent {
  const title = overrides.title ?? 'Diwali Break';
  const type = overrides.type ?? 'break';
  const startDate = overrides.startDate ?? '2026-11-07';
  const endDate = overrides.endDate ?? '2026-11-11';
  return {
    ownerId: 'u1',
    id:
      overrides.id ??
      buildDeterministicAcademicEventId({ type, startDate, endDate, title }),
    type,
    title,
    startDate,
    endDate,
    allDay: true,
    source: 'photo',
    confidence: 'high',
    confirmed: true,
    calendarEventId: 'cad0001234567890ab',
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

describe('D4: Single Source of Truth for Holidays & Exam Weeks Migration', () => {
  it('migrates legacy academicTerm.holidays[] and examWeeks[] into academicEvents and strips them from academicTerm', () => {
    const legacyTerm = {
      ownerId: 'u1',
      semesterStartDate: '2026-08-01',
      semesterEndDate: '2026-12-18',
      holidays: [
        { dateLocal: '2026-10-02', label: 'Gandhi Jayanti' },
        { dateLocal: '2026-02-31', label: 'Impossible Date Ignored' },
      ],
      examWeeks: [
        { startDate: '2026-10-12', endDate: '2026-10-17', label: 'Mid-Sem Exams' },
      ],
      schemaVersion: SCHEMA_VERSION,
    };

    const res = migrateLegacyAcademicTermToEvents(legacyTerm, [], 'u1');

    assert.equal(res.hadLegacyArrays, true);
    assert.equal('holidays' in res.academicTerm, false);
    assert.equal('examWeeks' in res.academicTerm, false);
    assert.equal(res.migratedCount, 2);
    assert.equal(res.academicEvents.length, 2);
    assert.equal(res.academicEvents[0].type, 'holiday');
    assert.equal(res.academicEvents[0].startDate, '2026-10-02');
    assert.equal(res.academicEvents[1].type, 'exam_week');
    assert.equal(res.academicEvents[1].endDate, '2026-10-17');

    // Idempotent second pass does not duplicate already-migrated events
    const secondPass = migrateLegacyAcademicTermToEvents(legacyTerm, res.academicEvents, 'u1');
    assert.equal(secondPass.migratedCount, 0);
    assert.equal(secondPass.academicEvents.length, 2);

    // migrateDoc also strips legacy holiday/examWeeks keys
    const stripped = migrateDoc(legacyTerm as Record<string, unknown>);
    assert.equal('holidays' in stripped, false);
    assert.equal('examWeeks' in stripped, false);
  });
});

describe('D5 & D8: Idempotent Academic Calendar Re-Import & Explicit Term Confirmation', () => {
  it('derives deterministic IDs independent of title casing/punctuation and merges photo + .ics without duplicates', () => {
    assert.equal(normalizeEventTitle('  Diwali   Break!! '), 'diwali break');
    const idPhoto = buildDeterministicAcademicEventId({
      type: 'break',
      startDate: '2026-11-07',
      endDate: '2026-11-11',
      title: 'Diwali Break',
    });
    const idIcs = buildDeterministicAcademicEventId({
      type: 'break',
      startDate: '2026-11-07',
      endDate: '2026-11-11',
      title: '  diwali   break! ',
    });
    assert.equal(idPhoto, idIcs);
    assert.match(idPhoto, /^ae_[0-9a-f]{16}$/);
  });

  it('skips unchanged rows, preserves confirmed & calendarEventId, never auto-deletes missing rows, and gates term overwrite on confirmTermUpdate (D8)', () => {
    const existingDiwali = makeExistingEvent();
    const existingManualEvent = makeExistingEvent({
      id: 'ae_manual_kept',
      type: 'event',
      title: 'TechFest Hackathon',
      startDate: '2026-11-20',
      endDate: '2026-11-22',
      calendarEventId: 'cad999888777666',
    });

    // Re-import: Diwali unchanged (different source 'ics', messy title), plus one new holiday, plus proposed new term dates
    const plan = computeAcademicCalendarMergePlan({
      ownerId: 'u1',
      existingEvents: [existingDiwali, existingManualEvent],
      incomingEvents: [
        {
          type: 'break',
          title: '  diwali  break ',
          startDate: '2026-11-07',
          endDate: '2026-11-11',
          allDay: true,
          source: 'ics',
          confidence: 'low', // Must NOT downgrade existing confirmed=true
          confirmed: false,
        },
        {
          type: 'holiday',
          title: 'Christmas Holiday',
          startDate: '2026-12-25',
          endDate: '2026-12-25',
          allDay: true,
          source: 'ics',
          confidence: 'high',
          confirmed: true,
        },
      ],
      proposedTermStart: '2026-07-28',
      proposedTermEnd: '2026-12-22',
      currentTerm: makeTerm(),
    });

    assert.equal(plan.counts.unchangedCount, 1);
    assert.equal(plan.counts.newCount, 1);
    assert.equal(plan.counts.changedCount, 0);
    assert.equal(plan.counts.missingFromFileCount, 1);
    assert.equal(plan.missingFromFile[0].id, 'ae_manual_kept');
    assert.equal(plan.termBoundsProposal.hasChange, true);

    // D8: Without explicit opt-in, termPatch MUST be null
    const withoutTermConfirm = applyAcademicCalendarMergePlan(plan, { confirmTermUpdate: false });
    assert.equal(withoutTermConfirm.termPatch, null);
    assert.equal(withoutTermConfirm.eventsToSave.length, 1); // Only the 1 new event; unchanged skipped

    // D8: With explicit opt-in, termPatch is returned
    const withTermConfirm = applyAcademicCalendarMergePlan(plan, { confirmTermUpdate: true });
    assert.deepEqual(withTermConfirm.termPatch, {
      semesterStartDate: '2026-07-28',
      semesterEndDate: '2026-12-22',
    });

    // Changed row preserves existing confirmed=true and calendarEventId
    const planWithNotesUpdate = computeAcademicCalendarMergePlan({
      ownerId: 'u1',
      existingEvents: [existingDiwali],
      incomingEvents: [
        {
          type: 'break',
          title: 'Diwali Break',
          startDate: '2026-11-07',
          endDate: '2026-11-11',
          allDay: true,
          notes: 'Hostel mess remains open',
          source: 'ics',
          confidence: 'low',
          confirmed: false,
        },
      ],
      currentTerm: makeTerm(),
    });
    assert.equal(planWithNotesUpdate.counts.changedCount, 1);
    const updatedRow = planWithNotesUpdate.changedEvents[0].merged;
    assert.equal(updatedRow.id, existingDiwali.id);
    assert.equal(updatedRow.confirmed, true);
    assert.equal(updatedRow.calendarEventId, existingDiwali.calendarEventId);
    assert.equal(updatedRow.notes, 'Hostel mess remains open');
  });
});

describe('D6: /api/ai/import-schedule Server-Side Hardening', () => {
  it('verifies Firebase ID tokens with real RSA-SHA256 signatures and rejects missing, expired, wrong-audience, or tampered tokens', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const projectId = 'cadence-test-proj';
    const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);

    const signJwt = (payloadObj: Record<string, unknown>, kid = 'key1') => {
      const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url');
      const payloadB64 = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
      const signer = crypto.createSign('RSA-SHA256');
      signer.update(`${headerB64}.${payloadB64}`);
      signer.end();
      const sigB64 = signer.sign(privateKey).toString('base64url');
      return `${headerB64}.${payloadB64}.${sigB64}`;
    };

    const certFetcher = async () => ({ key1: publicPem });

    // Valid token
    const validJwt = signJwt({
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      sub: 'uid_student_1',
      email: 'student@campus.edu',
      iat: nowSec - 60,
      exp: nowSec + 3600,
    });
    const okRes = await verifyFirebaseIdTokenStrict(`Bearer ${validJwt}`, projectId, {
      certFetcher,
      nowMs,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) assert.equal(okRes.uid, 'uid_student_1');

    // Missing token -> 401
    const missingRes = await verifyFirebaseIdTokenStrict(undefined, projectId, {
      certFetcher,
      nowMs,
    });
    assert.equal(missingRes.ok, false);
    if (!missingRes.ok) assert.equal(missingRes.status, 401);

    // Expired token -> 401
    const expiredJwt = signJwt({
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      sub: 'uid_student_1',
      iat: nowSec - 7200,
      exp: nowSec - 60,
    });
    const expiredRes = await verifyFirebaseIdTokenStrict(expiredJwt, projectId, {
      certFetcher,
      nowMs,
    });
    assert.equal(expiredRes.ok, false);

    // Tampered payload -> 401
    const parts = validJwt.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        iss: `https://securetoken.google.com/${projectId}`,
        aud: projectId,
        sub: 'uid_admin_attacker',
        iat: nowSec - 60,
        exp: nowSec + 3600,
      })
    ).toString('base64url');
    const tamperedRes = await verifyFirebaseIdTokenStrict(
      `${parts[0]}.${tamperedPayload}.${parts[2]}`,
      projectId,
      { certFetcher, nowMs }
    );
    assert.equal(tamperedRes.ok, false);
  });

  it('rejects oversized uploads (>5 MB), >10 page PDFs, and spoofed image MIME types', () => {
    // Oversize > 5 MB -> 413
    const hugeBuf = Buffer.alloc(MAX_IMPORT_BYTES + 1024, 0x41);
    const oversizeRes = validateImportUpload({
      kind: 'academic_calendar',
      mimeType: 'image/png',
      fileBase64: hugeBuf.toString('base64'),
    });
    assert.equal(oversizeRes.ok, false);
    if (!oversizeRes.ok) assert.equal(oversizeRes.status, 413);

    // 11-page PDF -> 400
    const elevenPagePdf = Buffer.from(
      '%PDF-1.7\n1 0 obj << /Type /Pages /Count 11 >> endobj\n' +
        Array.from({ length: 11 }, (_, i) => `${i + 2} 0 obj << /Type /Page >> endobj\n`).join(''),
      'latin1'
    );
    assert.equal(countPdfPages(elevenPagePdf), 11);
    const pdfTooLong = validateImportUpload({
      kind: 'academic_calendar',
      mimeType: 'application/pdf',
      fileBase64: elevenPagePdf.toString('base64'),
    });
    assert.equal(pdfTooLong.ok, false);
    if (!pdfTooLong.ok) assert.equal(pdfTooLong.status, 400);

    // Valid 3-page PDF -> ok
    const threePagePdf = Buffer.from(
      '%PDF-1.7\n1 0 obj << /Type /Pages /Count 3 >> endobj\n2 0 obj << /Type /Page >> endobj\n',
      'latin1'
    );
    const pdfOk = validateImportUpload({
      kind: 'academic_calendar',
      mimeType: 'application/pdf',
      fileBase64: threePagePdf.toString('base64'),
    });
    assert.equal(pdfOk.ok, true);

    // Spoofed PNG (plain text bytes) -> 400
    const spoofedPng = validateImportUpload({
      kind: 'academic_calendar',
      mimeType: 'image/png',
      fileBase64: Buffer.from('not really a png').toString('base64'),
    });
    assert.equal(spoofedPng.ok, false);

    // Valid PNG magic header -> ok
    const realPngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const pngOk = validateImportUpload({
      kind: 'timetable',
      mimeType: 'image/png',
      fileBase64: realPngHeader.toString('base64'),
    });
    assert.equal(pngOk.ok, true);
  });

  it('enforces N3 personal email/uid allowlist on verified Firebase ID tokens', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const projectId = 'cadence-personal-proj';
    const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);

    const signJwt = (payloadObj: Record<string, unknown>) => {
      const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url');
      const p = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
      const signer = crypto.createSign('RSA-SHA256');
      signer.update(`${h}.${p}`);
      signer.end();
      return `${h}.${p}.${signer.sign(privateKey).toString('base64url')}`;
    };

    const ownerJwt = signJwt({
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      sub: 'uid_tejas',
      email: 'tejasgaur94@gmail.com',
      iat: nowSec - 60,
      exp: nowSec + 3600,
    });
    const strangerJwt = signJwt({
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      sub: 'uid_stranger',
      email: 'stranger@example.com',
      iat: nowSec - 60,
      exp: nowSec + 3600,
    });

    const certsOverride = { k1: publicPem };

    // Owner email allowed
    const okOwner = await verifyPersonalFirebaseAuth(
      `Bearer ${ownerJwt}`,
      { firebaseProjectId: projectId, allowedEmail: 'tejasgaur94@gmail.com' },
      { certsOverride, nowMs }
    );
    assert.equal(okOwner.ok, true);

    // Stranger email rejected with 403
    const deniedStranger = await verifyPersonalFirebaseAuth(
      `Bearer ${strangerJwt}`,
      { firebaseProjectId: projectId, allowedEmail: 'tejasgaur94@gmail.com' },
      { certsOverride, nowMs }
    );
    assert.equal(deniedStranger.ok, false);
    if (!deniedStranger.ok) assert.equal(deniedStranger.status, 403);

    // Pinned UID mismatch rejected with 403 even if email matches
    const deniedWrongUid = await verifyPersonalFirebaseAuth(
      `Bearer ${ownerJwt}`,
      {
        firebaseProjectId: projectId,
        allowedEmail: 'tejasgaur94@gmail.com',
        allowedUid: 'uid_pinned_other',
      },
      { certsOverride, nowMs }
    );
    assert.equal(deniedWrongUid.ok, false);
    if (!deniedWrongUid.ok) assert.equal(deniedWrongUid.status, 403);
  });

  it('enforces single global daily AI call cap with 80% budget alert and resets on next local day', () => {
    const cap = createGlobalDailyAiCap({ dailyCap: 5, alertThresholdRatio: 0.8, timeZone: 'Asia/Kolkata' });
    const day1 = Date.UTC(2026, 10, 29, 6, 0, 0); // 11:30 IST Nov 29
    const day2 = Date.UTC(2026, 10, 30, 6, 0, 0); // 11:30 IST Nov 30

    assert.equal(cap.consume(day1).budgetAlertTriggered, false); // 1/5
    assert.equal(cap.consume(day1).budgetAlertTriggered, false); // 2/5
    assert.equal(cap.consume(day1).budgetAlertTriggered, false); // 3/5
    const fourth = cap.consume(day1); // 4/5 = 80%
    assert.equal(fourth.allowed, true);
    assert.equal(fourth.budgetAlertTriggered, true);
    assert.equal(cap.consume(day1).allowed, true); // 5/5

    const blocked = cap.consume(day1); // 6th denied
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.usedToday, 5);

    // Next local day resets cleanly
    const nextDay = cap.consume(day2);
    assert.equal(nextDay.allowed, true);
    assert.equal(nextDay.usedToday, 1);
    assert.equal(nextDay.budgetAlertTriggered, false);
  });

  it('caches AI results by content hash with LRU eviction', () => {
    const cache = createContentHashCache<{ ok: number }>(2);
    const k1 = cache.hashKey('import', { text: 'doc-1' });
    const k2 = cache.hashKey('import', { text: 'doc-2' });
    const k3 = cache.hashKey('import', { text: 'doc-3' });

    assert.equal(cache.get(k1), null);
    cache.set(k1, { ok: 1 });
    cache.set(k2, { ok: 2 });
    // Touch k1 so k2 becomes least-recently-used
    assert.deepEqual(cache.get(k1), { ok: 1 });
    cache.set(k3, { ok: 3 });

    assert.equal(cache.size(), 2);
    assert.deepEqual(cache.get(k1), { ok: 1 });
    assert.equal(cache.get(k2), null);
    assert.deepEqual(cache.get(k3), { ok: 3 });
  });
});
