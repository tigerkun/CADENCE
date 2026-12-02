import { buildDeterministicAcademicEventId } from './academicImport';
import { DEFAULT_TIMEZONE, getLocalDateParts, isValidCalendarDate } from './dates';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicHoliday,
  type AcademicTerm,
  type ExamWeek,
} from '../types/cadence';

/**
 * C5 & D4: Versioned document schema migration registry.
 * Keeps persisted Firestore and local-cache records forward-compatible so introducing
 * schemaVersion 2+ never breaks existing user documents.
 */
export const CURRENT_SCHEMA_VERSION: number = SCHEMA_VERSION;

export type MigrationStep = (doc: Record<string, unknown>) => Record<string, unknown>;

const MIGRATION_STEPS: Record<number, MigrationStep> = {
  /**
   * v0 -> v1:
   * - Normalizes legacy task sync timestamp keys (`firstSeenAtUtc` -> `firstSeenAt`,
   *   `openedAtUtc` -> `openedAt`, `lastSyncedAtUtc` -> `lastSyncedAt`).
   * - Normalizes legacy `ExamItem` shape (`label` + `startUtc` without `type`/`startDate`)
   *   into unified `AcademicEvent` fields (`type: 'exam'`, local `startDate`/`startTimeLocal`).
   * - Strips legacy `holidays`/`examWeeks` arrays from `AcademicTerm` docs (D4).
   * - Ensures `schemaVersion: 1`.
   */
  0: (doc) => {
    const next: Record<string, unknown> = { ...doc };

    if ('firstSeenAtUtc' in next && next.firstSeenAt === undefined) {
      next.firstSeenAt = next.firstSeenAtUtc;
      delete next.firstSeenAtUtc;
    }
    if ('openedAtUtc' in next && next.openedAt === undefined) {
      next.openedAt = next.openedAtUtc;
      delete next.openedAtUtc;
    }
    if ('lastSyncedAtUtc' in next && next.lastSyncedAt === undefined) {
      next.lastSyncedAt = next.lastSyncedAtUtc;
      delete next.lastSyncedAtUtc;
    }

    // D4: Strip deprecated holiday/examWeek arrays from raw AcademicTerm docs
    if ('semesterStartDate' in next && 'semesterEndDate' in next) {
      delete next.holidays;
      delete next.examWeeks;
    }

    // Legacy v0 ExamItem shape -> v1 unified AcademicEvent
    if (
      typeof next.label === 'string' &&
      typeof next.startUtc === 'string' &&
      !('startDate' in next) &&
      !('type' in next)
    ) {
      const startMs = Date.parse(next.startUtc);
      const localStart = Number.isNaN(startMs)
        ? { dateLocal: '2026-01-01', timeLocal: '09:00' }
        : getLocalDateParts(new Date(startMs), DEFAULT_TIMEZONE);
      let endDate = localStart.dateLocal;
      let endTimeLocal: string | undefined;
      if (typeof next.endUtc === 'string') {
        const endMs = Date.parse(next.endUtc);
        if (!Number.isNaN(endMs)) {
          const localEnd = getLocalDateParts(new Date(endMs), DEFAULT_TIMEZONE);
          endDate = localEnd.dateLocal;
          endTimeLocal = localEnd.timeLocal;
        }
      }
      next.type = 'exam';
      next.title = next.label;
      next.startDate = localStart.dateLocal;
      next.endDate = endDate < localStart.dateLocal ? localStart.dateLocal : endDate;
      next.allDay = false;
      next.startTimeLocal = localStart.timeLocal;
      if (endTimeLocal) next.endTimeLocal = endTimeLocal;
      next.source = next.source ?? 'manual';
      next.confidence = next.confidence ?? 'high';
      next.confirmed = next.confirmed ?? true;
      delete next.label;
      delete next.startUtc;
      delete next.endUtc;
    }

    next.schemaVersion = 1;
    return next;
  },
};

/**
 * C5: Migrate a persisted document from `fromVersion` (defaulting to `doc.schemaVersion ?? 0`)
 * up to `targetVersion` (defaulting to `CURRENT_SCHEMA_VERSION`).
 */
export function migrateDoc<T extends Record<string, unknown>>(
  doc: T,
  fromVersion?: number,
  targetVersion: number = CURRENT_SCHEMA_VERSION
): T & { schemaVersion: number } {
  const inferred =
    typeof fromVersion === 'number'
      ? fromVersion
      : typeof doc.schemaVersion === 'number'
      ? doc.schemaVersion
      : 0;

  let current: Record<string, unknown> = { ...doc };
  let version = inferred;

  while (version < targetVersion) {
    const step = MIGRATION_STEPS[version];
    if (step) {
      current = step(current);
    }
    version += 1;
    current.schemaVersion = version;
  }

  // D4: Always strip deprecated holidays/examWeeks arrays from AcademicTerm docs (including v1 docs)
  if ('semesterStartDate' in current && 'semesterEndDate' in current) {
    delete current.holidays;
    delete current.examWeeks;
  }

  if (typeof current.schemaVersion !== 'number') {
    current.schemaVersion = version;
  }

  return current as T & { schemaVersion: number };
}

