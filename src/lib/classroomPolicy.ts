import type { Course, TaskItem } from '../types/cadence';
export interface ActiveClassroomCourseInfo {
  id: string;
  name: string;
  section?: string;
  updateTime?: string;
  lastActivityUtc?: string;
}
export interface ClassroomSelectionState {
  selectedIds: string[];
  excludedIds: string[];
  confirmed: boolean;
  migratedFromHidden: boolean;
}
export interface ClassifiedClassroomCourses {
  selectedCourses: ActiveClassroomCourseInfo[];
  excludedCourses: ActiveClassroomCourseInfo[];
  newCourses: ActiveClassroomCourseInfo[];
  unconfirmedCourses: ActiveClassroomCourseInfo[];
  stale90dCourseIds: string[];
  matchedTimetableCourseByClassroomId: Record<string, Course>;
}
const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
function normalizeCourseToken(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
function compactCourseCode(value: string): string {
  return (value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
/**
 * Matches a Google Classroom course to a Cadence timetable Course by code or name.
 */
export function findMatchingTimetableCourse(
  classroomCourse: Pick<ActiveClassroomCourseInfo, 'id' | 'name' | 'section'>,
  timetableCourses: Course[]
): Course | undefined {
  if (!timetableCourses || timetableCourses.length === 0) return undefined;
  const byExplicitLink = timetableCourses.find((c) => c.classroomCourseId === classroomCourse.id);
  if (byExplicitLink) return byExplicitLink;
  const hay = `${classroomCourse.name} ${classroomCourse.section ?? ''}`;
  const hayCompact = compactCourseCode(hay);
  const hayNorm = normalizeCourseToken(hay);
  for (const course of timetableCourses) {
    const codeCompact = compactCourseCode(course.code);
    if (codeCompact.length >= 4 && hayCompact.includes(codeCompact)) {
      return course;
    }
    const nameNorm = normalizeCourseToken(course.name);
    if (nameNorm.length >= 5 && (hayNorm.includes(nameNorm) || nameNorm.includes(hayNorm))) {
      return course;
    }
  }
  return undefined;
}
/**
 * Migrates legacy hiddenClassroomCourseIds or initializes first-run preselection
 * using timetable courses. Never auto-excludes without explicit tracking.
 */
export function resolveClassroomSelectionState(params: {
  activeCourses: ActiveClassroomCourseInfo[];
  timetableCourses: Course[];
  selectedClassroomCourseIds?: string[];
  excludedClassroomCourseIds?: string[];
  classroomSelectionConfirmed?: boolean;
  hiddenClassroomCourseIds?: string[];
}): ClassroomSelectionState {
  const {
    activeCourses,
    timetableCourses,
    selectedClassroomCourseIds,
    excludedClassroomCourseIds,
    classroomSelectionConfirmed,
    hiddenClassroomCourseIds,
  } = params;
  const hasNewSelection = Array.isArray(selectedClassroomCourseIds);
  if (hasNewSelection) {
    return {
      selectedIds: Array.from(new Set(selectedClassroomCourseIds.map((x) => x.trim()).filter(Boolean))),
      excludedIds: Array.from(
        new Set((excludedClassroomCourseIds ?? []).map((x) => x.trim()).filter(Boolean))
      ),
      confirmed: Boolean(classroomSelectionConfirmed),
      migratedFromHidden: false,
    };
  }
  // Legacy migration from hiddenClassroomCourseIds
  if (Array.isArray(hiddenClassroomCourseIds) && hiddenClassroomCourseIds.length > 0) {
    const hiddenSet = new Set(hiddenClassroomCourseIds.map((x) => x.trim()).filter(Boolean));
    const selectedIds = activeCourses.filter((c) => !hiddenSet.has(c.id)).map((c) => c.id);
    return {
      selectedIds,
      excludedIds: Array.from(hiddenSet),
      confirmed: true,
      migratedFromHidden: true,
    };
  }
  // First run: preselect ACTIVE classes matching a course in the Cadence timetable
  const preselected = activeCourses
    .filter((c) => Boolean(findMatchingTimetableCourse(c, timetableCourses)))
    .map((c) => c.id);
  return {
    selectedIds: preselected,
    excludedIds: [],
    confirmed: false,
    migratedFromHidden: false,
  };
}
/**
 * Partitions ACTIVE Classroom courses into selected, excluded, newly discovered,
 * and 90+ day inactive suggestions. Courses whose last activity predates the
 * current semester start belong to a previous term and never surface as "new".
 */
export function classifyClassroomCourses(params: {
  activeCourses: ActiveClassroomCourseInfo[];
  timetableCourses: Course[];
  selection: ClassroomSelectionState;
  academicTerm?: { semesterStartDate?: string; semesterEndDate?: string };
  nowMs?: number;
}): ClassifiedClassroomCourses {
  const { activeCourses, timetableCourses, selection, academicTerm, nowMs = Date.now() } = params;
  const selectedSet = new Set(selection.selectedIds);
  const excludedSet = new Set(selection.excludedIds);
  const selectedCourses: ActiveClassroomCourseInfo[] = [];
  const excludedCourses: ActiveClassroomCourseInfo[] = [];
  const newCourses: ActiveClassroomCourseInfo[] = [];
  const unconfirmedCourses: ActiveClassroomCourseInfo[] = [];
  const stale90dCourseIds: string[] = [];
  const matchedTimetableCourseByClassroomId: Record<string, Course> = {};
  // Courses active before the current term started belong to a previous term —
  // they must never surface as "new classes found".
  const termStartMs = academicTerm?.semesterStartDate ? Date.parse(`${academicTerm.semesterStartDate}T00:00:00`) : NaN;
  const inCurrentTerm = (course: ActiveClassroomCourseInfo): boolean => {
    const activityIso = course.lastActivityUtc || course.updateTime;
    if (!activityIso) return true; // unknown age → keep discoverable
    const ts = Date.parse(activityIso);
    if (!Number.isFinite(ts)) return true;
    if (Number.isFinite(termStartMs)) return ts >= termStartMs; // term configured → use term boundary
    // No term configured: treat courses older than 90 days as previous-term.
    return nowMs - ts <= NINETY_DAYS_MS;
  };

  for (const course of activeCourses) {
    const matched = findMatchingTimetableCourse(course, timetableCourses);
    if (matched) {
      matchedTimetableCourseByClassroomId[course.id] = matched;
    }
    const current = inCurrentTerm(course);
    if (selectedSet.has(course.id)) {
      selectedCourses.push(course);
      const activityIso = course.lastActivityUtc || course.updateTime;
      if (activityIso) {
        const ts = Date.parse(activityIso);
        if (Number.isFinite(ts) && nowMs - ts > NINETY_DAYS_MS) {
          stale90dCourseIds.push(course.id);
        }
      }
    } else if (excludedSet.has(course.id)) {
      excludedCourses.push(course);
    } else if (!current) {
      // Previous-term class: never surface as "new".
      continue;
    } else if (selection.confirmed) {
      newCourses.push(course);
    } else {
      unconfirmedCourses.push(course);
    }
  }

  return {
    selectedCourses,
    excludedCourses,
    newCourses,
    unconfirmedCourses,
    stale90dCourseIds,
    matchedTimetableCourseByClassroomId,
  };
}

/** Resolves the Classroom course id a task belongs to, from either field. */
export function classroomTaskCourseId(
  t: Pick<TaskItem, 'classroomCourseId' | 'externalId'>
): string | undefined {
  if (t.classroomCourseId) return t.classroomCourseId;
  if (t.externalId?.startsWith('classroom_')) {
    const rest = t.externalId.slice('classroom_'.length);
    const sep = rest.indexOf('_');
    if (sep > 0) return rest.slice(0, sep);
  }
  return undefined;
}

/**
 * Single source of truth for "should this task appear in user-facing lists" —
 * used by TodayView, TasksView and FocusSessionModal so counts and pickers
 * never disagree. Non-classroom tasks always pass; classroom tasks are hidden
 * when their course is excluded/unselected, absent from the active Classroom
 * course list, or tombstoned via profile.deletedClassroomExternalIds.
 */
export function isClassroomTaskVisible(
  t: Pick<TaskItem, 'source' | 'externalId' | 'classroomCourseId'>,
  params: {
    selection: ClassroomSelectionState;
    activeClassroomCourseIds: ReadonlySet<string>;
    deletedClassroomExternalIds?: ReadonlySet<string>;
  }
): boolean {
  const isClassroom = t.source === 'classroom' || Boolean(t.externalId?.startsWith('classroom_'));
  if (!isClassroom) return true;
  const cid = classroomTaskCourseId(t);
  if (!cid) return true;
  if (params.selection.excludedIds.includes(cid)) return false;
  if (params.selection.selectedIds.length > 0 && !params.selection.selectedIds.includes(cid)) return false;
  if (params.activeClassroomCourseIds.size > 0 && !params.activeClassroomCourseIds.has(cid)) return false;
  if (t.externalId && params.deletedClassroomExternalIds?.has(t.externalId)) return false;
  return true;
}
