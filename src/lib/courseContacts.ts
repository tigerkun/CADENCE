import type { Course, CourseOfficeHour } from '../types/cadence';

export const DEFAULT_COURSE_EMAIL_SUBJECT_TEMPLATE = '[{CODE}] ';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function formatOfficeHourSlot(slot: CourseOfficeHour): string {
  const day = DAY_NAMES[slot.dayOfWeek] ?? 'Mon';
  return `${day} ${slot.startLocal}–${slot.endLocal}${slot.room ? ` · ${slot.room}` : ''}`;
}

export function renderCourseEmailSubject(
  course: Pick<Course, 'code' | 'name' | 'emailSubjectTemplate'>,
  topic?: string
): string {
  const template =
    course.emailSubjectTemplate && course.emailSubjectTemplate.trim().length > 0
      ? course.emailSubjectTemplate
      : DEFAULT_COURSE_EMAIL_SUBJECT_TEMPLATE;
  const rendered = template
    .replace(/\[CODE\]|\{CODE\}/gi, course.code || 'COURSE')
    .replace(/\[NAME\]|\{NAME\}/gi, course.name || '');
  const cleanRendered = rendered.replace(/[\r\n]+/g, ' ').trim();
  const cleanTopic = topic ? topic.replace(/[\r\n]+/g, ' ').trim() : '';
  return cleanTopic ? `${cleanRendered} ${cleanTopic}`.trim() : cleanRendered;
}

export function isPlausibleEmail(email?: string | null): boolean {
  if (!email) return false;
  const trimmed = email.trim();
  if (!trimmed || /[\r\n\s?&#/]/.test(trimmed)) return false;
  return /^[^\s@?&#/]+@[^\s@?&#/]+\.[^\s@?&#/]+$/.test(trimmed);
}

/**
 * Builds a properly encoded 1-tap `mailto:` draft URL for a course professor.
 * Returns null if professorEmail is missing or invalid.
 */
export function buildCourseMailtoUrl(
  course: Pick<Course, 'code' | 'name' | 'professor' | 'professorEmail' | 'emailSubjectTemplate'>,
  opts?: { topic?: string; body?: string }
): string | null {
  if (!isPlausibleEmail(course.professorEmail)) return null;
  const email = course.professorEmail!.trim();
  const subject = renderCourseEmailSubject(course, opts?.topic);
  const defaultGreeting = course.professor
    ? `Dear ${course.professor},\n\n`
    : 'Hello,\n\n';
  const body = opts?.body !== undefined ? opts.body : defaultGreeting;

  const params: string[] = [];
  if (subject) params.push(`subject=${encodeURIComponent(subject)}`);
  if (body) params.push(`body=${encodeURIComponent(body)}`);
  return `mailto:${email}${params.length > 0 ? `?${params.join('&')}` : ''}`;
}

export function getOfficeHoursForDay(
  course: Pick<Course, 'officeHours'>,
  dayOfWeek: number
): CourseOfficeHour[] {
  return (course.officeHours ?? [])
    .filter((oh) => oh.dayOfWeek === dayOfWeek)
    .sort((a, b) => a.startLocal.localeCompare(b.startLocal));
}

export interface OfficeHoursTodayEntry {
  course: Course;
  slots: CourseOfficeHour[];
}

export function getCoursesWithOfficeHoursToday(
  courses: Course[],
  dayOfWeek: number
): OfficeHoursTodayEntry[] {
  const out: OfficeHoursTodayEntry[] = [];
  for (const course of courses) {
    const slots = getOfficeHoursForDay(course, dayOfWeek);
    if (slots.length > 0) {
      out.push({ course, slots });
    }
  }
  return out;
}
