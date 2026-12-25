import type {
  AccentPresetId,
  CalendarLayerPrefs,
  CourseIconId,
  CourseStylePref,
  PriorityPresetId,
  TimetableDefaultView,
  TodayCardId,
  UiDensity,
  UiPrefs,
  UiTextSize,
  UiTimeFormat,
  WeekStartDay,
} from '../types/cadence';
import { formatTimeDisplay } from './dates';

export interface AccentPresetSpec {
  id: AccentPresetId;
  label: string;
  lightBg: string;
  lightHover: string;
  lightOnAccent: string;
  lightTextOnWhite: string;
  darkBg: string;
  darkHover: string;
  darkOnAccent: string;
  darkTextOnDark: string;
}

/**
 * WCAG 2.1 AA-verified accent presets (>= 4.5:1 button label contrast and link text contrast)
 * in both light (#FFFFFF surface) and dark (#0F172A surface) themes.
 */
export const ACCENT_PRESETS: Record<AccentPresetId, AccentPresetSpec> = {
  blue: {
    id: 'blue',
    label: 'Cobalt Blue',
    lightBg: '#1D4ED8',
    lightHover: '#1E40AF',
    lightOnAccent: '#FFFFFF',
    lightTextOnWhite: '#1D4ED8',
    darkBg: '#2563EB',
    darkHover: '#3B82F6',
    darkOnAccent: '#FFFFFF',
    darkTextOnDark: '#60A5FA',
  },
  emerald: {
    id: 'emerald',
    label: 'Campus Emerald',
    lightBg: '#047857',
    lightHover: '#065F46',
    lightOnAccent: '#FFFFFF',
    lightTextOnWhite: '#047857',
    darkBg: '#10B981',
    darkHover: '#34D399',
    darkOnAccent: '#020617',
    darkTextOnDark: '#34D399',
  },
  violet: {
    id: 'violet',
    label: 'Indigo Violet',
    lightBg: '#6D28D9',
    lightHover: '#5B21B6',
    lightOnAccent: '#FFFFFF',
    lightTextOnWhite: '#6D28D9',
    darkBg: '#7C3AED',
    darkHover: '#8B5CF6',
    darkOnAccent: '#FFFFFF',
    darkTextOnDark: '#A78BFA',
  },
  amber: {
    id: 'amber',
    label: 'Warm Amber',
    lightBg: '#B45309',
    lightHover: '#92400E',
    lightOnAccent: '#FFFFFF',
    lightTextOnWhite: '#B45309',
    darkBg: '#F59E0B',
    darkHover: '#FBBF24',
    darkOnAccent: '#020617',
    darkTextOnDark: '#FBBF24',
  },
  rose: {
    id: 'rose',
    label: 'Crimson Rose',
    lightBg: '#BE123C',
    lightHover: '#9F1239',
    lightOnAccent: '#FFFFFF',
    lightTextOnWhite: '#BE123C',
    darkBg: '#E11D48',
    darkHover: '#F43F5E',
    darkOnAccent: '#FFFFFF',
    darkTextOnDark: '#FB7185',
  },
  sage: {
    id: 'sage',
    label: 'Warm Sage',
    lightBg: '#6F745B',
    lightHover: '#5C614A',
    lightOnAccent: '#FFFFFF',
    lightTextOnWhite: '#6F745B',
    darkBg: '#8A917B',
    darkHover: '#A3AB94',
    darkOnAccent: '#181614',
    darkTextOnDark: '#A3AB94',
  },
};

export const ACCENT_PRESET_IDS: AccentPresetId[] = ['blue', 'emerald', 'violet', 'amber', 'rose', 'sage'];

export const COURSE_ICON_IDS: CourseIconId[] = [
  'book',
  'code',
  'cpu',
  'flask',
  'calculator',
  'globe',
  'pen',
  'layers',
];

export const COURSE_COLOR_PALETTE: string[] = [
  '#1D4ED8',
  '#047857',
  '#6D28D9',
  '#B45309',
  '#BE123C',
  '#0E7490',
  '#4338CA',
  '#374151',
];

export const DEFAULT_TODAY_CARD_ORDER: TodayCardId[] = [
  'study_blocks',
  'habit_streak',
  'assignments',
  'reminders',
  'office_hours',
  'mess_today',
  'email_digest',
  'recovery_health',
  'money_budget',
];

export const TODAY_CARD_LABELS: Record<TodayCardId, string> = {
  study_blocks: 'Study Blocks',
  habit_streak: 'Habit Streak',
  assignments: 'Top Priorities & Assignments',
  reminders: 'Personal Reminders',
  office_hours: 'Office Hours Today',
  mess_today: 'Mess Menu Today',
  email_digest: 'College Email Digest',
  recovery_health: 'Recovery & Health',
  money_budget: 'Monthly Budget & Spend',
};

export const DEFAULT_TIMETABLE_LAYERS: CalendarLayerPrefs = {
  classes: true,
  deadlines: true,
  homework: true,
  exams: true,
  gym: true,
  meals: false,
  holidays: true,
  dues: true,
  googleEvents: true,
  studyBlocks: true,
  reminders: true,
};

