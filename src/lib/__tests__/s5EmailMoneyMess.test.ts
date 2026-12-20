import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMapsUrl } from '../dates';
import {
  MAX_EMAIL_BATCH_SIZE,
  buildAcceptedEntityFromEmail,
  buildEmailReviewItemFromExtraction,
  buildGmailDigestQuery,
  buildGmailMessageUrl,
  dedupeEmailQueue,
  chunkEmailsForBatch,
  classifyGmailError,
  isNewsletterOrBulkEmail,
  matchesSenderWhitelist,
  sanitizePlainText,
} from '../emailDigest';
import { computeRecoverySummary } from '../gymEngine';
import {
  computeMessCycleWeekIndex,
  dishMatchesDietaryFilter,
  getTodayMessStatus,
  isFavoriteDish,
  mergeMessImportRowsIntoSchedule,
  parseMessImportDraft,
} from '../mess';
import {
  buildPaymentsCsv,
  buildRecurringDueIcs,
  computeBudgetStatus,
  computeNextDueDateLocal,
  findDuplicatePayment,
  getDueSoonRecurringDues,
  learnMerchantCategory,
  parseBankAlertEmail,
} from '../payments';
import { SCHEMA_VERSION, type Course, type MessSchedule, type PaymentItem, type RecurringDue } from '../../types/cadence';

describe('S4 Fixes — 14-day Recovery Baseline Progress', () => {
  it('shows Collecting data (X of 14 days) until 14 full days of sleep/RHR history exist', () => {
    const partial = computeRecoverySummary(
      [
        { ownerId: 'u1', dateLocal: '2026-09-08', sleepHours: 7.0, source: 'ios_shortcut', updatedAtUtc: '2026-09-08T02:00:00Z', schemaVersion: SCHEMA_VERSION },
        { ownerId: 'u1', dateLocal: '2026-09-09', sleepHours: 7.2, source: 'ios_shortcut', updatedAtUtc: '2026-09-09T02:00:00Z', schemaVersion: SCHEMA_VERSION },
        { ownerId: 'u1', dateLocal: '2026-09-10', sleepHours: 7.5, source: 'ios_shortcut', updatedAtUtc: '2026-09-10T02:00:00Z', schemaVersion: SCHEMA_VERSION },
      ],
      '2026-09-10'
    );
    assert.equal(partial.hasFull14DayBaseline, false);
    assert.match(partial.baselineProgressLabel, /Collecting data \(3 of 14 days\)/);
  });
});

