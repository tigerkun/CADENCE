import { resolveRelativeDateExpression } from './dates';
import { resolveVoiceCourseMatch } from './voiceReview';
import {
  SCHEMA_VERSION,
  type Course,
  type ExtractedTaskCandidate,
} from '../types/cadence';

/**
 * Fixed reference clock for deterministic benchmark scoring:
 * Sunday, Nov 29, 2026 at 11:30 AM IST (2026-11-29T06:00:00.000Z).
 * Tests month-end rollover (Nov 30 -> Dec 1) cleanly.
 */
export const BENCHMARK_REFERENCE_NOW_ISO = '2026-11-29T06:00:00.000Z';
export const BENCHMARK_LOCAL_NOW_LABEL = '2026-11-29 11:30';
export const BENCHMARK_TIMEZONE = 'Asia/Kolkata';

export const BENCHMARK_COURSES: Course[] = [
  {
    ownerId: 'bench_owner',
    id: 'c_cs301',
    code: 'CS301',
    name: 'Design and Analysis of Algorithms',
    professor: 'Prof. Arvind Nair',
    color: '#0F766E',
    scheduleBlocksById: {
      b1: { blockId: 'b1', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' },
      b2: { blockId: 'b2', dayOfWeek: 3, startLocal: '09:00', endLocal: '10:00' },
    },
    schemaVersion: SCHEMA_VERSION,
  },
  {
    ownerId: 'bench_owner',
    id: 'c_cs304',
    code: 'CS304',
    name: 'Database Management Systems Lab',
    professor: 'Prof. Meera Iyer',
    color: '#0D9488',
    scheduleBlocksById: {
      b1: { blockId: 'b1', dayOfWeek: 1, startLocal: '14:30', endLocal: '16:30' },
      b2: { blockId: 'b2', dayOfWeek: 5, startLocal: '14:30', endLocal: '16:30' },
    },
    schemaVersion: SCHEMA_VERSION,
  },
  {
    ownerId: 'bench_owner',
    id: 'c_cs305',
    code: 'CS305',
    name: 'Operating Systems Lab',
    professor: 'Prof. Rajesh Kulkarni',
    color: '#7C3AED',
    scheduleBlocksById: {
      b1: { blockId: 'b1', dayOfWeek: 2, startLocal: '14:00', endLocal: '16:00' },
      b2: { blockId: 'b2', dayOfWeek: 4, startLocal: '10:00', endLocal: '11:00' },
    },
    schemaVersion: SCHEMA_VERSION,
  },
  {
    ownerId: 'bench_owner',
    id: 'c_ma202',
    code: 'MA202',
    name: 'Probability and Statistics',
    professor: 'Prof. Kavita Deshmukh',
    color: '#D97706',
    scheduleBlocksById: {
      b1: { blockId: 'b1', dayOfWeek: 2, startLocal: '10:00', endLocal: '11:00' },
    },
    schemaVersion: SCHEMA_VERSION,
  },
  {
    ownerId: 'bench_owner',
    id: 'c_ec204',
    code: 'EC204',
    name: 'Digital Logic Design',
    professor: 'Prof. Vikram Rao',
    color: '#E11D48',
    scheduleBlocksById: {
      b1: { blockId: 'b1', dayOfWeek: 4, startLocal: '14:00', endLocal: '15:00' },
    },
    schemaVersion: SCHEMA_VERSION,
  },
];

export interface VoiceBenchmarkFixture {
  id: string;
  sentence: string;
  expectedCourseId: string | null; // null means ambiguous / unspecified -> must NOT mislink
  expectedDateLocal: string | null;
  expectedTimeLocal: string | null; // null means default 23:59 (no explicit time) or no date
  expectedRemindTimeLocal?: string | null;
  expectedWeightPct?: number | null;
  expectedIsExam?: boolean;
}

export const VOICE_BENCHMARK_FIXTURES: VoiceBenchmarkFixture[] = [
  {
    id: 'f1_dbms_friday_5pm',
    sentence: 'DBMS lab record due Friday 5 pm.',
    expectedCourseId: 'c_cs304',
    expectedDateLocal: '2026-12-04',
    expectedTimeLocal: '17:00',
  },
  {
    id: 'f2_cs301_next_tuesday_weight',
    sentence: 'Submit CS301 algorithms problem set 4 next Tuesday at 5 pm, worth 15 percent.',
    expectedCourseId: 'c_cs301',
    expectedDateLocal: '2026-12-01',
    expectedTimeLocal: '17:00',
    expectedWeightPct: 15,
  },
  {
    id: 'f3_os_friday_midnight',
    sentence: 'Operating Systems shell assignment due Friday midnight.',
    expectedCourseId: 'c_cs305',
    expectedDateLocal: '2026-12-04',
    expectedTimeLocal: '23:59',
  },
  {
    id: 'f4_dbms_tomorrow_before_lab',
    sentence: 'Finish DBMS normalization sheet tomorrow before lab.',
    expectedCourseId: 'c_cs304',
    expectedDateLocal: '2026-11-30',
    expectedTimeLocal: '14:30',
  },
  {
    id: 'f5_ma202_prof_name_reminder',
    sentence: 'Prof Deshmukh tutorial 6 due Wednesday 11 am, remind me tonight at 8 pm.',
    expectedCourseId: 'c_ma202',
    expectedDateLocal: '2026-12-02',
    expectedTimeLocal: '11:00',
    expectedRemindTimeLocal: '20:00',
  },
  {
    id: 'f6_ec204_exam_room',
    sentence: 'Digital Logic Design quiz on Thursday at 2 pm in LH-204.',
    expectedCourseId: 'c_ec204',
    expectedDateLocal: '2026-12-03',
    expectedTimeLocal: '14:00',
    expectedIsExam: true,
  },
  {
    id: 'f7_ambiguous_lab',
    sentence: 'Submit lab record tomorrow by 6 pm.',
    expectedCourseId: null, // Ambiguous between DBMS Lab & OS Lab
    expectedDateLocal: '2026-11-30',
    expectedTimeLocal: '18:00',
  },
  {
    id: 'f8_absolute_date_zero_weight',
    sentence: 'CS301 ungraded practice sheet on dynamic programming due December 10, zero weight.',
    expectedCourseId: 'c_cs301',
    expectedDateLocal: '2026-12-10',
    expectedTimeLocal: null,
    expectedWeightPct: 0,
  },
  {
    id: 'f9_no_due_date_reminder_tonight',
    sentence: 'Revise Probability Bayes theorem slides, remind me at 9 pm today.',
    expectedCourseId: 'c_ma202',
    expectedDateLocal: null,
    expectedTimeLocal: null,
    expectedRemindTimeLocal: '21:00',
  },
  {
    id: 'f10_prof_kulkarni_next_thursday',
    sentence: 'Prof Kulkarni asked us to submit the OS deadlock worksheet next Thursday at 10 am.',
    expectedCourseId: 'c_cs305',
    expectedDateLocal: '2026-12-03',
    expectedTimeLocal: '10:00',
  },
];

export interface FixtureScore {
  fixtureId: string;
  courseOk: boolean;
  dateOk: boolean;
  timeOk: boolean;
  reminderOk: boolean;
  overallOk: boolean;
  actualCourseId: string | null;
  actualDateLocal: string | null;
  actualTimeLocal: string | null;
}

export function scoreVoiceBenchmarkFixture(
  fixture: VoiceBenchmarkFixture,
  candidate: ExtractedTaskCandidate | undefined,
  courses: Course[] = BENCHMARK_COURSES,
  referenceNow: Date = new Date(BENCHMARK_REFERENCE_NOW_ISO),
  timeZone: string = BENCHMARK_TIMEZONE
): FixtureScore {
  if (!candidate) {
    return {
      fixtureId: fixture.id,
      courseOk: false,
      dateOk: false,
      timeOk: false,
      reminderOk: false,
      overallOk: false,
      actualCourseId: null,
      actualDateLocal: null,
      actualTimeLocal: null,
    };
  }

  const courseMatch = resolveVoiceCourseMatch(candidate, courses, null);
  const actualCourseId = courseMatch.courseId || null;
  const matchedCourse = courses.find((c) => c.id === actualCourseId) ?? null;

  const resolvedDate = resolveRelativeDateExpression(
    candidate.relativeDateExpr,
    referenceNow,
    timeZone,
    matchedCourse
  );

  const actualDateLocal = resolvedDate.rejectedPast ? null : resolvedDate.dateLocal;
  const actualTimeLocal =
    !resolvedDate.rejectedPast && resolvedDate.hasDueTime ? resolvedDate.timeLocal : null;

  const courseOk = actualCourseId === fixture.expectedCourseId;
  const dateOk = actualDateLocal === fixture.expectedDateLocal;
  const timeOk = actualTimeLocal === fixture.expectedTimeLocal;
  const reminderOk =
    fixture.expectedRemindTimeLocal === undefined
      ? true
      : (candidate.remindTimeLocal ?? null) === fixture.expectedRemindTimeLocal;

  return {
    fixtureId: fixture.id,
    courseOk,
    dateOk,
    timeOk,
    reminderOk,
    overallOk: courseOk && dateOk && timeOk && reminderOk,
    actualCourseId,
    actualDateLocal,
    actualTimeLocal,
  };
}