const VALID_ACCENTS = new Set<string>(ACCENT_PRESET_IDS);
const VALID_TEXT_SIZES = new Set<string>(['small', 'normal', 'large']);
const VALID_DENSITIES = new Set<string>(['compact', 'comfortable']);
const VALID_TIME_FORMATS = new Set<string>(['12h', '24h']);
const VALID_TIMETABLE_VIEWS = new Set<string>(['week', 'month', 'semester']);
const VALID_PRIORITY_PRESETS = new Set<string>(['balanced', 'deadline_heavy', 'grade_heavy']);
const VALID_COURSE_ICONS = new Set<string>(COURSE_ICON_IDS);
const VALID_TODAY_CARDS = new Set<string>(DEFAULT_TODAY_CARD_ORDER);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function createDefaultUiPrefs(ownerId: string = 'local'): UiPrefs {
  return {
    ownerId,
    accentPreset: 'sage',
    textSize: 'normal',
    density: 'comfortable',
    timeFormat: '12h',
    weekStartDay: 1,
    courseStylesById: {},
    todayCardOrder: [...DEFAULT_TODAY_CARD_ORDER],
    hiddenTodayCards: [],
    defaultTimetableView: 'week',
    defaultTimetableLayers: { ...DEFAULT_TIMETABLE_LAYERS },
    priorityPreset: 'balanced',
    recentSearches: [],
    updatedAtUtc: new Date().toISOString(),
    schemaVersion: 1,
  };
}

/**
 * Strictly validates every field of `users/{uid}/settings/uiPrefs`, falling back
 * to safe defaults for any missing, unknown, or malformed value.
 */