describe('S5a — Read-Only Gmail Digest, Newsletter Skip, Batching & Review Queue', () => {
  const sampleCourses: Course[] = [
    {
      ownerId: 'u1',
      id: 'c_os',
      code: 'CS304',
      name: 'Operating Systems',
      professorEmail: 'sharma@campus.edu',
      color: '#2563EB',
      scheduleBlocksById: {},
      schemaVersion: SCHEMA_VERSION,
    },
  ];

  it('strips HTML/scripts/markdown cleanly and builds safe Gmail deep links', () => {
    const clean = sanitizePlainText('<script>alert(1)</script><p>Submit <b>Lab 4</b> &amp; report</p>');
    assert.equal(clean, 'Submit Lab 4 & report');
    assert.equal(buildGmailMessageUrl('msg_123'), 'https://mail.google.com/mail/u/0/#all/msg_123');
  });

  it('skips newsletters/bulk emails before AI while preserving critical academic notices', () => {
    const promo = isNewsletterOrBulkEmail({
      from: 'Newsletter <newsletter@brand.com>',
      subject: 'Weekly Digest: 50% off courses',
      listUnsubscribe: '<mailto:unsub@brand.com>',
    });
    assert.equal(promo.skip, true);

    const examNotice = isNewsletterOrBulkEmail({
      from: 'Exam Cell <examcell@campus.edu>',
      subject: 'Midsem Exam Seating Plan & Hall Ticket',
      precedence: 'list',
    });
    assert.equal(examNotice.skip, false);
  });

  it('matches sender whitelist + course professor emails and caps batch size at 10', () => {
    assert.equal(matchesSenderWhitelist('Prof Sharma <sharma@campus.edu>', ['@iit.ac.in'], sampleCourses), true);
    assert.equal(matchesSenderWhitelist('Random <foo@gmail.com>', ['@iit.ac.in'], sampleCourses), false);

    const batches = chunkEmailsForBatch(Array.from({ length: 23 }, (_, i) => i), 10);
    assert.equal(MAX_EMAIL_BATCH_SIZE, 10);
    assert.deepEqual(batches.map((b) => b.length), [10, 10, 3]);

    const q = buildGmailDigestQuery({ whitelist: ['@campus.edu'], courses: sampleCourses, daysWindow: 14 });
    assert.match(q, /newer_than:14d/);
    assert.match(q, /from:campus\.edu/);
    assert.match(q, /from:sharma@campus\.edu/);
  });

  it('classifies token expiry and workspace admin blocks cleanly', () => {
    assert.equal(classifyGmailError(401, 'Invalid Credentials').reason, 'token_expired');
    assert.equal(classifyGmailError(403, 'admin_policy_enforced').reason, 'workspace_blocked');
  });

  it('converts accepted email review items to tasks or exam events without duplicating messageId', () => {
    const item = buildEmailReviewItemFromExtraction({
      extracted: {
        messageId: 'm_exam_1',
        actionable: true,
        category: 'exam',
        title: 'CS304 Midsem Exam',
        summary: 'Held in LH-101 at 10:00 AM',
        dateLocal: '2026-09-20',
        timeLocal: '10:00',
        endTimeLocal: '12:00',
        location: 'LH-101',
        courseHint: 'CS304',
        confidence: 'high',
      },
      from: 'sharma@campus.edu',
      subject: 'CS304 Midsem',
      receivedAtUtc: '2026-09-10T04:00:00Z',
      courses: sampleCourses,
      tasks: [],
      academicEvents: [],
      emailReviewQueue: [],
      processedEmailIds: [],
    });
    assert.equal(item.linkedCourseId, 'c_os');
    assert.equal(item.duplicateOf, undefined);

    const built = buildAcceptedEntityFromEmail({
      item,
      ownerId: 'u1',
      courses: sampleCourses,
      timeZone: 'Asia/Kolkata',
      nowIso: '2026-09-10T05:00:00Z',
    });
    assert.equal(built.kind, 'academicEvent');
    if (built.kind === 'academicEvent') {
      assert.equal(built.event.type, 'exam');
      assert.equal(built.event.startDate, '2026-09-20');
      assert.equal(built.event.room, 'LH-101');
      assert.equal(built.event.sourceMessageId, 'm_exam_1');
    }
  });

  it('Bug F: same sender/subject/date re-synced under a new messageId is flagged duplicate', () => {
    const first = buildEmailReviewItemFromExtraction({
      extracted: {
        messageId: 'm_exam_1',
        actionable: true,
        category: 'exam',
        title: 'CS304 Midsem Exam',
        summary: 'Held in LH-101 at 10:00 AM',
        dateLocal: '2026-09-20',
        timeLocal: '10:00',
        courseHint: 'CS304',
        confidence: 'high',
      },
      from: 'sharma@campus.edu',
      subject: 'CS304 Midsem',
      receivedAtUtc: '2026-09-10T04:00:00Z',
      courses: sampleCourses,
      tasks: [],
      academicEvents: [],
      emailReviewQueue: [],
      processedEmailIds: [],
    });
    assert.equal(first.duplicateOf, undefined);

    // Same event re-synced with a brand-new Gmail messageId must not queue again.
    const dup = buildEmailReviewItemFromExtraction({
      extracted: {
        messageId: 'm_exam_1_resync',
        actionable: true,
        category: 'exam',
        title: 'CS304 Midsem Exam',
        summary: 'Held in LH-101 at 10:00 AM',
        dateLocal: '2026-09-20',
        timeLocal: '10:00',
        courseHint: 'CS304',
        confidence: 'high',
      },
      from: 'sharma@campus.edu',
      subject: 'CS304 Midsem',
      receivedAtUtc: '2026-09-11T04:00:00Z',
      courses: sampleCourses,
      tasks: [],
      academicEvents: [],
      emailReviewQueue: [first],
      processedEmailIds: [],
    });
    assert.equal(dup.duplicateOf, first.id);
    assert.equal(dup.possibleDuplicateReason, 'Same email already in review queue');
  });

  it('Bug F: dedupeEmailQueue collapses existing queue duplicates by (sender+subject+date)', () => {
    const newest = buildEmailReviewItemFromExtraction({
      extracted: {
        messageId: 'm_new',
        actionable: true,
        category: 'exam',
        title: 'CS304 Midsem',
        summary: 'Held in LH-101 at 10:00 AM',
        dateLocal: '2026-09-20',
        timeLocal: '10:00',
        courseHint: 'CS304',
        confidence: 'high',
      },
      from: 'sharma@campus.edu',
      subject: 'CS304 Midsem',
      receivedAtUtc: '2026-09-11T04:00:00Z',
      courses: sampleCourses,
      tasks: [],
      academicEvents: [],
      emailReviewQueue: [],
      processedEmailIds: [],
    });
    const older1 = buildEmailReviewItemFromExtraction({
      extracted: {
        messageId: 'm_old_1',
        actionable: true,
        category: 'exam',
        title: 'CS304 Midsem',
        summary: 'Held in LH-101 at 10:00 AM',
        dateLocal: '2026-09-20',
        timeLocal: '10:00',
        courseHint: 'CS304',
        confidence: 'high',
      },
      from: 'sharma@campus.edu',
      subject: 'CS304 Midsem',
      receivedAtUtc: '2026-09-10T04:00:00Z',
      courses: sampleCourses,
      tasks: [],
      academicEvents: [],
      emailReviewQueue: [],
      processedEmailIds: [],
    });
    const older2 = buildEmailReviewItemFromExtraction({
      extracted: {
        messageId: 'm_old_2',
        actionable: true,
        category: 'exam',
        title: 'CS304 Midsem',
        summary: 'Held in LH-101 at 10:00 AM',
        dateLocal: '2026-09-20',
        timeLocal: '10:00',
        courseHint: 'CS304',
        confidence: 'high',
      },
      from: 'sharma@campus.edu',
      subject: 'CS304 Midsem',
      receivedAtUtc: '2026-09-09T04:00:00Z',
      courses: sampleCourses,
      tasks: [],
      academicEvents: [],
      emailReviewQueue: [],
      processedEmailIds: [],
    });
    // Unrelated item should survive dedupe
    const unrelated = buildEmailReviewItemFromExtraction({
      extracted: {
        messageId: 'm_unrelated',
        actionable: true,
        category: 'exam',
        title: 'PHYS101 Lab',
        summary: 'Lab report due',
        dateLocal: '2026-09-21',
        timeLocal: '14:00',
        courseHint: 'PHYS101',
        confidence: 'high',
      },
      from: 'prof@campus.edu',
      subject: 'PHYS101 Lab Reminder',
      receivedAtUtc: '2026-09-10T04:00:00Z',
      courses: sampleCourses,
      tasks: [],
      academicEvents: [],
      emailReviewQueue: [],
      processedEmailIds: [],
    });

    const result = dedupeEmailQueue([older1, older2, newest, unrelated]);

    // All 4 items kept; duplicates from same (sender+subject+date) are dismissed
    assert.equal(result.length, 4);
    // Newest should be kept with status 'pending'
    const kept = result.find((i) => i.id === newest.id);
    assert.ok(kept);
    assert.equal(kept.status, 'pending');
    // Older duplicates should be dismissed
    const dismissed = result.filter((i) => i.id === older1.id || i.id === older2.id);
    assert.equal(dismissed.length, 2);
    assert.ok(dismissed.every((i) => i.status === 'dismissed'));
    // Unrelated item should be preserved with pending status
    const keptUnrelated = result.find((i) => i.id === unrelated.id);
    assert.ok(keptUnrelated);
    assert.equal(keptUnrelated.status, 'pending');
  });
});

