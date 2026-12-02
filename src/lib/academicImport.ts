import { isValidCalendarDate } from './dates';
import {
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicEventSource,
  type AcademicEventType,
  type AcademicTerm,
  type ConfidenceLevel,
  type DayOrderOverride,
} from '../types/cadence';

/**
 * D5: Normalize an academic event title for deterministic hashing & cross-source deduplication
 * (e.g., matching a photo OCR row "  Diwali Break! " with an .ics VEVENT "diwali   break").
 */
export function normalizeEventTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pure synchronous 64-bit hash (two independent 32-bit FNV-1a lanes) -> 16 lowercase hex chars.
 * Identical across browser and Node runtimes without async WebCrypto friction.
 */
function hash64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i & 0xff) + 1);
    h2 = Math.imul(h2, 0x27d4eb2d) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * D5: Deterministic academic event ID derived strictly from
 * `(type, startDate, endDate, normalizeEventTitle(title))`.
 * Guaranteed to match Firestore `isValidId` (`^[a-zA-Z0-9_-]{1,128}$`).
 */
export function buildDeterministicAcademicEventId(input: {
  type: AcademicEventType;
  startDate: string;
  endDate: string;
  title: string;
}): string {
  const norm = normalizeEventTitle(input.title);
  const canonical = `${input.type}|${input.startDate}|${input.endDate}|${norm}`;
  return `ae_${hash64Hex(canonical)}`;
}

export interface IncomingAcademicEventDraft {
  type: AcademicEventType;
  title: string;
  startDate: string;
  endDate: string;
  allDay: boolean;
  startTimeLocal?: string;
  endTimeLocal?: string;
  room?: string;
  notes?: string;
  source: AcademicEventSource;
  confidence: ConfidenceLevel;
  confirmed: boolean;
}

export interface IncomingDayOrderOverrideDraft {
  dateLocal: string;
  followsDayOfWeek: number;
  label: string;
  source: 'photo' | 'pdf' | 'ics' | 'manual';
  confidence: ConfidenceLevel;
  confirmed: boolean;
}

export interface TermBoundsProposal {
  hasProposedBounds: boolean;
  hasChange: boolean;
  currentStart: string;
  currentEnd: string;
  proposedStart: string;
  proposedEnd: string;
}

export interface AcademicEventMergeEntry {
  status: 'new' | 'changed' | 'unchanged';
  merged: AcademicEvent;
  existing?: AcademicEvent;
  changedFields: string[];
}

export interface AcademicCalendarMergePlan {
  newEvents: AcademicEventMergeEntry[];
  changedEvents: AcademicEventMergeEntry[];
  unchangedEvents: AcademicEventMergeEntry[];
  /** Existing non-sample events in Cadence absent from the imported file (NEVER auto-deleted). */
  missingFromFile: AcademicEvent[];
  overridesToUpsert: DayOrderOverride[];
  termBoundsProposal: TermBoundsProposal;
  counts: {
    newCount: number;
    changedCount: number;
    unchangedCount: number;
    missingFromFileCount: number;
  };
}

function normalizeOptionalStr(val?: string | null): string {
  return (val ?? '').trim();
}

function buildCanonicalMatchKey(ev: {
  type: AcademicEventType;
  startDate: string;
  endDate: string;
  title: string;
}): string {
  return `${ev.type}|${ev.startDate}|${ev.endDate}|${normalizeEventTitle(ev.title)}`;
}

/**
 * D5 & D8: Compute a deterministic, idempotent merge preview for an academic calendar import.
 *
 * Guarantees:
 * - Deterministic event IDs from `(type, startDate, endDate, normalizedTitle)`.
 * - Cross-source merging (photo -> .ics or .ics -> photo) merges rather than doubling.
 * - Preserves `confirmed` and `calendarEventId` on unchanged and changed rows.
 * - Never auto-deletes existing Cadence events missing from the imported file.
 * - Surfaces proposed `academicTerm` start/end changes separately for explicit confirmation (D8).
 */