export function validateUiPrefs(raw: unknown, ownerId: string = 'local'): UiPrefs {
  const defaults = createDefaultUiPrefs(ownerId);
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;

  const accentPreset: AccentPresetId =
    typeof obj.accentPreset === 'string' && VALID_ACCENTS.has(obj.accentPreset)
      ? (obj.accentPreset as AccentPresetId)
      : defaults.accentPreset;

  const textSize: UiTextSize =
    typeof obj.textSize === 'string' && VALID_TEXT_SIZES.has(obj.textSize)
      ? (obj.textSize as UiTextSize)
      : defaults.textSize;

  const density: UiDensity =
    typeof obj.density === 'string' && VALID_DENSITIES.has(obj.density)
      ? (obj.density as UiDensity)
      : defaults.density;

  const timeFormat: UiTimeFormat =
    typeof obj.timeFormat === 'string' && VALID_TIME_FORMATS.has(obj.timeFormat)
      ? (obj.timeFormat as UiTimeFormat)
      : defaults.timeFormat;

  const weekStartDay: WeekStartDay = obj.weekStartDay === 0 || obj.weekStartDay === 1 ? obj.weekStartDay : 1;

  const defaultTimetableView: TimetableDefaultView =
    typeof obj.defaultTimetableView === 'string' && VALID_TIMETABLE_VIEWS.has(obj.defaultTimetableView)
      ? (obj.defaultTimetableView as TimetableDefaultView)
      : defaults.defaultTimetableView;

  const priorityPreset: PriorityPresetId =
    typeof obj.priorityPreset === 'string' && VALID_PRIORITY_PRESETS.has(obj.priorityPreset)
      ? (obj.priorityPreset as PriorityPresetId)
      : defaults.priorityPreset;

  // Validate todayCardOrder: deduplicate valid IDs, append any missing defaults
  const seenOrder = new Set<TodayCardId>();
  const orderedCards: TodayCardId[] = [];
  if (Array.isArray(obj.todayCardOrder)) {
    for (const item of obj.todayCardOrder) {
      if (typeof item === 'string' && VALID_TODAY_CARDS.has(item)) {
        const cardId = item as TodayCardId;
        if (!seenOrder.has(cardId)) {
          seenOrder.add(cardId);
          orderedCards.push(cardId);
        }
      }
    }
  }
  for (const fallbackCard of DEFAULT_TODAY_CARD_ORDER) {
    if (!seenOrder.has(fallbackCard)) {
      orderedCards.push(fallbackCard);
    }
  }

  const hiddenTodayCards: TodayCardId[] = [];
  const seenHidden = new Set<TodayCardId>();
  if (Array.isArray(obj.hiddenTodayCards)) {
    for (const item of obj.hiddenTodayCards) {
      if (typeof item === 'string' && VALID_TODAY_CARDS.has(item)) {
        const cardId = item as TodayCardId;
        if (!seenHidden.has(cardId)) {
          seenHidden.add(cardId);
          hiddenTodayCards.push(cardId);
        }
      }
    }
  }

  const rawLayers =
    obj.defaultTimetableLayers && typeof obj.defaultTimetableLayers === 'object'
      ? (obj.defaultTimetableLayers as Record<string, unknown>)
      : {};
  const defaultTimetableLayers: CalendarLayerPrefs = {
    classes: typeof rawLayers.classes === 'boolean' ? rawLayers.classes : DEFAULT_TIMETABLE_LAYERS.classes,
    deadlines: typeof rawLayers.deadlines === 'boolean' ? rawLayers.deadlines : DEFAULT_TIMETABLE_LAYERS.deadlines,
    homework: typeof rawLayers.homework === 'boolean' ? rawLayers.homework : DEFAULT_TIMETABLE_LAYERS.homework,
    exams: typeof rawLayers.exams === 'boolean' ? rawLayers.exams : DEFAULT_TIMETABLE_LAYERS.exams,
    gym: typeof rawLayers.gym === 'boolean' ? rawLayers.gym : DEFAULT_TIMETABLE_LAYERS.gym,
    meals: typeof rawLayers.meals === 'boolean' ? rawLayers.meals : DEFAULT_TIMETABLE_LAYERS.meals,
    holidays: typeof rawLayers.holidays === 'boolean' ? rawLayers.holidays : DEFAULT_TIMETABLE_LAYERS.holidays,
    dues: typeof rawLayers.dues === 'boolean' ? rawLayers.dues : DEFAULT_TIMETABLE_LAYERS.dues,
    googleEvents:
      typeof rawLayers.googleEvents === 'boolean' ? rawLayers.googleEvents : DEFAULT_TIMETABLE_LAYERS.googleEvents,
    studyBlocks:
      typeof rawLayers.studyBlocks === 'boolean' ? rawLayers.studyBlocks : DEFAULT_TIMETABLE_LAYERS.studyBlocks,
    reminders:
      typeof rawLayers.reminders === 'boolean' ? rawLayers.reminders : DEFAULT_TIMETABLE_LAYERS.reminders,
  };

  const courseStylesById: Record<string, CourseStylePref> = {};
  if (obj.courseStylesById && typeof obj.courseStylesById === 'object') {
    const entries = Object.entries(obj.courseStylesById as Record<string, unknown>).slice(0, 50);
    for (const [cid, val] of entries) {
      if (!cid || cid.length > 100 || !val || typeof val !== 'object') continue;
      const styleObj = val as Record<string, unknown>;
      const clean: CourseStylePref = {};
      if (typeof styleObj.color === 'string' && HEX_COLOR_RE.test(styleObj.color)) {
        clean.color = styleObj.color;
      }
      if (typeof styleObj.icon === 'string' && VALID_COURSE_ICONS.has(styleObj.icon)) {
        clean.icon = styleObj.icon as CourseIconId;
      }
      if (clean.color || clean.icon) {
        courseStylesById[cid] = clean;
      }
    }
  }

  const recentSearches: string[] = [];
  if (Array.isArray(obj.recentSearches)) {
    for (const q of obj.recentSearches) {
      if (typeof q === 'string') {
        const trimmed = q.trim().slice(0, 80);
        if (trimmed && !recentSearches.some((r) => r.toLowerCase() === trimmed.toLowerCase())) {
          recentSearches.push(trimmed);
        }
      }
      if (recentSearches.length >= 8) break;
    }
  }

  return {
    ownerId,
    accentPreset,
    textSize,
    density,
    timeFormat,
    weekStartDay,
    courseStylesById,
    todayCardOrder: orderedCards,
    hiddenTodayCards,
    defaultTimetableView,
    defaultTimetableLayers,
    priorityPreset,
    recentSearches,
    updatedAtUtc: typeof obj.updatedAtUtc === 'string' && obj.updatedAtUtc ? obj.updatedAtUtc : defaults.updatedAtUtc,
    schemaVersion: 1,
  };
}

export function formatTimeWithPref(timeLocal: string, timeFormat: UiTimeFormat = '12h'): string {
  if (!timeLocal) return '';
  if (timeFormat === '24h') {
    const [hRaw, mRaw] = timeLocal.split(':').map(Number);
    return `${String(hRaw || 0).padStart(2, '0')}:${String(mRaw || 0).padStart(2, '0')}`;
  }
  return formatTimeDisplay(timeLocal);
}

export function applyUiPrefsToDocument(prefs: UiPrefs, theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const spec = ACCENT_PRESETS[prefs.accentPreset] ?? ACCENT_PRESETS.blue;
  const isDark = theme === 'dark';

  root.style.setProperty('--cadence-accent', isDark ? spec.darkBg : spec.lightBg);
  root.style.setProperty('--cadence-accent-hover', isDark ? spec.darkHover : spec.lightHover);
  root.style.setProperty('--cadence-accent-fg', isDark ? spec.darkOnAccent : spec.lightOnAccent);
  root.style.setProperty('--cadence-accent-text', isDark ? spec.darkTextOnDark : spec.lightTextOnWhite);
  root.dataset.textSize = prefs.textSize;
  root.dataset.density = prefs.density;
  root.dataset.accent = prefs.accentPreset;
}

/**
 * Pure WCAG 2.1 contrast ratio helper (1..21) used to prove AA >= 4.5:1 in tests.
 */
export function contrastRatio(hexA: string, hexB: string): number {
  const relLum = (hex: string): number => {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const l1 = relLum(hexA);
  const l2 = relLum(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
