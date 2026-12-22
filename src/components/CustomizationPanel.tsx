import React from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Palette,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { PRIORITY_PRESET_META } from '../lib/priority';
import {
  ACCENT_PRESETS,
  ACCENT_PRESET_IDS,
  COURSE_COLOR_PALETTE,
  COURSE_ICON_IDS,
  TODAY_CARD_LABELS,
} from '../lib/uiPrefs';
import { useCadence } from '../services/store';
import type {
  CalendarLayerPrefs,
  CourseIconId,
  PriorityPresetId,
  TimetableDefaultView,
  TodayCardId,
  UiDensity,
  UiTextSize,
  UiTimeFormat,
  WeekStartDay,
} from '../types/cadence';

const TIMETABLE_LAYER_OPTIONS: Array<{ key: keyof CalendarLayerPrefs; label: string }> = [
  { key: 'classes', label: 'Classes' },
  { key: 'exams', label: 'Exams' },
  { key: 'homework', label: 'Homework' },
  { key: 'deadlines', label: 'Deadlines' },
  { key: 'googleEvents', label: 'Google Events' },
  { key: 'holidays', label: 'Holidays' },
  { key: 'gym', label: 'Gym' },
  { key: 'meals', label: 'Mess Meals' },
  { key: 'dues', label: 'Dues' },
];

