import type { Course, ScheduleBlock } from '../types/cadence';
import { findMatchingTimetableCourse, type ActiveClassroomCourseInfo } from './classroomPolicy';

/**
 * Phase E1: VTOP timetable parsing — types, deterministic post-processor,
 * pasted-text parser, deterministic ids, classroom preselection matching.
 * Pure functions; the vision call lives in server.ts.
 */

// ---------------- Raw model output (validated server-side, re-checked here) ----------------

export interface VtopCourseRaw {
  code: string;
  title: string;
  lectures?: number | null;
  tutorials?: number | null;
  practices?: number | null;
  jams?: number | null;
  credits?: number | null;
  faculty?: string | null;
  slots?: string[];
}

export type VtopBlockType = 'theory' | 'lab' | 'embedded' | 'project' | 'tutorial' | 'other';

export interface VtopBlockRaw {
  courseCode: string;
  blockType?: string | null;
  slot?: string | null;
  venue?: string | null;
  dayOfWeek?: number | null;
  startLocal?: string | null;
  endLocal?: string | null;
  confidence?: string | null;
  lowConfidenceFields?: string[] | null;
}

export interface VtopTimetableRaw {
  courses?: VtopCourseRaw[] | null;
  blocks?: VtopBlockRaw[] | null;
}

// ---------------- Processed draft ----------------

export interface VtopCourseInfo {
  code: string;
  title: string;
  ltpjc?: string;
  faculty?: string;
  slots: string[];
}

export interface VtopClassBlock {
  courseCode: string;
  blockType: VtopBlockType;
  slot?: string;
  venue?: string;
  dayOfWeek: number;
  startLocal: string;
  endLocal: string;
  confidence: 'high' | 'low';
  lowConfidenceFields: string[];
  /** Set when this block was produced by merging adjacent lab periods. */
  mergedFrom?: number;
}

export interface VtopTimetableDraft {
  courses: VtopCourseInfo[];
  blocks: VtopClassBlock[];
  /** Non-fatal issues for the review sheet (overlaps, unknown codes, bad times). */
  warnings: string[];
}

