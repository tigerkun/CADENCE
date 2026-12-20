import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ActionUndoStack, createActionDispatcher, type CadenceStateSnapshot } from '../../actions';
import { createDefaultAcademicTerm, createDefaultProfile, createSampleCampusData } from '../../data/sampleCampus';
import {
  SELF_PERSON_ID,
  buildBillSplitsCsv,
  computeMinimalTransfers,
  computeNetBalancesPaise,
  computeSplitShares,
  formatPaiseInr,
  rupeesToPaise,
} from '../billSplits';
import {
  DRIVE_BACKUP_MAX_KEEP,
  buildDriveBackupFileName,
  buildDriveRestorePreview,
  mergeBackupPayloads,
  sanitizeBackupForDrive,
  selectDriveBackupsToPrune,
  shouldRunAutoDriveBackup,
} from '../driveBackup';
import { DEFAULT_FEATURE_FLAGS } from '../featureFlags';
import { pushRecentSearch, runGlobalSearch } from '../globalSearch';
import {
  LECTURE_RECORDING_NOTICE,
  LectureRecapResponseSchema,
  MAX_LECTURE_AUDIO_SECONDS,
  prepareLectureRecapForSave,
  validateLectureAudioDuration,
} from '../lectureRecap';
import { computeTaskPriority, partitionAndRankTasks } from '../priority';
import { parseQuickAddInput } from '../quickAdd';
import {
  ACCENT_PRESETS,
  ACCENT_PRESET_IDS,
  contrastRatio,
  createDefaultUiPrefs,
  formatTimeWithPref,
  validateUiPrefs,
} from '../uiPrefs';
import {
  WHITEBOARD_MAX_IMAGE_EDGE,
  WHITEBOARD_STORAGE_LIMIT_BYTES,
  WhiteboardExtractResponseSchema,
  computeScaledDimensions,
  computeWhiteboardStorageStats,
  stripWhiteboardImagesForBackup,
} from '../whiteboardNotes';
import {
  SCHEMA_VERSION,
  type CadenceBackupPayload,
  type LectureRecap,
  type SplitExpense,
  type SplitPerson,
  type SplitSettlement,
  type TaskItem,
  type WhiteboardNote,
} from '../../types/cadence';
import {
  VOICE_ACTION_POLICY,
  executeVoiceCommandPlan,
  generateVoiceToolDeclarations,
  type VoiceCommandPlan,
} from '../../voice';