export default function CustomizationPanel() {
  const { uiPrefs, courses, updateUiPrefs, resetUiPrefs } = useCadence();

  const moveTodayCard = (cardId: TodayCardId, dir: -1 | 1) => {
    const idx = uiPrefs.todayCardOrder.indexOf(cardId);
    if (idx < 0) return;
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= uiPrefs.todayCardOrder.length) return;
    const copy = [...uiPrefs.todayCardOrder];
    const [removed] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, removed);
    void updateUiPrefs({ todayCardOrder: copy });
  };

  const toggleHideTodayCard = (cardId: TodayCardId) => {
    const isHidden = uiPrefs.hiddenTodayCards.includes(cardId);
    const next = isHidden
      ? uiPrefs.hiddenTodayCards.filter((id) => id !== cardId)
      : [...uiPrefs.hiddenTodayCards, cardId];
    void updateUiPrefs({ hiddenTodayCards: next });
  };

  const toggleDefaultLayer = (key: keyof CalendarLayerPrefs) => {
    void updateUiPrefs({
      defaultTimetableLayers: {
        ...uiPrefs.defaultTimetableLayers,
        [key]: !uiPrefs.defaultTimetableLayers[key],
      },
    });
  };

  const setCourseStyle = (courseId: string, patch: { color?: string; icon?: CourseIconId }) => {
    const existing = uiPrefs.courseStylesById[courseId] ?? {};
    void updateUiPrefs({
      courseStylesById: {
        ...uiPrefs.courseStylesById,
        [courseId]: { ...existing, ...patch },
      },
    });
  };

  return (
    <section
      data-testid="customization-panel"
      className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-4 sm:p-5 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-display font-bold text-sm flex items-center gap-2">
            <Palette className="w-4 h-4 cadence-accent-text shrink-0" />
            <span>Appearance, Layout &amp; Priority Presets</span>
          </h3>
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-1">
            Saved in one validated preferences document. All accent themes meet WCAG AA (&ge; 4.5:1) in light and dark modes.
          </p>
        </div>
      </div>

      {/* Accent Presets */}
      <div className="space-y-2">
        <div className="text-xs font-semibold">Accent Color (AA Verified)</div>
        <div className="flex flex-wrap gap-2">
          {ACCENT_PRESET_IDS.map((id) => {
            const spec = ACCENT_PRESETS[id];
            const active = uiPrefs.accentPreset === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`accent-preset-${id}`}
                onClick={() => void updateUiPrefs({ accentPreset: id })}
                className={`min-h-[44px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-2 transition-colors ${
                  active
                    ? 'border-[#111827] dark:border-[#F1F5F9] bg-[#F6F7FA] dark:bg-[#1E222E]'
                    : 'border-[#E4E7EF] dark:border-[#262B38]'
                }`}
              >
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0 border border-black/15"
                  style={{ backgroundColor: spec.lightBg }}
                  aria-hidden="true"
                />
                <span>{spec.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Text Size, Density, Clock, Week Start */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <div className="text-xs font-semibold">Text Size</div>
          <div className="grid grid-cols-3 gap-1.5">
            {(['small', 'normal', 'large'] as UiTextSize[]).map((sz) => (
              <button
                key={sz}
                type="button"
                data-testid={`text-size-${sz}`}
                onClick={() => void updateUiPrefs({ textSize: sz })}
                className={`min-h-[44px] rounded-xl border text-xs font-medium capitalize ${
                  uiPrefs.textSize === sz
                    ? 'cadence-accent-bg border-transparent'
                    : 'border-[#E4E7EF] dark:border-[#262B38]'
                }`}
              >
                {sz}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-semibold">Density</div>
          <div className="grid grid-cols-2 gap-1.5">
            {(['compact', 'comfortable'] as UiDensity[]).map((d) => (
              <button
                key={d}
                type="button"
                data-testid={`density-${d}`}
                onClick={() => void updateUiPrefs({ density: d })}
                className={`min-h-[44px] rounded-xl border text-xs font-medium capitalize ${
                  uiPrefs.density === d
                    ? 'cadence-accent-bg border-transparent'
                    : 'border-[#E4E7EF] dark:border-[#262B38]'
                }`}
              >
                {d}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-semibold">Clock Format</div>
          <div className="grid grid-cols-2 gap-1.5">
            {(['12h', '24h'] as UiTimeFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                data-testid={`time-format-${fmt}`}
                onClick={() => void updateUiPrefs({ timeFormat: fmt })}
                className={`min-h-[44px] rounded-xl border text-xs font-medium uppercase ${
                  uiPrefs.timeFormat === fmt
                    ? 'cadence-accent-bg border-transparent'
                    : 'border-[#E4E7EF] dark:border-[#262B38]'
                }`}
              >
                {fmt}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-semibold">Week Starts On</div>
          <div className="grid grid-cols-2 gap-1.5">
            {([
              [1, 'Monday'],
              [0, 'Sunday'],
            ] as Array<[WeekStartDay, string]>).map(([dayVal, label]) => (
              <button
                key={dayVal}
                type="button"
                data-testid={`week-start-${dayVal}`}
                onClick={() => void updateUiPrefs({ weekStartDay: dayVal })}
                className={`min-h-[44px] rounded-xl border text-xs font-medium ${
                  uiPrefs.weekStartDay === dayVal
                    ? 'cadence-accent-bg border-transparent'
                    : 'border-[#E4E7EF] dark:border-[#262B38]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Priority Ranking Presets */}
      <div className="space-y-2 pt-2 border-t border-[#E4E7EF] dark:border-[#262B38]">
        <div className="text-xs font-semibold flex items-center gap-1.5">
          <SlidersHorizontal className="w-3.5 h-3.5 cadence-accent-text" />
          <span>Task Priority Preset (Urgency / Weight / Effort)</span>
        </div>
        <div className="grid grid-cols-1 gap-2">
          {(['balanced', 'deadline_heavy', 'grade_heavy'] as PriorityPresetId[]).map((pid) => {
            const meta = PRIORITY_PRESET_META[pid];
            const active = uiPrefs.priorityPreset === pid;
            return (
              <button
                key={pid}
                type="button"
                data-testid={`priority-preset-${pid}`}
                onClick={() => void updateUiPrefs({ priorityPreset: pid })}
                className={`min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                  active
                    ? 'border-[#1D4ED8] dark:border-[#60A5FA] bg-[#EFF6FF]/60 dark:bg-[#1E293B]/60'
                    : 'border-[#E4E7EF] dark:border-[#262B38]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                  <span>{meta.label}</span>
                  <span className="font-mono text-[11px] cadence-accent-text">{meta.weightsLabel}</span>
                </div>
                <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8] mt-0.5">{meta.description}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Default Timetable View & Layers */}
      <div className="space-y-2.5 pt-2 border-t border-[#E4E7EF] dark:border-[#262B38]">
        <div className="text-xs font-semibold">Default Timetable View &amp; Layers</div>
        <div className="grid grid-cols-3 gap-1.5">
          {(['week', 'month', 'semester'] as TimetableDefaultView[]).map((vw) => (
            <button
              key={vw}
              type="button"
              data-testid={`default-timetable-view-${vw}`}
              onClick={() => void updateUiPrefs({ defaultTimetableView: vw })}
              className={`min-h-[44px] rounded-xl border text-xs font-medium capitalize ${
                uiPrefs.defaultTimetableView === vw
                  ? 'cadence-accent-bg border-transparent'
                  : 'border-[#E4E7EF] dark:border-[#262B38]'
              }`}
            >
              {vw}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          {TIMETABLE_LAYER_OPTIONS.map(({ key, label }) => {
            const on = uiPrefs.defaultTimetableLayers[key];
            return (
              <label
                key={key}
                className="min-h-[44px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] inline-flex items-center gap-2 text-xs cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => toggleDefaultLayer(key)}
                  className="h-4 w-4 rounded"
                />
                <span>{label}</span>
              </label>
            );
          })}
        </div>
      </div>

      {/* Reorder / Hide Today Cards */}
      <div className="space-y-2 pt-2 border-t border-[#E4E7EF] dark:border-[#262B38]">
        <div className="text-xs font-semibold">Today Cards Order &amp; Visibility</div>
        <ul className="space-y-1.5">
          {uiPrefs.todayCardOrder.map((cardId, idx) => {
            const hidden = uiPrefs.hiddenTodayCards.includes(cardId);
            return (
              <li
                key={cardId}
                className="flex items-center justify-between gap-2 rounded-xl bg-[#F6F7FA] dark:bg-[#1E222E] px-3 py-1.5 text-xs"
              >
                <span className={`truncate flex-1 font-medium ${hidden ? 'line-through opacity-55' : ''}`}>
                  {TODAY_CARD_LABELS[cardId]}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveTodayCard(cardId, -1)}
                    aria-label={`Move ${TODAY_CARD_LABELS[cardId]} up`}
                    className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-[#E4E7EF] dark:border-[#262B38] disabled:opacity-35"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === uiPrefs.todayCardOrder.length - 1}
                    onClick={() => moveTodayCard(cardId, 1)}
                    aria-label={`Move ${TODAY_CARD_LABELS[cardId]} down`}
                    className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-[#E4E7EF] dark:border-[#262B38] disabled:opacity-35"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-testid={`toggle-today-card-${cardId}`}
                    onClick={() => toggleHideTodayCard(cardId)}
                    aria-label={hidden ? `Show ${TODAY_CARD_LABELS[cardId]}` : `Hide ${TODAY_CARD_LABELS[cardId]}`}
                    className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-[#E4E7EF] dark:border-[#262B38]"
                  >
                    {hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Per-Course Color & Icon */}
      {courses.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-[#E4E7EF] dark:border-[#262B38]">
          <div className="text-xs font-semibold">Per-Course Color &amp; Icon</div>
          <div className="space-y-2">
            {courses.map((course) => {
              const style = uiPrefs.courseStylesById[course.id];
              const activeColor = style?.color || course.color;
              const activeIcon = style?.icon || 'book';
              return (
                <div
                  key={course.id}
                  className="rounded-xl bg-[#F6F7FA] dark:bg-[#1E222E] p-3 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold truncate">
                      {course.code} · {course.name}
                    </span>
                    <select
                      aria-label={`Icon for ${course.code}`}
                      value={activeIcon}
                      onChange={(e) => setCourseStyle(course.id, { icon: e.target.value as CourseIconId })}
                      className="min-h-[44px] rounded-lg border border-[#D1D5DB] dark:border-[#334155] bg-white dark:bg-[#161922] px-2 text-xs"
                    >
                      {COURSE_ICON_IDS.map((iconId) => (
                        <option key={iconId} value={iconId}>
                          {iconId}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {COURSE_COLOR_PALETTE.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setCourseStyle(course.id, { color: hex })}
                        aria-label={`Set ${course.code} color ${hex}`}
                        className={`relative w-8 h-8 rounded-full border-2 before:absolute before:-inset-1.5 before:rounded-full before:content-[''] ${
                          activeColor.toLowerCase() === hex.toLowerCase()
                            ? 'border-[#111827] dark:border-white scale-105'
                            : 'border-transparent'
                        }`}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Reset Button */}
      <div className="pt-2 border-t border-[#E4E7EF] dark:border-[#262B38]">
        <button
          type="button"
          data-testid="reset-ui-prefs-btn"
          onClick={() => void resetUiPrefs()}
          className="min-h-[44px] px-4 rounded-xl border border-[#D1D5DB] dark:border-[#334155] text-xs font-semibold inline-flex items-center gap-2 hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]"
        >
          <RotateCcw className="w-4 h-4" />
          <span>Reset appearance and layout to defaults</span>
        </button>
      </div>
    </section>
  );
}