export function computeAcademicCalendarMergePlan(params: {
  ownerId: string;
  incomingEvents: IncomingAcademicEventDraft[];
  existingEvents: AcademicEvent[];
  incomingOverrides?: IncomingDayOrderOverrideDraft[];
  existingOverrides?: DayOrderOverride[];
  proposedTermStart?: string;
  proposedTermEnd?: string;
  currentTerm: AcademicTerm;
}): AcademicCalendarMergePlan {
  const {
    ownerId,
    incomingEvents,
    existingEvents,
    incomingOverrides = [],
    existingOverrides = [],
    proposedTermStart = '',
    proposedTermEnd = '',
    currentTerm,
  } = params;

  const existingById = new Map<string, AcademicEvent>();
  const existingByCanonicalKey = new Map<string, AcademicEvent>();
  for (const ev of existingEvents) {
    if (ev.isSample) continue;
    existingById.set(ev.id, ev);
    existingByCanonicalKey.set(buildCanonicalMatchKey(ev), ev);
  }

  // Deduplicate incoming rows within the same file by canonical key
  const dedupedIncoming = new Map<string, IncomingAcademicEventDraft>();
  for (const draft of incomingEvents) {
    const cleanStart = draft.startDate.trim();
    const cleanEnd = (draft.endDate || draft.startDate).trim();
    const key = buildCanonicalMatchKey({
      type: draft.type,
      startDate: cleanStart,
      endDate: cleanEnd < cleanStart ? cleanStart : cleanEnd,
      title: draft.title,
    });
    if (!dedupedIncoming.has(key)) {
      dedupedIncoming.set(key, draft);
    }
  }

  const matchedExistingIds = new Set<string>();
  const newEvents: AcademicEventMergeEntry[] = [];
  const changedEvents: AcademicEventMergeEntry[] = [];
  const unchangedEvents: AcademicEventMergeEntry[] = [];

  for (const draft of dedupedIncoming.values()) {
    const cleanTitle = draft.title.trim().slice(0, 200);
    const cleanStart = draft.startDate.trim();
    const cleanEndRaw = (draft.endDate || draft.startDate).trim();
    const cleanEnd = cleanEndRaw < cleanStart ? cleanStart : cleanEndRaw;
    const cleanStartTime = draft.allDay ? undefined : normalizeOptionalStr(draft.startTimeLocal) || undefined;
    const cleanEndTime = draft.allDay ? undefined : normalizeOptionalStr(draft.endTimeLocal) || undefined;
    const cleanRoom = normalizeOptionalStr(draft.room).slice(0, 100) || undefined;
    const cleanNotes = normalizeOptionalStr(draft.notes).slice(0, 2000) || undefined;

    const deterministicId = buildDeterministicAcademicEventId({
      type: draft.type,
      startDate: cleanStart,
      endDate: cleanEnd,
      title: cleanTitle,
    });
    const canonicalKey = buildCanonicalMatchKey({
      type: draft.type,
      startDate: cleanStart,
      endDate: cleanEnd,
      title: cleanTitle,
    });

    const existing =
      existingById.get(deterministicId) ?? existingByCanonicalKey.get(canonicalKey);

    if (!existing) {
      const merged: AcademicEvent = {
        ownerId,
        id: deterministicId,
        type: draft.type,
        title: cleanTitle,
        startDate: cleanStart,
        endDate: cleanEnd,
        allDay: draft.allDay,
        ...(cleanStartTime ? { startTimeLocal: cleanStartTime } : {}),
        ...(cleanEndTime ? { endTimeLocal: cleanEndTime } : {}),
        ...(cleanRoom ? { room: cleanRoom, mapsQuery: cleanRoom.slice(0, 200) } : {}),
        ...(cleanNotes ? { notes: cleanNotes } : {}),
        source: draft.source,
        confidence: draft.confidence,
        confirmed: draft.confirmed,
        isSample: false,
        schemaVersion: SCHEMA_VERSION,
      };
      newEvents.push({ status: 'new', merged, changedFields: [] });
      continue;
    }

    matchedExistingIds.add(existing.id);

    // Detect meaningful content differences (ignoring source/whitespace-only title casing differences)
    const changedFields: string[] = [];
    if (existing.allDay !== draft.allDay) changedFields.push('allDay');
    if (normalizeOptionalStr(existing.startTimeLocal) !== normalizeOptionalStr(cleanStartTime)) {
      changedFields.push('startTimeLocal');
    }
    if (normalizeOptionalStr(existing.endTimeLocal) !== normalizeOptionalStr(cleanEndTime)) {
      changedFields.push('endTimeLocal');
    }
    const nextRoom = cleanRoom ?? existing.room;
    if (normalizeOptionalStr(existing.room) !== normalizeOptionalStr(nextRoom)) {
      changedFields.push('room');
    }
    const nextNotes = cleanNotes ?? existing.notes;
    if (normalizeOptionalStr(existing.notes) !== normalizeOptionalStr(nextNotes)) {
      changedFields.push('notes');
    }

    // D5: Preserve existing `id`, `confirmed` (once confirmed, stay confirmed), and `calendarEventId`
    const preservedConfirmed = existing.confirmed || draft.confirmed;
    const preservedConfidence: ConfidenceLevel =
      preservedConfirmed ? 'high' : draft.confidence;

    const merged: AcademicEvent = {
      ...existing,
      ownerId,
      id: existing.id,
      type: draft.type,
      title: cleanTitle || existing.title,
      startDate: cleanStart,
      endDate: cleanEnd,
      allDay: draft.allDay,
      startTimeLocal: draft.allDay ? undefined : cleanStartTime,
      endTimeLocal: draft.allDay ? undefined : cleanEndTime,
      room: nextRoom,
      mapsQuery: nextRoom ? nextRoom.slice(0, 200) : existing.mapsQuery,
      notes: nextNotes,
      source: draft.source,
      confidence: preservedConfidence,
      confirmed: preservedConfirmed,
      calendarEventId: existing.calendarEventId,
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    };

    if (changedFields.length === 0) {
      unchangedEvents.push({ status: 'unchanged', merged: existing, existing, changedFields: [] });
    } else {
      changedEvents.push({ status: 'changed', merged, existing, changedFields });
    }
  }

  const missingFromFile = existingEvents.filter(
    (ev) => !ev.isSample && !matchedExistingIds.has(ev.id)
  );

  // Merge dayOrderOverrides keyed by dateLocal, preserving existing calendarEventIds & confirmed
  const existingOverrideByDate = new Map<string, DayOrderOverride>();
  for (const ov of existingOverrides) {
    if (!ov.isSample) existingOverrideByDate.set(ov.dateLocal, ov);
  }

  const overridesToUpsert: DayOrderOverride[] = [];
  const seenOverrideDates = new Set<string>();
  for (const ov of incomingOverrides) {
    const cleanDate = ov.dateLocal.trim();
    if (!cleanDate || seenOverrideDates.has(cleanDate)) continue;
    seenOverrideDates.add(cleanDate);
    const existing = existingOverrideByDate.get(cleanDate);
    const preservedConfirmed = existing ? existing.confirmed || ov.confirmed : ov.confirmed;
    overridesToUpsert.push({
      ownerId,
      dateLocal: cleanDate,
      followsDayOfWeek: ov.followsDayOfWeek,
      label: ov.label.trim().slice(0, 100),
      source: ov.source,
      confidence: preservedConfirmed ? 'high' : ov.confidence,
      confirmed: preservedConfirmed,
      ...(existing?.calendarEventIds ? { calendarEventIds: existing.calendarEventIds } : {}),
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    });
  }

  const hasValidProposedBounds =
    Boolean(proposedTermStart) &&
    Boolean(proposedTermEnd) &&
    isValidCalendarDate(proposedTermStart) &&
    isValidCalendarDate(proposedTermEnd) &&
    proposedTermEnd >= proposedTermStart;

  const hasTermChange =
    hasValidProposedBounds &&
    (proposedTermStart !== currentTerm.semesterStartDate ||
      proposedTermEnd !== currentTerm.semesterEndDate);

  return {
    newEvents,
    changedEvents,
    unchangedEvents,
    missingFromFile,
    overridesToUpsert,
    termBoundsProposal: {
      hasProposedBounds: hasValidProposedBounds,
      hasChange: hasTermChange,
      currentStart: currentTerm.semesterStartDate,
      currentEnd: currentTerm.semesterEndDate,
      proposedStart: hasValidProposedBounds ? proposedTermStart : currentTerm.semesterStartDate,
      proposedEnd: hasValidProposedBounds ? proposedTermEnd : currentTerm.semesterEndDate,
    },
    counts: {
      newCount: newEvents.length,
      changedCount: changedEvents.length,
      unchangedCount: unchangedEvents.length,
      missingFromFileCount: missingFromFile.length,
    },
  };
}

/**
 * D5 & D8: Produce the exact mutations to apply after the user confirms in the review sheet.
 * - Only writes `newEvents` and `changedEvents` (unchanged events are skipped so `calendarEventId`
 *   and `confirmed` stay untouched, and `missingFromFile` is NEVER deleted).
 * - Only returns `termPatch` when `confirmTermUpdate === true` AND proposed bounds are valid (D8).
 */
export function applyAcademicCalendarMergePlan(
  plan: AcademicCalendarMergePlan,
  options: { confirmTermUpdate: boolean }
): {
  eventsToSave: AcademicEvent[];
  overridesToSave: DayOrderOverride[];
  termPatch: { semesterStartDate: string; semesterEndDate: string } | null;
} {
  const eventsToSave = [
    ...plan.newEvents.map((e) => e.merged),
    ...plan.changedEvents.map((e) => e.merged),
  ];
  const termPatch =
    options.confirmTermUpdate && plan.termBoundsProposal.hasProposedBounds
      ? {
          semesterStartDate: plan.termBoundsProposal.proposedStart,
          semesterEndDate: plan.termBoundsProposal.proposedEnd,
        }
      : null;
  return {
    eventsToSave,
    overridesToSave: plan.overridesToUpsert,
    termPatch,
  };
}
