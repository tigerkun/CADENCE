import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeCourseAttendanceStreak,
  computeCourseAttendance,
  computeOverallAttendance,
} from '../attendance';
import type { AcademicTerm, AttendanceLog, Course, ScheduleBlock } from '../../types/cadence';

const SCHEMA_VERSION = 1 as any;

function course(id: string, blocks: ScheduleBlock[]): Course {
  const byId: Record<string, ScheduleBlock> = {};
  for (const b of blocks) byId[b.blockId] = b;
  return {
    ownerId: 'u1',
    id,
    code: 'CSE101',
    name: 'Intro to CS',
    color: '#1D4ED8',
    scheduleBlocksById: byId,
    isSample: false,
    schemaVersion: SCHEMA_VERSION,
  } as Course;
}

function log(courseId: string, blockId: string, dateLocal: string, status: 'attended' | 'missed' | 'cancelled'): AttendanceLog {
  return {
    ownerId: 'u1',
    id: `${courseId}_${blockId}_${dateLocal}`,
    courseId,
    blockId,
    dateLocal,
    status,
    updatedAtUtc: `${dateLocal}T10:00:00.000Z`,
    schemaVersion: SCHEMA_VERSION,
  };
}

const monBlock: ScheduleBlock = { blockId: 'b1', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' };
const term: AcademicTerm = {
  id: 't1', ownerId: 'u1', name: 'Fall', semesterStartDate: '2026-11-01', semesterEndDate: '2026-12-31',
  isSample: false, schemaVersion: SCHEMA_VERSION, updatedAtUtc: '2026-11-01T00:00:00.000Z',
} as AcademicTerm;

const mondays = ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21'];

describe('Course Attendance Streak', () => {
  it('counts consecutive attended class days ending at the most recent class day', () => {
    const c = course('c1', [monBlock]);
    const logs = mondays.map((d) => log('c1', 'b1', d, 'attended'));
    const s = computeCourseAttendanceStreak({ course: c, logs, todayLocal: '2026-12-25' });
    assert.equal(s.currentStreak, 4);
    assert.equal(s.bestStreak, 4);
    assert.equal(s.lastClassDate, '2026-12-21');
    assert.equal(s.lastStatus, 'attended');
  });

  it('missed most recent class day resets streak to 0', () => {
    const c = course('c1', [monBlock]);
    const logs = [
      log('c1', 'b1', '2026-11-30', 'attended'),
      log('c1', 'b1', '2026-12-07', 'attended'),
      log('c1', 'b1', '2026-12-14', 'attended'),
      log('c1', 'b1', '2026-12-21', 'missed'),
    ];
    const s = computeCourseAttendanceStreak({ course: c, logs, todayLocal: '2026-12-25' });
    assert.equal(s.currentStreak, 0);
    assert.equal(s.lastStatus, 'missed');
  });

  it('unmarked most recent class day is neutral, streak continues from previous', () => {
    const c = course('c1', [monBlock]);
    const logs = [
      log('c1', 'b1', '2026-11-30', 'attended'),
      log('c1', 'b1', '2026-12-07', 'attended'),
      log('c1', 'b1', '2026-12-14', 'attended'),
      // 2026-12-21 unmarked
    ];
    const s = computeCourseAttendanceStreak({ course: c, logs, todayLocal: '2026-12-25' });
    assert.equal(s.currentStreak, 3);
    assert.equal(s.lastStatus, 'attended'); // last logged class day (Dec 14); Dec 21 unmarked is neutral
  });

  it('missed day breaks the chain; earlier streak preserved in best', () => {
    const c = course('c1', [monBlock]);
    const logs = [
      log('c1', 'b1', '2026-11-30', 'attended'),
      log('c1', 'b1', '2026-12-07', 'attended'),
      log('c1', 'b1', '2026-12-14', 'missed'),
      log('c1', 'b1', '2026-12-21', 'attended'),
    ];
    const s = computeCourseAttendanceStreak({ course: c, logs, todayLocal: '2026-12-25' });
    assert.equal(s.currentStreak, 1);
    assert.equal(s.bestStreak, 2);
  });

  it('cancelled class days are neutral', () => {
    const c = course('c1', [monBlock]);
    const logs = [
      log('c1', 'b1', '2026-11-30', 'attended'),
      log('c1', 'b1', '2026-12-07', 'cancelled'),
      log('c1', 'b1', '2026-12-14', 'attended'),
      log('c1', 'b1', '2026-12-21', 'attended'),
    ];
    const s = computeCourseAttendanceStreak({ course: c, logs, todayLocal: '2026-12-25' });
    assert.equal(s.currentStreak, 3);
  });

  it('no logs -> streak 0', () => {
    const c = course('c1', [monBlock]);
    const s = computeCourseAttendanceStreak({ course: c, logs: [], todayLocal: '2026-12-25' });
    assert.equal(s.currentStreak, 0);
    assert.equal(s.lastClassDate, null);
  });
});

describe('Course Attendance Metrics', () => {
  it('computeCourseAttendance returns present % and mustAttendNext', () => {
    const c = course('c1', [monBlock]);
    const logs = [
      log('c1', 'b1', '2026-12-21', 'attended'),
      log('c1', 'b1', '2026-12-14', 'attended'),
      log('c1', 'b1', '2026-12-07', 'missed'),
    ];
    const s = computeCourseAttendance(c, term, logs, 'to_date', 75);
    assert.equal(s.attended, 2);
    assert.equal(s.missed, 1);
    assert.equal(s.currentPct, 66.7);
    assert.equal(s.targetPct, 75);
    assert.ok(s.mustAttendNext > 0);
  });

  it('computeOverallAttendance aggregates across courses', () => {
    const c1 = course('c1', [monBlock]);
    const c2 = course('c2', [{ ...monBlock, blockId: 'b2' }]);
    const logs = [
      log('c1', 'b1', '2026-12-21', 'attended'),
      log('c2', 'b2', '2026-12-21', 'attended'),
      log('c1', 'b1', '2026-12-14', 'missed'),
    ];
    const s = computeOverallAttendance([c1, c2], term, logs, 'to_date', 75);
    assert.equal(s.attended, 2);
    assert.equal(s.missed, 1);
    assert.equal(s.totalTermOccurrences, 18); // 2 courses x 9 Mondays in term
  });
});