describe('S5b — Money, Recurring Dues, Mess Realism & Campus Maps', () => {
  it('parses Indian bank/UPI alerts locally with regex first and learns merchant categories', () => {
    const parsed = parseBankAlertEmail({
      from: 'alerts@hdfcbank.net',
      subject: 'UPI txn alert',
      bodyText: 'Rs. 185.00 debited from A/c XX1234 on 10-09-26 to Swiggy Instamart via UPI Ref 123456.',
    });
    assert.ok(parsed);
    assert.equal(parsed.amount, 185);
    assert.equal(parsed.paymentMethod, 'UPI');
    assert.equal(parsed.direction, 'debit');
    assert.equal(parsed.category, 'Food & Canteen');

    const mem = learnMerchantCategory({}, 'Campus Xerox', 'Stationery');
    const learned = parseBankAlertEmail({
      from: 'alerts@icicibank.com',
      subject: 'Card Alert',
      bodyText: 'INR 60 spent on ICICI Credit Card at Campus Xerox on 10-09-26.',
      merchantCategoryMemory: mem,
    });
    assert.ok(learned);
    assert.equal(learned.category, 'Stationery');
    assert.equal(learned.paymentMethod, 'Card');

    // OTP messages are ignored
    const otp = parseBankAlertEmail({
      from: 'alerts@hdfcbank.net',
      subject: 'OTP',
      bodyText: 'Your OTP for Rs. 500 transaction is 123456.',
    });
    assert.equal(otp, null);
  });

  it('detects duplicate payments, computes exact monthly budget cycle, exports CSV and .ics dues', () => {
    const payments: PaymentItem[] = [
      {
        ownerId: 'u1',
        id: 'p1',
        amount: 450,
        currency: 'INR',
        merchant: 'Swiggy',
        category: 'Food & Canteen',
        paymentMethod: 'UPI',
        source: 'manual',
        timestampUtc: '2026-09-06T08:00:00Z',
        schemaVersion: SCHEMA_VERSION,
      },
      {
        ownerId: 'u1',
        id: 'p2',
        amount: 700,
        currency: 'INR',
        merchant: 'Uber',
        category: 'Transport',
        paymentMethod: 'UPI',
        source: 'manual',
        timestampUtc: '2026-09-07T08:00:00Z',
        schemaVersion: SCHEMA_VERSION,
      },
    ];

    const dup = findDuplicatePayment({
      emailId: 'e_new',
      amount: 450,
      merchant: 'Swiggy',
      timestampUtc: '2026-09-06T10:00:00Z',
      payments,
      paymentReviewQueue: [],
      processedPaymentEmailIds: [],
    });
    assert.equal(dup.hardSkip, false);
    assert.equal(dup.duplicateOfId, 'p1');

    const budget = computeBudgetStatus({
      payments,
      monthlyBudget: 1000,
      budgetCycleDay: 5,
      categoryBudgets: { 'Food & Canteen': 400 },
      todayLocal: '2026-09-10',
      timeZone: 'Asia/Kolkata',
    });
    assert.equal(budget.cycleStartLocal, '2026-09-05');
    assert.equal(budget.cycleEndLocal, '2026-10-04');
    assert.equal(budget.spent, 1150);
    assert.equal(budget.isOverBudget, true);
    assert.equal(budget.overBy, 150);
    assert.equal(budget.categoryBreakdown.find((c) => c.category === 'Food & Canteen')?.isOverBudget, true);

    const csv = buildPaymentsCsv(payments, 'Asia/Kolkata');
    assert.match(csv, /^Date,Time,Merchant,Category,Method,Amount \(INR\),Source,Notes/);
    assert.match(csv, /Swiggy/);

    const due: RecurringDue = {
      ownerId: 'u1',
      id: 'd1',
      title: 'Hostel Mess Bill',
      amount: 4500,
      dueDateLocal: '2026-09-14',
      frequency: 'monthly',
      paid: false,
      schemaVersion: SCHEMA_VERSION,
    };
    assert.equal(computeNextDueDateLocal('2026-09-14', 'monthly'), '2026-10-14');
    assert.equal(getDueSoonRecurringDues([due], '2026-09-10', 7).length, 1);
    const ics = buildRecurringDueIcs(due, 'Asia/Kolkata');
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /SUMMARY:Due: Hostel Mess Bill/);
  });

  it('handles 1-4 week rotating mess menu, dietary filters, favorites, and photo import review merge', () => {
    assert.equal(computeMessCycleWeekIndex('2026-09-14', '2026-09-07', 2), 1);
    assert.equal(dishMatchesDietaryFilter('Chicken Biryani', 'veg'), false);
    assert.equal(dishMatchesDietaryFilter('Boiled Egg', 'eggetarian'), true);
    assert.equal(dishMatchesDietaryFilter('Paneer Butter Masala', 'veg'), true);
    assert.equal(isFavoriteDish('Paneer Butter Masala', ['paneer']), true);

    const schedule: MessSchedule = {
      ownerId: 'u1',
      cycleWeeks: 2,
      cycleStartDate: '2026-09-07',
      offDates: [],
      skippedMealsByDate: { '2026-09-14': ['Dinner'] },
      days: {
        w1_d1: [
          {
            type: 'Lunch',
            startLocal: '12:30',
            endLocal: '14:00',
            items: ['Paneer Butter Masala', 'Chicken Curry', 'Roti'],
            reminderEnabled: false,
            reminderMinutesBefore: 15,
          },
          {
            type: 'Dinner',
            startLocal: '20:00',
            endLocal: '21:30',
            items: ['Dal Tadka', 'Rice'],
            reminderEnabled: false,
            reminderMinutesBefore: 15,
          },
        ],
      },
      schemaVersion: SCHEMA_VERSION,
    };

    const status = getTodayMessStatus({
      messSchedule: schedule,
      dateLocal: '2026-09-14', // Monday of week 2 (w1_d1)
      now: new Date('2026-09-14T07:30:00Z'), // 13:00 IST (during Lunch)
      timeZone: 'Asia/Kolkata',
      dietaryFilter: 'veg',
      favoriteDishes: ['paneer'],
    });
    assert.equal(status.weekIndex, 1);
    assert.equal(status.meals[0].status, 'serving_now');
    assert.deepEqual(status.meals[0].visibleItems, ['Paneer Butter Masala', 'Roti']);
    assert.equal(status.meals[0].hiddenByDietCount, 1);
    assert.deepEqual(status.meals[0].favoriteItems, ['Paneer Butter Masala']);
    assert.equal(status.meals[1].skipped, true);

    const parsed = parseMessImportDraft({
      cycleWeeks: 2,
      rows: [
        { weekIndex: 0, dayOfWeek: 1, type: 'Breakfast', startLocal: '07:30', endLocal: '09:00', items: ['Poha', 'Tea'], confidence: 'high' },
        { weekIndex: 0, dayOfWeek: 1, type: 'Snacks', startLocal: '17:00', endLocal: '18:00', items: [], confidence: 'low' },
      ],
    });
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.rows.length, 2);
      assert.equal(parsed.rows[1].confidence, 'low');
      const merged = mergeMessImportRowsIntoSchedule(schedule, parsed.rows, parsed.cycleWeeks);
      assert.equal(merged.days.w0_d1.length, 2);
    }

    const mapUrl = buildMapsUrl('LH-101', { campusPrefix: 'IIT Delhi' });
    assert.match(mapUrl, /IIT(%20|\+)Delhi/i);
    assert.match(mapUrl, /LH-101/);
  });
});
