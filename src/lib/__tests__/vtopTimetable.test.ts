import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCoursesFromVtopDraft,
  deterministicBlockId,
  deterministicCourseId,
  normalizeCourseCodeKey,
  parseVtopPastedText,
  postProcessVtopTimetable,
  suggestClassroomPreselect,
  type VtopTimetableDraft,
  type VtopTimetableRaw,
} from '../vtopTimetable';
import type { Course } from '../../types/cadence';

const baseRaw = (over: Partial<VtopTimetableRaw> = {}): VtopTimetableRaw => ({
  courses: [
    { code: 'CS1001', title: 'Database Systems', lectures: 3, tutorials: 1, practices: 0, jams: 0, credits: 4, faculty: 'Dr. Sharma', slots: ['A1'] },
    { code: 'CS1002', title: 'Operating Systems', faculty: 'Prof. Rao', slots: ['B2'] },
  ],
  blocks: [
    { courseCode: 'CS1001', blockType: 'theory', slot: 'A1', venue: 'LH-201', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00', confidence: 'high' },
    { courseCode: 'CS1002', blockType: 'theory', slot: 'B2', venue: 'LH-105', dayOfWeek: 1, startLocal: '10:00', endLocal: '11:00', confidence: 'high' },
  ],
  ...over,
});

describe('postProcessVtopTimetable', () => {
  it('keeps valid blocks and builds course info with L-T-P-J-C', () => {
    const d = postProcessVtopTimetable(baseRaw());
    assert.equal(d.courses.length, 2);
    assert.equal(d.courses[0].ltpjc, '3-1-0-0-4');
    assert.equal(d.blocks.length, 2);
    assert.equal(d.warnings.length, 0);
  });

  it('drops blocks with impossible times and warns', () => {
    const d = postProcessVtopTimetable(
      baseRaw({
        blocks: [
          { courseCode: 'CS1001', dayOfWeek: 1, startLocal: '25:00', endLocal: '26:00', confidence: 'high' },
          { courseCode: 'CS1001', dayOfWeek: 1, startLocal: '09:00', endLocal: '08:00', confidence: 'high' },
        ],
      })
    );
    assert.equal(d.blocks.length, 0);
    assert.match(d.warnings.join(' '), /invalid|impossible|time|unparseable|not after/i);
  });

  it('merges adjacent lab periods of the same course/day/venue into one block', () => {
    const d = postProcessVtopTimetable(
      baseRaw({
        blocks: [
          { courseCode: 'CS1002', blockType: 'lab', slot: 'L1', venue: 'LAB-3', dayOfWeek: 3, startLocal: '13:00', endLocal: '14:00', confidence: 'high' },
          { courseCode: 'CS1002', blockType: 'lab', slot: 'L2', venue: 'LAB-3', dayOfWeek: 3, startLocal: '14:00', endLocal: '15:00', confidence: 'high' },
          { courseCode: 'CS1002', blockType: 'lab', slot: 'L3', venue: 'LAB-3', dayOfWeek: 3, startLocal: '15:00', endLocal: '16:00', confidence: 'high' },
        ],
      })
    );
    assert.equal(d.blocks.length, 1);
    assert.equal(d.blocks[0].startLocal, '13:00');
    assert.equal(d.blocks[0].endLocal, '16:00');
    assert.equal(d.blocks[0].mergedFrom, 3);
  });

  it('does NOT merge non-adjacent or different-venue lab periods', () => {
    const d = postProcessVtopTimetable(
      baseRaw({
        blocks: [
          { courseCode: 'CS1002', blockType: 'lab', venue: 'LAB-3', dayOfWeek: 3, startLocal: '13:00', endLocal: '14:00', confidence: 'high' },
          { courseCode: 'CS1002', blockType: 'lab', venue: 'LAB-4', dayOfWeek: 3, startLocal: '14:00', endLocal: '15:00', confidence: 'high' },
        ],
      })
    );
    assert.equal(d.blocks.length, 2);
  });

  it('flags overlapping blocks as a warning but keeps both', () => {
    const d = postProcessVtopTimetable(
      baseRaw({
        blocks: [
          { courseCode: 'CS1001', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:30', confidence: 'high' },
          { courseCode: 'CS1002', dayOfWeek: 1, startLocal: '10:00', endLocal: '11:00', confidence: 'high' },
        ],
      })
    );
    assert.equal(d.blocks.length, 2);
    assert.match(d.warnings.join(' '), /overlap/i);
  });

  it('marks low-confidence cells and copies lowConfidenceFields', () => {
    const d = postProcessVtopTimetable(
      baseRaw({
        blocks: [
          { courseCode: 'CS1001', venue: 'LH-20?', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00', confidence: 'low', lowConfidenceFields: ['venue'] },
        ],
      })
    );
    assert.equal(d.blocks[0].confidence, 'low');
    assert.ok(d.blocks[0].lowConfidenceFields.includes('venue'));
  });

  it('warns on blocks referencing unknown course codes and still keeps them', () => {
    const d = postProcessVtopTimetable(
      baseRaw({
        blocks: [{ courseCode: 'XX9999', dayOfWeek: 2, startLocal: '09:00', endLocal: '10:00', confidence: 'high' }],
      })
    );
    assert.equal(d.blocks.length, 1);
    assert.match(d.warnings.join(' '), /XX9999|missing from the course list/i);
  });
});

describe('buildCoursesFromVtopDraft', () => {
  const mkCourse = (code: string, name: string): Course => ({
    ownerId: 'u1',
    id: `crs_${code}`,
    code,
    name,
    color: '#0F766E',
    scheduleBlocksById: {},
    isSample: false,
    schemaVersion: 1,
  });

  it('matches existing courses by code — no duplicate ids', () => {
    const existing = [mkCourse('cs1001', 'Database Systems')];
    const draft: VtopTimetableDraft = postProcessVtopTimetable(baseRaw());
    const res = buildCoursesFromVtopDraft({ draft, existingCourses: existing, ownerId: 'u1', schemaVersion: 1 });
    const cs1 = res.find((r) => normalizeCourseCodeKey(r.course.code) === 'CS1001')!;
    assert.equal(cs1.isNew, false);
    assert.equal(cs1.course.id, 'crs_cs1001'); // existing id kept
  });

  it('is idempotent — re-import adds zero blocks and keeps deterministic ids', () => {
    const draft = postProcessVtopTimetable(baseRaw());
    const first = buildCoursesFromVtopDraft({ draft, existingCourses: [], ownerId: 'u1', schemaVersion: 1 });
    const second = buildCoursesFromVtopDraft({ draft, existingCourses: first.map((r) => r.course), ownerId: 'u1', schemaVersion: 1 });
    assert.ok(second.every((r) => r.isNew === false));
    assert.ok(second.every((r) => r.blocksAdded === 0));
    assert.equal(second[0].course.id, first[0].course.id);
    assert.equal(
      Object.keys(second[0].course.scheduleBlocksById).length,
      Object.keys(first[0].course.scheduleBlocksById).length
    );
  });

  it('deterministic ids are stable across calls', () => {
    const b = { courseCode: 'CS1001', blockType: 'theory' as const, dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00', venue: 'LH-1' };
    assert.equal(deterministicBlockId(b), deterministicBlockId({ ...b }));
    assert.equal(deterministicCourseId('cs1001'), deterministicCourseId('CS1001'));
    assert.equal(normalizeCourseCodeKey(' cs-1001 '), normalizeCourseCodeKey('CS1001'));
  });
});

describe('suggestClassroomPreselect', () => {
  it('matches Classroom courses to timetable courses by code/name', () => {
    const imported = [
      { code: 'CS1001', name: 'Database Systems' },
      { code: 'MA2001', name: 'Linear Algebra' },
    ] as Course[];
    const classroom = [
      { id: 'cc1', name: 'CS1001 - Database Systems', section: '' },
      { id: 'cc2', name: 'Physics Lab', section: '' },
    ];
    const s = suggestClassroomPreselect({ importedCourses: imported, classroomCourses: classroom });
    assert.equal(s.length, 1);
    assert.equal(s[0].classroomCourseId, 'cc1');
    assert.equal(s[0].timetableCourseCode, 'CS1001');
  });
});

describe('parseVtopPastedText', () => {
  it('parses a course list plus day rows into courses and blocks', () => {
    const text = [
      'CS1001 Database Systems 3-1-0-0-4 Dr. Sharma',
      'MA2001 Linear Algebra 3-0-0-0-3 Prof. Iyer',
      '',
      'Mon: 09:00-10:00 A1-CS1001-THEORY-LH201 | 10:00-11:00 B1-MA2001-THEORY-LH105',
      'Wed: 14:00-16:00 L1-L5-CS1002-LAB-LAB3',
    ].join('\n');
    const { draft } = parseVtopPastedText(text);
    assert.ok(draft.courses.map((c) => c.code).includes('CS1001'));
    assert.ok(draft.courses.map((c) => c.code).includes('MA2001'));
    assert.ok(draft.blocks.length >= 3, `expected >=3 blocks, got ${draft.blocks.length}`);
    const mon = draft.blocks.find((b) => b.dayOfWeek === 1 && b.courseCode === 'CS1001');
    assert.equal(mon?.startLocal, '09:00');
    assert.equal(mon?.endLocal, '10:00');
    const wed = draft.blocks.find((b) => b.dayOfWeek === 3);
    assert.equal(wed?.startLocal, '14:00');
    assert.equal(wed?.endLocal, '16:00');
  });

  it('returns empty draft for unrelated text', () => {
    const { draft } = parseVtopPastedText('hello world this is not a timetable at all');
    assert.equal(draft.courses.length, 0);
    assert.equal(draft.blocks.length, 0);
  });
});
