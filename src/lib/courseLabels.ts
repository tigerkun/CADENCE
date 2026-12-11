/**
 * Student-friendly course label: prefer the subject NAME over the course
 * CODE (codes like CSE3003 are hard to recall in exams). Strips the semester
 * suffix Classroom sync appends (e.g. "winter 26-27") for cleaner display.
 */
export function courseDisplayName(course: { code: string; name: string } | null | undefined): string {
  if (!course) return '';
  const cleaned = (course.name || '')
    .replace(/\s+(winter|summer|fall|autumn|spring|monsoon)\s*'?[0-9]{2}\s*[-–/]\s*'?[0-9]{2}\s*$/i, '')
    .replace(/\s*\(\s*[^)]*\d{3,}[^)]*\)\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || course.code || '';
}