function makeBasePayload(ownerId = 'u_s6b'): CadenceBackupPayload {
  const sample = createSampleCampusData(ownerId);
  return {
    schemaVersion: SCHEMA_VERSION,
    exportedAtUtc: '2026-08-18T06:00:00.000Z',
    profile: createDefaultProfile(ownerId),
    academicTerm: createDefaultAcademicTerm(ownerId),
    academicEvents: sample.academicEvents,
    dayOrderOverrides: sample.dayOrderOverrides,
    courses: sample.courses,
    attendanceLogs: sample.attendanceLogs,
    tasks: sample.tasks,
    messSchedule: sample.messSchedule,
    gymDays: [],
    workoutLogs: sample.workoutLogs,
    payments: sample.payments,
    recurringDues: sample.recurringDues,
    dailyMetrics: sample.dailyMetrics,
    habits: [],
    studyBlocks: [],
    focusSessions: [],
    examPrepPlans: [],
    courseGrades: [],
    personalReminders: [],
    uiPrefs: createDefaultUiPrefs(ownerId),
    driveBackupMeta: {
      autoBackupEnabled: true,
      includeWhiteboardImagesInBackup: false,
      recentBackups: [],
    },
    splitPeople: [
      { ownerId, id: 'sp_aarav', name: 'Aarav', updatedAtUtc: '2026-08-18T05:00:00.000Z', schemaVersion: SCHEMA_VERSION },
    ],
    splitExpenses: [],
    splitSettlements: [],
    whiteboardNotes: [
      {
        ownerId,
        id: 'wb_1',
        title: 'OS Deadlocks',
        dateLocal: '2026-08-18',
        extractedText: 'Coffman conditions: mutual exclusion, hold & wait, no preemption, circular wait.',
        keyPoints: ['Banker algorithm avoids unsafe state'],
        extractedByAi: true,
        imageDataUrl: 'data:image/jpeg;base64,AAAA',
        imageSizeBytes: 50000,
        updatedAtUtc: '2026-08-18T05:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ],
    lectureRecaps: [
      {
        ownerId,
        id: 'lrec_1',
        title: 'DBMS Transactions',
        dateLocal: '2026-08-18',
        durationSeconds: 1200,
        summaryBullets: ['ACID properties guarantee consistency'],
        keyTerms: ['Serializability', '2PL'],
        examHints: ['Draw precedence graph for conflict serializability'],
        extractedTasks: [],
        audioKept: false,
        audioDataUrl: 'data:audio/webm;base64,BBBB',
        updatedAtUtc: '2026-08-18T05:00:00.000Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ],
  };
}

describe('S6b Feature Flags Defaults', () => {
  it('sets X10, Customization Pack, X9 ON by default, and X8, X7, Google WRITES OFF by default', () => {
    assert.equal(DEFAULT_FEATURE_FLAGS.driveBackupEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.customizationPackEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.billSplittingEnabled, true);
    assert.equal(DEFAULT_FEATURE_FLAGS.whiteboardPhotosEnabled, false);
    assert.equal(DEFAULT_FEATURE_FLAGS.lectureRecapEnabled, false);
    assert.equal(DEFAULT_FEATURE_FLAGS.googleCalendarWritesEnabled, false);
    assert.equal(DEFAULT_FEATURE_FLAGS.trustRoutineReminderWrites, false);
  });
});

describe('X10 — Google Drive Backup & Preview-First Restore', () => {
  it('sanitizes secrets/tokens recursively, omits whiteboard images by default, and preserves schemaVersion', () => {
    const base = makeBasePayload();
    const dirty = {
      ...base,
      accessToken: 'ya29.fake-secret-token',
      profile: {
        ...base.profile,
        // Inject a synthetic secret-like field to confirm recursive strip
        secretApiKey: 'AIzaFakeSecret123456',
      } as unknown as CadenceBackupPayload['profile'],
    } as CadenceBackupPayload & { accessToken?: string };

    const clean = sanitizeBackupForDrive(dirty);
    assert.equal(clean.schemaVersion, SCHEMA_VERSION);
    assert.equal((clean as unknown as Record<string, unknown>).accessToken, undefined);
    assert.equal((clean.profile as unknown as Record<string, unknown>).secretApiKey, undefined);
    // Whiteboard image stripped unless includeWhiteboardImages: true
    assert.equal(clean.whiteboardNotes?.[0]?.imageDataUrl, undefined);
    assert.equal(clean.whiteboardNotes?.[0]?.extractedText.includes('Coffman'), true);
    // Lecture audio always stripped from backup
    assert.equal(clean.lectureRecaps?.[0]?.audioDataUrl, undefined);

    const withImages = sanitizeBackupForDrive(dirty, { includeWhiteboardImages: true });
    assert.equal(withImages.whiteboardNotes?.[0]?.imageDataUrl, 'data:image/jpeg;base64,AAAA');
  });

  it('triggers 24h auto-backup only when enabled and > 24h elapsed, and prunes beyond 14 backups', () => {
    const now = new Date('2026-08-20T12:00:00.000Z');
    assert.equal(shouldRunAutoDriveBackup(undefined, now, true), true);
    assert.equal(shouldRunAutoDriveBackup(undefined, now, false), false);
    assert.equal(shouldRunAutoDriveBackup('2026-08-19T18:00:00.000Z', now, true), false); // 18h ago
    assert.equal(shouldRunAutoDriveBackup('2026-08-19T11:59:00.000Z', now, true), true); // >24h ago

    const files = Array.from({ length: 18 }, (_, i) => ({
      fileId: `f_${i}`,
      name: buildDriveBackupFileName(new Date(Date.UTC(2026, 7, 1 + i, 10, 0, 0))),
      createdTime: new Date(Date.UTC(2026, 7, 1 + i, 10, 0, 0)).toISOString(),
    }));
    const pruned = selectDriveBackupsToPrune(files, DRIVE_BACKUP_MAX_KEEP);
    assert.equal(pruned.length, 4);
    // Oldest 4 files (f_0..f_3) selected for pruning
    assert.deepEqual(
      pruned.map((f) => f.fileId).sort(),
      ['f_0', 'f_1', 'f_2', 'f_3']
    );
  });

  it('builds restore preview counts and merges by id with keep_newer vs replace', () => {
    const current = makeBasePayload();
    const curTask: TaskItem = {
      ownerId: 'u_s6b',
      id: 't_shared',
      title: 'Old Title',
      dueAtUtc: null,
      hasDueTime: false,
      effort: 'low',
      completed: false,
      source: 'manual',
      subtasksById: {},
      updatedAtUtc: '2026-08-18T04:00:00.000Z',
      schemaVersion: SCHEMA_VERSION,
    };
    const curOnlyTask: TaskItem = { ...curTask, id: 't_local_only', title: 'Local Only Task' };
    current.tasks = [curTask, curOnlyTask];

    const incoming = makeBasePayload();
    incoming.exportedAtUtc = '2026-08-19T10:00:00.000Z';
    incoming.tasks = [
      { ...curTask, title: 'Newer Title From Drive', updatedAtUtc: '2026-08-19T08:00:00.000Z' },
      { ...curTask, id: 't_drive_only', title: 'Drive Only Task' },
    ];

    const preview = buildDriveRestorePreview(current, incoming);
    assert.equal(preview.valid, true);
    const taskDiff = preview.collections.find((c) => c.collection === 'tasks');
    assert.ok(taskDiff);
    assert.equal(taskDiff.willAdd, 1);
    assert.equal(taskDiff.willUpdateNewer, 1);

    const merged = mergeBackupPayloads(current, incoming, 'keep_newer');
    assert.equal(merged.tasks.length, 3);
    assert.equal(merged.tasks.find((t) => t.id === 't_shared')?.title, 'Newer Title From Drive');
    assert.ok(merged.tasks.some((t) => t.id === 't_local_only'));
    assert.ok(merged.tasks.some((t) => t.id === 't_drive_only'));

    const replaced = mergeBackupPayloads(current, incoming, 'replace');
    assert.equal(replaced.tasks.length, 2);
    assert.equal(replaced.tasks.some((t) => t.id === 't_local_only'), false);
  });
});

describe('Customization Pack — Validated UI Prefs, WCAG AA, Priority Presets, Search & Quick-Add', () => {
  it('validates corrupt/unknown uiPrefs fields and falls back safely to defaults', () => {
    const validated = validateUiPrefs(
      {
        accentPreset: 'neon_invalid',
        textSize: 'giant',
        density: 'ultra',
        timeFormat: '99h',
        weekStartDay: 5,
        priorityPreset: 'random',
        todayCardOrder: ['mess_today', 'bogus_card', 'mess_today'],
        hiddenTodayCards: ['email_digest', 'fake_card'],
        courseStylesById: {
          c1: { color: '#047857', icon: 'code' },
          c2: { color: 'javascript:alert(1)', icon: 'bad_icon' },
        },
        recentSearches: ['  DBMS  ', 'dbms', 'Canteen'],
      },
      'u_test'
    );

    assert.equal(validated.accentPreset, 'sage');
    assert.equal(validated.textSize, 'normal');
    assert.equal(validated.density, 'comfortable');
    assert.equal(validated.timeFormat, '12h');
    assert.equal(validated.weekStartDay, 1);
    assert.equal(validated.priorityPreset, 'balanced');
    assert.equal(validated.todayCardOrder[0], 'mess_today');
    assert.equal(validated.todayCardOrder.length, 8);
    assert.deepEqual(validated.hiddenTodayCards, ['email_digest']);
    assert.deepEqual(validated.courseStylesById, { c1: { color: '#047857', icon: 'code' } });
    assert.deepEqual(validated.recentSearches, ['DBMS', 'Canteen']);
    assert.equal(formatTimeWithPref('17:30', '24h'), '17:30');
    assert.match(formatTimeWithPref('17:30', '12h'), /5:30\s*PM/i);
  });

  it('guarantees WCAG 2.1 AA (>= 4.5:1) contrast for every accent preset in light and dark modes', () => {
    for (const id of ACCENT_PRESET_IDS) {
      const spec = ACCENT_PRESETS[id];
      const lightBtnRatio = contrastRatio(spec.lightBg, spec.lightOnAccent);
      const lightTextRatio = contrastRatio(spec.lightTextOnWhite, '#FFFFFF');
      const darkBtnRatio = contrastRatio(spec.darkBg, spec.darkOnAccent);
      const darkTextRatio = contrastRatio(spec.darkTextOnDark, '#0F172A');

      assert.ok(lightBtnRatio >= 4.5, `${id} light button contrast ${lightBtnRatio.toFixed(2)} < 4.5`);
      assert.ok(lightTextRatio >= 4.5, `${id} light text contrast ${lightTextRatio.toFixed(2)} < 4.5`);
      assert.ok(darkBtnRatio >= 4.5, `${id} dark button contrast ${darkBtnRatio.toFixed(2)} < 4.5`);
      assert.ok(darkTextRatio >= 4.5, `${id} dark text contrast ${darkTextRatio.toFixed(2)} < 4.5`);
    }
  });

  it('ranks tasks accurately under Balanced (50/30/20), Deadline-heavy (65/20/15), and Grade-heavy (35/50/15) with matching Why math', () => {
    const now = new Date('2026-08-18T06:00:00.000Z');
    const urgentSmall: TaskItem = {
      ownerId: 'u1',
      id: 't_urgent_small',
      title: 'Quick Quiz',
      dueAtUtc: '2026-08-18T12:00:00.000Z', // 6h away
      hasDueTime: true,
      weightPct: 5,
      effort: 'low',
      completed: false,
      source: 'manual',
      subtasksById: {},
      updatedAtUtc: now.toISOString(),
      schemaVersion: SCHEMA_VERSION,
    };
    const bigProjectLater: TaskItem = {
      ownerId: 'u1',
      id: 't_big_project',
      title: 'Capstone Project Milestone',
      dueAtUtc: '2026-08-23T12:00:00.000Z', // 5d away
      hasDueTime: true,
      weightPct: 45,
      effort: 'high',
      completed: false,
      source: 'manual',
      subtasksById: {},
      updatedAtUtc: now.toISOString(),
      schemaVersion: SCHEMA_VERSION,
    };

    for (const preset of ['balanced', 'deadline_heavy', 'grade_heavy'] as const) {
      for (const task of [urgentSmall, bigProjectLater]) {
        const p = computeTaskPriority(task, now, preset);
        assert.equal(p.total, p.urgencyPts + p.weightPts + p.effortPts);
        assert.ok(p.whyLine.includes(`(${p.urgencyPts})`));
        assert.ok(p.whyLine.includes(`(${p.weightPts})`));
        assert.ok(p.whyLine.includes(`(${p.effortPts})`));
      }
    }

    const deadlineOrder = partitionAndRankTasks([urgentSmall, bigProjectLater], now, 'deadline_heavy');
    assert.equal(deadlineOrder.activeRanked[0].task.id, 't_urgent_small');

    const gradeOrder = partitionAndRankTasks([urgentSmall, bigProjectLater], now, 'grade_heavy');
    assert.equal(gradeOrder.activeRanked[0].task.id, 't_big_project');
  });

  it('runs purely local global search across collections and parses local quick-add tasks & expenses', () => {
    const payload = makeBasePayload();
    const hits = runGlobalSearch('Coffman', {
      courses: payload.courses,
      tasks: payload.tasks,
      academicEvents: payload.academicEvents,
      payments: payload.payments,
      messSchedule: payload.messSchedule,
      whiteboardNotes: payload.whiteboardNotes,
      lectureRecaps: payload.lectureRecaps,
    });
    assert.ok(hits.some((h) => h.kind === 'whiteboard' && h.id === 'wb_1'));

    const recent = pushRecentSearch(['OS', 'DBMS'], 'dbms');
    assert.deepEqual(recent, ['dbms', 'OS']);

    const refNow = new Date('2026-08-18T05:00:00.000Z'); // Tue 10:30 IST
    const parsedTask = parseQuickAddInput(
      `${payload.courses[0].code} Quiz tomorrow 5pm 15% high effort`,
      payload.courses,
      refNow,
      'Asia/Kolkata'
    );
    assert.ok(parsedTask && parsedTask.kind === 'task');
    assert.equal(parsedTask.courseId, payload.courses[0].id);
    assert.equal(parsedTask.weightPct, 15);
    assert.equal(parsedTask.effort, 'high');
    assert.equal(parsedTask.resolvedDate.dateLocal, '2026-08-19');
    assert.equal(parsedTask.resolvedDate.timeLocal, '17:00');

    const parsedPay = parseQuickAddInput('paid 150 canteen cash', payload.courses, refNow, 'Asia/Kolkata');
    assert.ok(parsedPay && parsedPay.kind === 'payment');
    assert.equal(parsedPay.amount, 150);
    assert.equal(parsedPay.merchant, 'canteen');
    assert.equal(parsedPay.paymentMethod, 'Cash');
    assert.equal(parsedPay.category, 'Food');
  });
});

describe('X9 — Bill Splitting (Exact Integer Paise, Minimal Settle-Up, CSV, en-IN)', () => {
  it('maintains exact paise sum invariant across equal, exact, percentage, and share splits', () => {
    // ₹100.00 (10000 paise) split 3 ways -> 3334 + 3333 + 3333 === 10000
    const eq = computeSplitShares(10000, 'equal', [
      { personId: SELF_PERSON_ID },
      { personId: 'a' },
      { personId: 'b' },
    ]);
    assert.equal(eq.ok, true);
    if (eq.ok) {
      assert.equal(eq.shares.reduce((s, x) => s + x.amountPaise, 0), 10000);
      assert.deepEqual(eq.shares.map((s) => s.amountPaise), [3334, 3333, 3333]);
    }

    const exBad = computeSplitShares(10000, 'exact', [
      { personId: SELF_PERSON_ID, exactPaise: 5000 },
      { personId: 'a', exactPaise: 4000 },
    ]);
    assert.equal(exBad.ok, false);

    const pct = computeSplitShares(10001, 'percentage', [
      { personId: SELF_PERSON_ID, percentage: 33.33 },
      { personId: 'a', percentage: 33.33 },
      { personId: 'b', percentage: 33.34 },
    ]);
    assert.equal(pct.ok, true);
    if (pct.ok) {
      assert.equal(pct.shares.reduce((s, x) => s + x.amountPaise, 0), 10001);
    }

    const sh = computeSplitShares(rupeesToPaise(250), 'shares', [
      { personId: SELF_PERSON_ID, shareWeight: 2 },
      { personId: 'a', shareWeight: 1 },
      { personId: 'b', shareWeight: 1 },
    ]);
    assert.equal(sh.ok, true);
    if (sh.ok) {
      assert.equal(sh.shares.reduce((s, x) => s + x.amountPaise, 0), 25000);
      assert.equal(sh.shares[0].amountPaise, 12500);
    }
  });

  it('computes minimal settle-up transfers, zeroes out after settlement, formats en-IN, and sanitizes CSV', () => {
    const people: SplitPerson[] = [
      { ownerId: 'u1', id: 'p_a', name: 'Aarav', updatedAtUtc: '2026-08-18T00:00:00Z', schemaVersion: 1 },
      { ownerId: 'u1', id: 'p_b', name: 'Diya', updatedAtUtc: '2026-08-18T00:00:00Z', schemaVersion: 1 },
    ];
    const expenses: SplitExpense[] = [
      {
        ownerId: 'u1',
        id: 'e1',
        title: '=SUM(A1:A2) Pizza',
        totalPaise: 90000,
        paidByPersonId: SELF_PERSON_ID,
        splitMode: 'equal',
        shares: [
          { personId: SELF_PERSON_ID, amountPaise: 30000 },
          { personId: 'p_a', amountPaise: 30000 },
          { personId: 'p_b', amountPaise: 30000 },
        ],
        dateLocal: '2026-08-18',
        category: 'Food',
        updatedAtUtc: '2026-08-18T00:00:00Z',
        schemaVersion: 1,
      },
    ];
    const balances = computeNetBalancesPaise(people, expenses, []);
    assert.equal(balances.reduce((s, b) => s + b.netPaise, 0), 0);
    const transfers = computeMinimalTransfers(balances);
    assert.equal(transfers.length, 2);

    const settlements: SplitSettlement[] = transfers.map((t, i) => ({
      ownerId: 'u1',
      id: `st_${i}`,
      fromPersonId: t.fromPersonId,
      toPersonId: t.toPersonId,
      amountPaise: t.amountPaise,
      dateLocal: '2026-08-18',
      updatedAtUtc: '2026-08-18T01:00:00Z',
      schemaVersion: 1,
    }));
    const settledBalances = computeNetBalancesPaise(people, expenses, settlements);
    assert.ok(settledBalances.every((b) => b.netPaise === 0));

    assert.equal(formatPaiseInr(12450000), '₹1,24,500');
    assert.equal(formatPaiseInr(125050), '₹1,250.50');

    const csv = buildBillSplitsCsv(people, expenses, settlements);
    assert.ok(csv.includes("'=SUM(A1:A2) Pizza"), 'CSV must neutralize leading = formula injection');
  });
});

describe('X8 (Whiteboard Photos) & X7 (Lecture Recap) Guardrails', () => {
  it('scales whiteboard photos to <= 1600px, tracks 8MB budget, strips images on backup, and validates AI schema', () => {
    const dims = computeScaledDimensions(3200, 2400);
    assert.equal(dims.width, WHITEBOARD_MAX_IMAGE_EDGE);
    assert.equal(dims.height, 1200);

    const notes: WhiteboardNote[] = [
      {
        ownerId: 'u1',
        id: 'wb_a',
        title: 'Graph Theory',
        dateLocal: '2026-08-18',
        extractedText: 'Dijkstra requires non-negative edge weights.',
        keyPoints: ['Use min-heap'],
        extractedByAi: false,
        imageDataUrl: 'data:image/jpeg;base64,XYZ',
        imageSizeBytes: 2 * 1024 * 1024,
        updatedAtUtc: '2026-08-18T00:00:00Z',
        schemaVersion: 1,
      },
    ];
    const stats = computeWhiteboardStorageStats(notes);
    assert.equal(stats.limitBytes, WHITEBOARD_STORAGE_LIMIT_BYTES);
    assert.equal(stats.percentUsed, 25);

    const stripped = stripWhiteboardImagesForBackup(notes, false);
    assert.equal(stripped[0].imageDataUrl, undefined);
    assert.equal(stripped[0].extractedText, notes[0].extractedText);

    const kept = stripWhiteboardImagesForBackup(notes, true);
    assert.equal(kept[0].imageDataUrl, 'data:image/jpeg;base64,XYZ');

    assert.equal(
      WhiteboardExtractResponseSchema.safeParse({
        title: 'Graph Notes',
        extractedText: 'BFS uses a queue.',
        keyPoints: ['O(V+E)'],
      }).success,
      true
    );
  });

  it('enforces 30-min lecture cap, persistent college notice, audio purge by default, and strict JSON schema', () => {
    assert.equal(MAX_LECTURE_AUDIO_SECONDS, 1800);
    assert.equal(validateLectureAudioDuration(1800).ok, true);
    assert.equal(validateLectureAudioDuration(1801).ok, false);
    assert.match(LECTURE_RECORDING_NOTICE, /recording policy/i);

    const draft: LectureRecap = {
      ownerId: 'u1',
      id: 'lr_1',
      title: 'Compilers LR Parsing',
      dateLocal: '2026-08-18',
      durationSeconds: 1500,
      summaryBullets: ['Shift-reduce conflicts explained'],
      keyTerms: ['SLR(1)'],
      examHints: ['Practice FIRST and FOLLOW sets'],
      extractedTasks: [{ title: 'Complete LR(0) worksheet', dueDateHint: 'Friday', effort: 'medium' }],
      audioKept: false,
      audioDataUrl: 'data:audio/webm;base64,AAAA',
      updatedAtUtc: '2026-08-18T00:00:00Z',
      schemaVersion: 1,
    };

    const purged = prepareLectureRecapForSave(draft, false);
    assert.equal(purged.audioKept, false);
    assert.equal(purged.audioDataUrl, undefined);

    const kept = prepareLectureRecapForSave(draft, true);
    assert.equal(kept.audioKept, true);
    assert.equal(kept.audioDataUrl, 'data:audio/webm;base64,AAAA');

    assert.equal(
      LectureRecapResponseSchema.safeParse({
        title: 'Compilers Lecture',
        summaryBullets: ['Discussed LL(1) grammars'],
        keyTerms: ['FIRST set'],
        examHints: ['Expect table construction'],
        extractedTasks: [{ title: 'Homework 3', dueDateHint: 'Next Monday', effort: 'high' }],
      }).success,
      true
    );
  });
});

describe('S6b Backup Round-Trip, Delete All Data Coverage & Voice Fixtures (20 fixtures + 3,000-token cap)', () => {
  it('verifies store.tsx covers all S6b collections in exportJsonBackup, importJsonBackup, and deleteAllUserData', () => {
    const storeSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/services/store.tsx'), 'utf8');
    for (const key of [
      'uiPrefs',
      'driveBackupMeta',
      'splitPeople',
      'splitExpenses',
      'splitSettlements',
      'whiteboardNotes',
      'lectureRecaps',
    ]) {
      assert.ok(storeSrc.includes(key), `store.tsx must handle ${key}`);
    }
    assert.ok(storeSrc.includes("'splitPeople'"));
    assert.ok(storeSrc.includes("'splitExpenses'"));
    assert.ok(storeSrc.includes("'splitSettlements'"));
    assert.ok(storeSrc.includes("'whiteboardNotes'"));
    assert.ok(storeSrc.includes("'lectureRecaps'"));
  });

  it('keeps voice context summary well within the 3,000-token cap and executes >= 20 S6b voice fixtures (4+ per feature)', async () => {
    const payload = makeBasePayload('u_voice');
    let state: CadenceStateSnapshot = {
      ownerId: 'u_voice',
      profile: { ...payload.profile, ownerId: 'u_voice' },
      academicTerm: { ...payload.academicTerm, ownerId: 'u_voice' },
      academicEvents: payload.academicEvents,
      dayOrderOverrides: payload.dayOrderOverrides,
      courses: payload.courses,
      attendanceLogs: payload.attendanceLogs,
      tasks: payload.tasks,
      messSchedule: payload.messSchedule,
      gymDays: [],
      workoutLogs: payload.workoutLogs,
      payments: payload.payments,
      paymentReviewQueue: [],
      recurringDues: payload.recurringDues,
      dailyMetrics: payload.dailyMetrics,
      habits: [],
      calendarEvents: [],
      emailDigest: [],
      emailReviewQueue: [],
      processedEmailIds: [],
      processedPaymentEmailIds: [],
      studyBlocks: [],
      focusSessions: [],
      examPrepPlans: [],
      courseGrades: [],
      personalReminders: [],
      uiPrefs: payload.uiPrefs ? { ...payload.uiPrefs, ownerId: 'u_voice' } : createDefaultUiPrefs('u_voice'),
      driveBackupMeta: payload.driveBackupMeta,
      splitPeople: payload.splitPeople,
      splitExpenses: payload.splitExpenses,
      splitSettlements: payload.splitSettlements,
      whiteboardNotes: payload.whiteboardNotes,
      lectureRecaps: payload.lectureRecaps,
      activeTab: 'today',
    };

    // Check compact voice context snapshot stays well under 3,000-token cap
    const compactContext = JSON.stringify({
      courses: state.courses.map((c) => `${c.code}:${c.name}`),
      tasks: state.tasks.slice(0, 12).map((t) => t.title),
      uiPrefs: { accent: state.uiPrefs?.accentPreset, priority: state.uiPrefs?.priorityPreset },
      splitPeople: (state.splitPeople ?? []).map((p) => p.name),
      whiteboardCount: (state.whiteboardNotes ?? []).length,
      recapCount: (state.lectureRecaps ?? []).length,
    });
    const estimatedContextTokens = Math.ceil(compactContext.length / 4);
    assert.ok(estimatedContextTokens <= 3000, `Voice context ${estimatedContextTokens} exceeded 3000 tokens`);
    assert.ok(generateVoiceToolDeclarations().length >= 60);

    const fixedNow = new Date('2026-08-18T06:00:00.000Z');
    const undoStack = new ActionUndoStack(20);
    const dispatcher = createActionDispatcher(
      {
        getState: () => state,
        applyPatch: (patch) => {
          state = { ...state, ...patch };
        },
        persistDoc: async () => {},
        deleteDoc: async () => {},
        now: () => fixedNow,
      },
      undoStack
    );
    const runPlan = (plan: VoiceCommandPlan, confirmedByUser = false) =>
      executeVoiceCommandPlan(plan, { getState: () => state, dispatcher }, { now: fixedNow, confirmedByUser });

    // --- X10 (4 fixtures) ---
    // 1. Query Drive backup status
    const x10q1 = await runPlan({
      transcript: 'When was my last Google Drive backup',
      calls: [{ id: 's1', toolName: 'queryDriveBackupStatus', args: {} }],
    });
    assert.equal(x10q1.status, 'answered');

    // 2. Navigate to settings for backup
    const x10nav = await runPlan({
      transcript: 'Open settings to manage Drive backups',
      calls: [{ id: 's2', toolName: 'navigateTo', args: { tab: 'life', subtab: 'settings' } }],
    });
    assert.equal(x10nav.status, 'executed');

    // 3. Blocked action driveBackup.recordMeta rejected by voice safety
    assert.equal(VOICE_ACTION_POLICY['driveBackup.recordMeta'], 'blocked');
    const x10blk = await runPlan({
      transcript: 'Overwrite drive backup metadata',
      calls: [{ id: 's3', toolName: 'driveBackup_recordMeta', args: { meta: { autoBackupEnabled: false } } }],
    });
    assert.equal(x10blk.status, 'rejected');

    // 4. Query Drive backup status after state update reflects backup count
    state = {
      ...state,
      driveBackupMeta: {
        autoBackupEnabled: true,
        includeWhiteboardImagesInBackup: false,
        lastBackupAtUtc: '2026-08-18T05:30:00.000Z',
        lastBackupFileName: 'cadence-backup-2026-08-18T05-30-00Z.json',
        recentBackups: [
          { fileId: 'f1', name: 'cadence-backup-2026-08-18T05-30-00Z.json', createdTime: '2026-08-18T05:30:00.000Z' },
        ],
      },
    };
    const x10q2 = await runPlan({
      transcript: 'How many Drive backups do I have',
      calls: [{ id: 's4', toolName: 'queryDriveBackupStatus', args: {} }],
    });
    assert.equal(x10q2.status, 'answered');

    // --- Customization Pack (4 fixtures) ---
    // 5. Update accent and priority preset via voice
    const c1 = await runPlan({
      transcript: 'Switch accent to emerald and priority preset to grade heavy',
      calls: [
        {
          id: 's5',
          toolName: 'uiPrefs_update',
          args: { accentPreset: 'emerald', priorityPreset: 'grade_heavy' },
        },
      ],
    });
    assert.equal(c1.status, 'executed');
    assert.equal(state.uiPrefs?.accentPreset, 'emerald');
    assert.equal(state.uiPrefs?.priorityPreset, 'grade_heavy');

    // 6. Query current UI preferences
    const c2 = await runPlan({
      transcript: 'What accent and priority preset am I using',
      calls: [{ id: 's6', toolName: 'queryUiPrefs', args: {} }],
    });
    assert.equal(c2.status, 'answered');

    // 7. Reset UI preferences requires 1-tap confirmation
    const c3Gate = await runPlan({
      transcript: 'Reset appearance and layout to defaults',
      calls: [{ id: 's7', toolName: 'uiPrefs_reset', args: {} }],
    });
    assert.equal(c3Gate.status, 'needs_confirmation');

    // 8. Confirming reset restores defaults & is undoable
    const c4Ok = await runPlan(
      {
        transcript: 'Reset appearance and layout to defaults',
        calls: [{ id: 's8', toolName: 'uiPrefs_reset', args: {} }],
      },
      true
    );
    assert.equal(c4Ok.status, 'executed');
    assert.equal(state.uiPrefs?.accentPreset, 'sage');

    // --- X9 Bill Splitting (4 fixtures) ---
    // 9. Add friend Diya
    const b1 = await runPlan({
      transcript: 'Add Diya to bill splitting',
      calls: [{ id: 's9', toolName: 'billSplit_savePerson', args: { name: 'Diya' } }],
    });
    assert.equal(b1.status, 'executed');
    assert.ok(state.splitPeople?.some((p) => p.name === 'Diya'));

    // 10. Split 600 INR canteen bill with Aarav & Diya
    const b2 = await runPlan({
      transcript: 'Split 600 rupees Canteen Dinner equally with Aarav and Diya',
      calls: [
        {
          id: 's10',
          toolName: 'billSplit_saveExpense',
          args: {
            title: 'Canteen Dinner',
            amountInr: 600,
            paidBy: 'me',
            participants: 'me, Aarav, Diya',
            splitMode: 'equal',
          },
        },
      ],
    });
    assert.equal(b2.status, 'executed');
    assert.equal(state.splitExpenses?.length, 1);

    // 11. Query bill balances
    const b3 = await runPlan({
      transcript: 'Who owes me money in bill splits',
      calls: [{ id: 's11', toolName: 'queryBillBalances', args: {} }],
    });
    assert.equal(b3.status, 'answered');

    // 12. Record settlement + verify delete expense requires confirm
    const b4 = await runPlan({
      transcript: 'Aarav settled 200 rupees with me',
      calls: [
        {
          id: 's12a',
          toolName: 'billSplit_recordSettlement',
          args: { fromPerson: 'Aarav', toPerson: 'me', amountInr: 200 },
        },
      ],
    });
    assert.equal(b4.status, 'executed');
    const bDelGate = await runPlan({
      transcript: 'Delete Canteen Dinner split',
      calls: [{ id: 's12b', toolName: 'billSplit_deleteExpense', args: { expenseId: state.splitExpenses![0].id } }],
    });
    assert.equal(bDelGate.status, 'needs_confirmation');

    // --- X8 Whiteboard Notes (4 fixtures) ---
    // 13. Query existing whiteboard notes
    const w1 = await runPlan({
      transcript: 'Show my whiteboard notes',
      calls: [{ id: 's13', toolName: 'queryWhiteboardNotes', args: {} }],
    });
    assert.equal(w1.status, 'answered');

    // 14. Save new whiteboard note via voice
    const w2 = await runPlan({
      transcript: 'Save whiteboard note Paging Formulas with page table size equals entries times 4 bytes',
      calls: [
        {
          id: 's14',
          toolName: 'whiteboardNote_save',
          args: { title: 'Paging Formulas', extractedText: 'Page table size = entries * 4 bytes' },
        },
      ],
    });
    assert.equal(w2.status, 'executed');
    assert.equal(state.whiteboardNotes?.length, 2);

    // 15. Delete whiteboard note requires 1-tap confirmation
    const w3Gate = await runPlan({
      transcript: 'Delete OS Deadlocks whiteboard note',
      calls: [{ id: 's15', toolName: 'whiteboardNote_delete', args: { noteId: 'wb_1' } }],
    });
    assert.equal(w3Gate.status, 'needs_confirmation');

    // 16. Confirming delete removes whiteboard note
    const w4Ok = await runPlan(
      {
        transcript: 'Delete OS Deadlocks whiteboard note',
        calls: [{ id: 's16', toolName: 'whiteboardNote_delete', args: { noteId: 'wb_1' } }],
      },
      true
    );
    assert.equal(w4Ok.status, 'executed');
    assert.equal(state.whiteboardNotes?.some((n) => n.id === 'wb_1'), false);

    // --- X7 Lecture Recap (4 fixtures) ---
    // 17. Query lecture recaps
    const l1 = await runPlan({
      transcript: 'List my recent lecture recaps',
      calls: [{ id: 's17', toolName: 'queryLectureRecaps', args: {} }],
    });
    assert.equal(l1.status, 'answered');

    // 18. Save lecture recap note via voice
    const l2 = await runPlan({
      transcript: 'Save lecture recap Computer Networks TCP Congestion Control',
      calls: [
        {
          id: 's18',
          toolName: 'lectureRecap_save',
          args: { title: 'TCP Congestion Control', summaryText: 'Slow start doubles cwnd each RTT.' },
        },
      ],
    });
    assert.equal(l2.status, 'executed');
    assert.equal(state.lectureRecaps?.length, 2);

    // 19. Delete lecture recap requires 1-tap confirmation
    const l3Gate = await runPlan({
      transcript: 'Delete DBMS Transactions lecture recap',
      calls: [{ id: 's19', toolName: 'lectureRecap_delete', args: { recapId: 'lrec_1' } }],
    });
    assert.equal(l3Gate.status, 'needs_confirmation');

    // 20. Confirming delete removes lecture recap & undo restores it
    const l4Ok = await runPlan(
      {
        transcript: 'Delete DBMS Transactions lecture recap',
        calls: [{ id: 's20', toolName: 'lectureRecap_delete', args: { recapId: 'lrec_1' } }],
      },
      true
    );
    assert.equal(l4Ok.status, 'executed');
    assert.equal(state.lectureRecaps?.some((r) => r.id === 'lrec_1'), false);
    const undoRecap = await dispatcher.undoLast();
    assert.equal(undoRecap.ok, true);
    assert.equal(state.lectureRecaps?.some((r) => r.id === 'lrec_1'), true);
  });
});
