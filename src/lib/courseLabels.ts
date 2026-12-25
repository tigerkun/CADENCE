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

/**
 * Compose a course label from code + name without duplicating when the code is
 * already part of the name (Classroom sometimes stores the code as the name).
 * "CSE2003" + "CSE2003 (LT)" -> "CSE2003 (LT)"  (dedupe when code === title)
 * "CSE2003" + "Computer Architecture" -> "CSE2003 Computer Architecture"
 */
export function courseLabelText(code: string, name: string): string {
  const c = (code || '').trim();
  const n = (name || '').trim();
  if (!c) return n;
  if (!n) return c;
  if (n === c || n.startsWith(`${c} `)) return n;
  return `${c} ${n}`;
}

/**
 * Primary label = course name (falling back to code), with the code shown in
 * parentheses only when it disambiguates. Never renders a bare " · ".
 */
export function courseDisplayNameWithCode(course: { code: string; name: string } | null | undefined): string {
  const name = courseDisplayName(course);
  const code = course?.code?.trim();
  if (!code || code === name) return name;
  return `${name} (${code})`;
}