// ---------------- Time helpers ----------------

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidHhmm(v: string | null | undefined): v is string {
  return typeof v === 'string' && TIME_RE.test(v.trim());
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function normalizeBlockType(raw: string | null | undefined): VtopBlockType {
  const t = (raw ?? '').toLowerCase();
  if (t.includes('lab')) return 'lab';
  if (t.includes('embed')) return 'embedded';
  if (t.includes('project') || t === 'pj') return 'project';
  if (t.includes('tut') || t === 'tutorial') return 'tutorial';
  if (t.includes('theory') || t === 'th' || t === 'lec' || t === 'lecture') return 'theory';
  return 'other';
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** "A1", "TA1", "L1", "B2" — VTOP slot names are short alphanumeric tokens. */
const SLOT_RE = /^[A-Z]{0,3}\d{1,2}[A-Z]?$/i;

function normalizeSlot(slot: string | null | undefined): string | undefined {
  const s = (slot ?? '').trim();
  return s && SLOT_RE.test(s) ? s.toUpperCase() : s || undefined;
}

function ltpjcString(c: VtopCourseRaw): string | undefined {
  const parts = [c.lectures, c.tutorials, c.practices, c.jams, c.credits];
  if (parts.every((p) => p === null || p === undefined)) return undefined;
  return parts.map((p) => (p === null || p === undefined ? '-' : String(p))).join('-');
}

// ---------------- Post-processor ----------------

/**
 * Deterministic post-processor for raw VTOP model output:
 *  - drops blocks with impossible/missing times (kept out of draft, warned)
 *  - merges adjacent lab periods for the same course/day/venue
 *  - flags same-day overlaps between different courses
 *  - flags blocks whose courseCode is absent from the course list
 *  - propagates per-field low confidence
 */
export function postProcessVtopTimetable(raw: VtopTimetableRaw): VtopTimetableDraft {
  const warnings: string[] = [];
  const courseCodes = new Set<string>();
  const courses: VtopCourseInfo[] = [];

  for (const c of raw.courses ?? []) {
    const code = normalizeCode(c.code ?? '');
    if (!code) continue;
    courseCodes.add(code);
    courses.push({
      code,
      title: (c.title ?? '').trim() || code,
      ltpjc: ltpjcString(c),
      faculty: c.faculty?.trim() || undefined,
      slots: (c.slots ?? []).map((s) => s.trim()).filter(Boolean),
    });
  }

  interface Working extends VtopClassBlock {
    _order: number;
  }
  const blocks: Working[] = [];
  let order = 0;

  for (const b of raw.blocks ?? []) {
    order += 1;
    const courseCode = normalizeCode(b.courseCode ?? '');
    const startLocal = (b.startLocal ?? '').trim();
    const endLocal = (b.endLocal ?? '').trim();
    const dayOfWeek = b.dayOfWeek;

    if (!courseCode) {
      warnings.push(`Skipped a block with no course code (order ${order}).`);
      continue;
    }
    if (typeof dayOfWeek !== 'number' || dayOfWeek < 0 || dayOfWeek > 6) {
      warnings.push(`${courseCode}: skipped block with invalid day ${String(dayOfWeek)}.`);
      continue;
    }
    if (!isValidHhmm(startLocal) || !isValidHhmm(endLocal)) {
      warnings.push(`${courseCode}: skipped ${startLocal || '?'}–${endLocal || '?'} block — unparseable time.`);
      continue;
    }
    const sMin = toMinutes(startLocal);
    const eMin = toMinutes(endLocal);
    if (eMin <= sMin) {
      warnings.push(`${courseCode}: skipped ${startLocal}–${endLocal} — end is not after start.`);
      continue;
    }
    if (sMin >= 21 * 60 || eMin - sMin > 5 * 60) {
      warnings.push(`${courseCode}: ${startLocal}–${endLocal} looks unusual (>5h or after 21:00) — please verify.`);
    }
    if (!courseCodes.has(courseCode)) {
      warnings.push(`${courseCode}: block references a course missing from the course list.`);
    }

    const lowFields = (b.lowConfidenceFields ?? []).filter((f): f is string => typeof f === 'string');
    const confidence: 'high' | 'low' =
      b.confidence === 'low' || lowFields.length > 0 ? 'low' : 'high';

    blocks.push({
      courseCode,
      blockType: normalizeBlockType(b.blockType),
      slot: normalizeSlot(b.slot),
      venue: b.venue?.trim() || undefined,
      dayOfWeek,
      startLocal,
      endLocal,
      confidence,
      lowConfidenceFields: lowFields.slice(0, 8),
      _order: order,
    });
  }

  // Merge adjacent lab periods: same course + day + venue (or same slot),
  // where one block's start is within 5 min of another's end (contiguous or
  // overlapping). Repeat until stable so L1+L2+L3 chains collapse to one.
  const merged: Working[] = [];
  const labBuckets = new Map<string, Working[]>();
  const rest: Working[] = [];
  for (const b of blocks) {
    if (b.blockType === 'lab') {
      // Slot name intentionally excluded: consecutive lab periods arrive as
      // L1, L2, L3… of the same session and must collapse into one block.
      const key = `${b.courseCode}|${b.dayOfWeek}|${(b.venue ?? '').toLowerCase()}`;
      const arr = labBuckets.get(key) ?? [];
      arr.push(b);
      labBuckets.set(key, arr);
    } else {
      rest.push(b);
    }
  }
  for (const arr of labBuckets.values()) {
    arr.sort((a, b2) => toMinutes(a.startLocal) - toMinutes(b2.startLocal) || a._order - b2._order);
    let cur = arr[0];
    let count = 1;
    for (let i = 1; i < arr.length; i++) {
      const nxt = arr[i];
      // Adjacent = next starts no later than 5 min after cur ends (covers
      // back-to-back periods and slight overlaps between lab slots).
      if (toMinutes(nxt.startLocal) <= toMinutes(cur.endLocal) + 5) {
        cur = {
          ...cur,
          endLocal: toMinutes(nxt.endLocal) > toMinutes(cur.endLocal) ? nxt.endLocal : cur.endLocal,
          mergedFrom: (cur.mergedFrom ?? 1) + 1,
          confidence: cur.confidence === 'low' || nxt.confidence === 'low' ? 'low' : 'high',
          lowConfidenceFields: [...new Set([...cur.lowConfidenceFields, ...nxt.lowConfidenceFields])].slice(0, 8),
        };
        count += 1;
      } else {
        merged.push({ ...cur, mergedFrom: count > 1 ? count : undefined });
        cur = nxt;
        count = 1;
      }
    }
    merged.push({ ...cur, mergedFrom: count > 1 ? count : undefined });
  }
  merged.push(...rest);
  merged.sort((a, b) => a.dayOfWeek - b.dayOfWeek || toMinutes(a.startLocal) - toMinutes(b.startLocal));

  // Overlap detection across different courses on the same day.
  const byDay = new Map<number, Working[]>();
  for (const b of merged) {
    const arr = byDay.get(b.dayOfWeek) ?? [];
    arr.push(b);
    byDay.set(b.dayOfWeek, arr);
  }
  for (const [day, arr] of byDay) {
    const sorted = [...arr].sort((a, b) => toMinutes(a.startLocal) - toMinutes(b.startLocal));
    // Track the latest end seen so far — a block can overlap an earlier
    // long block even when it doesn't overlap its immediate predecessor.
    let maxEnd = -1;
    let maxEndCourse = '';
    let maxEndStart = '';
    let maxEndEnd = '';
    for (const cur of sorted) {
      if (toMinutes(cur.startLocal) < maxEnd && cur.courseCode !== maxEndCourse) {
        warnings.push(
          `Day ${day}: ${cur.courseCode} (${cur.startLocal}–${cur.endLocal}) overlaps ${maxEndCourse} (${maxEndStart}–${maxEndEnd}).`
        );
      }
      const curEnd = toMinutes(cur.endLocal);
      if (curEnd > maxEnd) {
        maxEnd = curEnd;
        maxEndCourse = cur.courseCode;
        maxEndStart = cur.startLocal;
        maxEndEnd = cur.endLocal;
      }
    }
  }

  const out: VtopClassBlock[] = merged.map(({ _order, ...b }) => b);
  return { courses, blocks: out, warnings };
}

// ---------------- Deterministic ids (idempotent re-import) ----------------

export function normalizeCourseCodeKey(code: string): string {
  return normalizeCode(code);
}

/** Deterministic course id from code — same code always maps to same id. */
export function deterministicCourseId(code: string): string {
  const clean = normalizeCode(code).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `crs_${clean || 'imported'}`;
}

/** Deterministic block id — re-importing the same slot yields the same id. */
export function deterministicBlockId(b: {
  courseCode: string;
  dayOfWeek: number;
  startLocal: string;
  endLocal: string;
  blockType?: string;
  venue?: string;
  slot?: string;
}): string {
  const raw = `${normalizeCode(b.courseCode)}_${b.dayOfWeek}_${b.startLocal}_${b.endLocal}_${b.blockType ?? ''}_${(b.venue ?? '').toLowerCase()}_${b.slot ?? ''}`;
  return `blk_${raw.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
}

// ---------------- Merge into existing courses ----------------

export interface ImportedCourseResult {
  course: Course;
  isNew: boolean;
  blocksAdded: number;
}

const IMPORT_PALETTE = ['#2563EB', '#059669', '#D97706', '#7C3AED', '#DC2626', '#0891B2'];

/**
 * Build Course objects from a processed VTOP draft, matching existing courses
 * by code (case-insensitive). Existing courses keep their id and get the new
 * blocks merged in (deterministic block ids → re-import is idempotent).
 * Never removes existing blocks or overwrites user-edited fields.
 */
export function buildCoursesFromVtopDraft(params: {
  draft: VtopTimetableDraft;
  existingCourses: Course[];
  ownerId: string;
  schemaVersion: number;
  colorFor?: (index: number) => string;
}): ImportedCourseResult[] {
  const { draft, existingCourses, ownerId, schemaVersion } = params;
  const colorFor = params.colorFor ?? ((i: number) => IMPORT_PALETTE[i % IMPORT_PALETTE.length]);
  const byCode = new Map(existingCourses.map((c) => [normalizeCourseCodeKey(c.code), c]));
  const results: ImportedCourseResult[] = [];
  let newIdx = 0;

  for (const info of draft.courses) {
    const blocksForCourse = draft.blocks.filter((b) => b.courseCode === info.code);
    const existing = byCode.get(info.code);

    if (existing) {
      const scheduleBlocksById = { ...existing.scheduleBlocksById };
      let added = 0;
      for (const b of blocksForCourse) {
        const blockId = deterministicBlockId(b);
        if (!scheduleBlocksById[blockId]) added += 1;
        const block: ScheduleBlock = {
          blockId,
          dayOfWeek: b.dayOfWeek,
          startLocal: b.startLocal,
          endLocal: b.endLocal,
        };
        scheduleBlocksById[blockId] = block;
      }
      // Fill blanks only — never overwrite user data.
      const merged: Course = {
        ...existing,
        name: existing.name?.trim() ? existing.name : info.title,
        professor: existing.professor ?? info.faculty,
        location: existing.location,
        scheduleBlocksById,
      };
      results.push({ course: merged, isNew: false, blocksAdded: added });
      continue;
    }

    const scheduleBlocksById: Record<string, ScheduleBlock> = {};
    for (const b of blocksForCourse) {
      const blockId = deterministicBlockId(b);
      scheduleBlocksById[blockId] = {
        blockId,
        dayOfWeek: b.dayOfWeek,
        startLocal: b.startLocal,
        endLocal: b.endLocal,
      };
    }
    const course: Course = {
      ownerId,
      id: deterministicCourseId(info.code),
      code: info.code,
      name: info.title,
      professor: info.faculty || undefined,
      color: colorFor(newIdx++),
      scheduleBlocksById,
      isSample: false,
      schemaVersion,
    };
    results.push({ course, isNew: true, blocksAdded: Object.keys(scheduleBlocksById).length });
  }

  // Blocks referencing codes missing from the course list still get a course
  // shell so nothing is silently dropped.
  const known = new Set(draft.courses.map((c) => c.code));
  const orphans = new Map<string, VtopClassBlock[]>();
  for (const b of draft.blocks) {
    if (known.has(b.courseCode)) continue;
    const arr = orphans.get(b.courseCode) ?? [];
    arr.push(b);
    orphans.set(b.courseCode, arr);
  }
  for (const [code, blocksForCourse] of orphans) {
    const existing = byCode.get(code);
    const scheduleBlocksById: Record<string, ScheduleBlock> = { ...(existing?.scheduleBlocksById ?? {}) };
    let added = 0;
    for (const b of blocksForCourse) {
      const blockId = deterministicBlockId(b);
      if (!scheduleBlocksById[blockId]) added += 1;
      scheduleBlocksById[blockId] = {
        blockId,
        dayOfWeek: b.dayOfWeek,
        startLocal: b.startLocal,
        endLocal: b.endLocal,
      };
    }
    if (existing) {
      results.push({
        course: { ...existing, scheduleBlocksById },
        isNew: false,
        blocksAdded: added,
      });
    } else {
      const course: Course = {
        ownerId,
        id: deterministicCourseId(code),
        code,
        name: code,
        color: colorFor(newIdx++),
        scheduleBlocksById,
        isSample: false,
        schemaVersion,
      };
      results.push({ course, isNew: true, blocksAdded: Object.keys(scheduleBlocksById).length });
    }
  }

  return results;
}

// ---------------- Classroom "My current classes" preselection ----------------

export interface ClassroomPreselectSuggestion {
  classroomCourseId: string;
  classroomName: string;
  timetableCourseCode: string;
  timetableCourseName: string;
}

/**
 * Suggest which ACTIVE Classroom courses correspond to just-imported timetable
 * courses. Uses the same matcher as Tasks → Classes. Never excludes anything —
 * suggestions are additive only and require user confirmation.
 */
export function suggestClassroomPreselect(params: {
  importedCourses: Array<Pick<Course, 'code' | 'name' | 'classroomCourseId'>>;
  classroomCourses: ActiveClassroomCourseInfo[];
}): ClassroomPreselectSuggestion[] {
  const { importedCourses, classroomCourses } = params;
  const out: ClassroomPreselectSuggestion[] = [];
  const seen = new Set<string>();
  for (const cc of classroomCourses) {
    if (seen.has(cc.id)) continue;
    const match = findMatchingTimetableCourse(cc, importedCourses as Course[]);
    if (match) {
      seen.add(cc.id);
      out.push({
        classroomCourseId: cc.id,
        classroomName: cc.name,
        timetableCourseCode: match.code,
        timetableCourseName: match.name,
      });
    }
  }
  return out;
}

// ---------------- Pasted-text parser ----------------

export interface VtopPastedTextResult {
  draft: VtopTimetableDraft;
  parseNotes: string[];
}

const COURSE_LINE_RE = /^\s*([A-Z]{2,4}\d{2,4}[A-Z]?)\s*[\s|:-]+\s*(.+?)\s*(?:[|]\s*(\d+\s*-\s*\d+\s*-\s*\d+\s*-\s*\d+\s*-\s*\d+))?\s*$/i;
const GRID_LINE_RE = /^\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s*[:\-–]?\s*(.+)$/i;
const TIME_RANGE_RE = /(\d{1,2}[:.]\d{2})\s*(?:-|–|to|–)\s*(\d{1,2}[:.]\d{2})/i;
const DAY_MAP: Record<string, number> = {
  sun: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const CELL_RE = /([A-Z]{1,4}\d{0,3})\s*[-–/]\s*([A-Za-z]+)?\s*[-–/]\s*([^|,;]+)/gi;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function normTime(t: string): string | null {
  const m = t.trim().match(/^(\d{1,2})[:.](\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${pad2(h)}:${pad2(min)}`;
}

/**
 * Parse pasted VTOP-style text: a course list section (code + title +
 * optional L-T-P-J-C + faculty) followed by day rows whose cells look like
 * `SLOT-TYPE-VENUE` inside a `HH:MM-HH:MM` time range. Deterministic — no AI.
 */
export function parseVtopPastedText(text: string): VtopPastedTextResult {
  const parseNotes: string[] = [];
  const courses: VtopCourseInfo[] = [];
  const blocks: VtopClassBlock[] = [];
  const courseByCode = new Map<string, VtopCourseInfo>();
  const lines = text.split(/\r?\n/);
  let inGrid = false;

  const ensureCourse = (code: string): VtopCourseInfo => {
    const key = normalizeCode(code);
    let c = courseByCode.get(key);
    if (!c) {
      c = { code: key, title: key, slots: [] };
      courseByCode.set(key, c);
      courses.push(c);
    }
    return c;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const grid = line.match(GRID_LINE_RE);
    const dayNum = grid ? DAY_MAP[grid[1].toLowerCase()] : undefined;
    if (dayNum !== undefined && TIME_RANGE_RE.test(grid![2])) {
      inGrid = true;
      const range = grid![2].match(TIME_RANGE_RE)!;
      const startLocal = normTime(range[1]);
      const endLocal = normTime(range[2]);
      if (!startLocal || !endLocal) {
        parseNotes.push(`Skipped ${grid![1]} row — unparseable time range.`);
        continue;
      }
      // Cells are `SLOT-COURSECODE-TYPE-VENUE` tokens separated by | or ;.
      // A segment may carry its own `HH:MM-HH:MM` range; otherwise it uses
      // the row's first range.
      const segments = grid![2].split(/[|;]/).map((s) => s.trim()).filter(Boolean);
      for (const seg of segments) {
        let segStart = startLocal;
        let segEnd = endLocal;
        let cellBody = seg;
        const tm = seg.match(/(\d{1,2}[:.]\d{2})\s*(?:-|–|to)\s*(\d{1,2}[:.]\d{2})/i);
        if (tm && tm.index !== undefined) {
          const ns = normTime(tm[1]);
          const ne = normTime(tm[2]);
          if (ns && ne) {
            segStart = ns;
            segEnd = ne;
            cellBody = `${seg.slice(0, tm.index)} ${seg.slice(tm.index + tm[0].length)}`.trim();
          }
        }
        const codeMatch = cellBody.match(/\b([A-Z]{2,4}\d{2,4}[A-Z]?)\b/i);
        if (!codeMatch || codeMatch.index === undefined) {
          parseNotes.push(`Skipped cell "${seg}" on ${grid![1]} — no course code found.`);
          continue;
        }
        const courseCode = normalizeCode(codeMatch[1]);
        const course = ensureCourse(courseCode);
        const before = cellBody.slice(0, codeMatch.index).trim();
        const slotToken = before.split(/[\s\-–/]+/).filter(Boolean).pop();
        const slot = normalizeSlot(slotToken);
        if (slot && !course.slots.includes(slot)) course.slots.push(slot);
        const after = cellBody.slice(codeMatch.index + codeMatch[0].length);
        const typeMatch = after.match(/^\s*[-–/]?\s*([A-Za-z]+)/);
        const maybeType = (typeMatch?.[1] ?? '').toLowerCase();
        const blockType = ['theory', 'lab', 'embedded', 'project', 'tutorial'].includes(maybeType)
          ? (maybeType as VtopBlockType)
          : undefined;
        const venue = after
          .replace(/^\s*[-–/]?\s*[A-Za-z]+\s*[-–/]?\s*/, '')
          .trim() || undefined;
        blocks.push({
          courseCode,
          blockType: blockType ?? 'other',
          slot,
          venue,
          dayOfWeek: dayNum,
          startLocal: segStart,
          endLocal: segEnd,
          confidence: 'high',
          lowConfidenceFields: [],
        });
      }
      continue;
    }

    // Course list line: "CS101  Data Structures  4-0-0-4  Faculty Name"
    const cm = line.match(COURSE_LINE_RE);
    if (cm && !inGrid) {
      const code = normalizeCode(cm[1]);
      let title = cm[2].trim();
      const ltpjc = cm[3];
      // Title may contain faculty after last separator; keep it simple.
      const existing = courseByCode.get(code);
      if (existing) {
        if (existing.title === code && title) existing.title = title;
        continue;
      }
      courses.push({
        code,
        title: title || code,
        ltpjc: ltpjc?.replace(/\s+/g, '') ?? undefined,
        faculty: undefined,
        slots: [],
      });
      courseByCode.set(code, courses[courses.length - 1]);
      continue;
    }
  }

  const draft = postProcessVtopTimetable({ courses, blocks });
  return { draft, parseNotes };
}

// ---------------- Content-hash cache (client-side, pasted text) ----------------

const PASTED_CACHE_KEY = 'cadence_vtop_pasted_cache_v1';
const PASTED_CACHE_MAX = 8;

export async function hashVtopContent(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function readVtopPastedCache(hash: string): VtopTimetableDraft | null {
  try {
    const raw = localStorage.getItem(PASTED_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, VtopTimetableDraft>;
    return map[hash] ?? null;
  } catch {
    return null;
  }
}

export function writeVtopPastedCache(hash: string, draft: VtopTimetableDraft): void {
  try {
    const raw = localStorage.getItem(PASTED_CACHE_KEY);
    const map = (raw ? JSON.parse(raw) : {}) as Record<string, VtopTimetableDraft>;
    map[hash] = draft;
    const keys = Object.keys(map);
    if (keys.length > PASTED_CACHE_MAX) {
      for (const k of keys.slice(0, keys.length - PASTED_CACHE_MAX)) delete map[k];
    }
    localStorage.setItem(PASTED_CACHE_KEY, JSON.stringify(map));
  } catch {
    // storage full/blocked — cache is best-effort
  }
}