export type LegacyAcademicTermInput = Partial<AcademicTerm> & {
  holidays?: AcademicHoliday[];
  examWeeks?: ExamWeek[];
};

/**
 * D4: Migrate legacy `settings/academicTerm.holidays[]` and `examWeeks[]`
 * (from Firestore, JSON backups, or localStorage snapshots) into unified `academicEvents`
 * and return a cleaned `AcademicTerm` containing ONLY semester bounds.
 *
 * Uses deterministic IDs (`buildDeterministicAcademicEventId`) so running migration
 * repeatedly is 100% idempotent and never duplicates existing events.
 */
export function migrateLegacyAcademicTermToEvents(
  rawTerm: LegacyAcademicTermInput | null | undefined,
  existingEvents: AcademicEvent[],
  ownerId: string,
  fallbackTerm?: AcademicTerm
): {
  academicTerm: AcademicTerm;
  academicEvents: AcademicEvent[];
  migratedCount: number;
  hadLegacyArrays: boolean;
} {
  const nowIso = new Date().toISOString();
  const baseStart =
    rawTerm?.semesterStartDate && isValidCalendarDate(rawTerm.semesterStartDate)
      ? rawTerm.semesterStartDate
      : fallbackTerm?.semesterStartDate ?? `${new Date().getFullYear()}-08-01`;
  const baseEnd =
    rawTerm?.semesterEndDate && isValidCalendarDate(rawTerm.semesterEndDate)
      ? rawTerm.semesterEndDate
      : fallbackTerm?.semesterEndDate ?? `${new Date().getFullYear()}-12-18`;

  const academicTerm: AcademicTerm = {
    ownerId,
    semesterStartDate: baseStart,
    semesterEndDate: baseEnd < baseStart ? baseStart : baseEnd,
    schemaVersion: SCHEMA_VERSION,
    updatedAtUtc: rawTerm?.updatedAtUtc ?? nowIso,
  };

  const legacyHolidays = Array.isArray(rawTerm?.holidays) ? rawTerm.holidays : [];
  const legacyExamWeeks = Array.isArray(rawTerm?.examWeeks) ? rawTerm.examWeeks : [];
  const hadLegacyArrays = Boolean(
    rawTerm && ('holidays' in rawTerm || 'examWeeks' in rawTerm)
  );

  if (legacyHolidays.length === 0 && legacyExamWeeks.length === 0) {
    return {
      academicTerm,
      academicEvents: existingEvents,
      migratedCount: 0,
      hadLegacyArrays,
    };
  }

  const byId = new Map<string, AcademicEvent>(existingEvents.map((e) => [e.id, e]));
  const existingKeys = new Set<string>(
    existingEvents.map(
      (e) =>
        `${e.type}|${e.startDate}|${e.endDate}|${e.title.trim().toLowerCase()}`
    )
  );
  let migratedCount = 0;

  for (const h of legacyHolidays) {
    if (!h || !isValidCalendarDate(h.dateLocal) || !h.label?.trim()) continue;
    const title = h.label.trim().slice(0, 200);
    const id = buildDeterministicAcademicEventId({
      type: 'holiday',
      startDate: h.dateLocal,
      endDate: h.dateLocal,
      title,
    });
    const key = `holiday|${h.dateLocal}|${h.dateLocal}|${title.toLowerCase()}`;
    if (byId.has(id) || existingKeys.has(key)) continue;

    // Also skip if a multi-day holiday/break with the same title already covers this date
    const coveredByRange = existingEvents.some(
      (e) =>
        (e.type === 'holiday' || e.type === 'break') &&
        e.startDate <= h.dateLocal &&
        h.dateLocal <= e.endDate &&
        e.title.trim().toLowerCase() === title.toLowerCase()
    );
    if (coveredByRange) continue;

    byId.set(id, {
      ownerId,
      id,
      type: 'holiday',
      title,
      startDate: h.dateLocal,
      endDate: h.dateLocal,
      allDay: true,
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: false,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    });
    existingKeys.add(key);
    migratedCount += 1;
  }

  for (const ew of legacyExamWeeks) {
    if (
      !ew ||
      !isValidCalendarDate(ew.startDate) ||
      !isValidCalendarDate(ew.endDate) ||
      ew.endDate < ew.startDate ||
      !ew.label?.trim()
    ) {
      continue;
    }
    const title = ew.label.trim().slice(0, 200);
    const id = buildDeterministicAcademicEventId({
      type: 'exam_week',
      startDate: ew.startDate,
      endDate: ew.endDate,
      title,
    });
    const key = `exam_week|${ew.startDate}|${ew.endDate}|${title.toLowerCase()}`;
    if (byId.has(id) || existingKeys.has(key)) continue;

    byId.set(id, {
      ownerId,
      id,
      type: 'exam_week',
      title,
      startDate: ew.startDate,
      endDate: ew.endDate,
      allDay: true,
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: false,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    });
    existingKeys.add(key);
    migratedCount += 1;
  }

  return {
    academicTerm,
    academicEvents: Array.from(byId.values()),
    migratedCount,
    hadLegacyArrays,
  };
}
