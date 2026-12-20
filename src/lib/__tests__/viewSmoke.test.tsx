import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CadenceProvider, createInitialSnapshot } from '../../services/store';
import { TodayView } from '../../components/TodayView';
import { SCHEMA_VERSION, type TaskItem } from '../../types/cadence';
import { TimetableView } from '../../components/TimetableView';
import { SemesterCalendarView } from '../../components/SemesterCalendarView';
import { TasksView } from '../../components/TasksView';
import { GymMessView } from '../../components/GymMessView';
import { LifeView } from '../../components/LifeView';
import { DailyHabitsPanel } from '../../components/DailyHabitsPanel';
import { DayDetailSheet } from '../../components/DayDetailSheet';
import { DEFAULT_CALENDAR_LAYER_PREFS } from '../../types/cadence';

function renderWithZeroConsoleErrors(element: React.ReactElement): string {
  const errors: unknown[][] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    const html = renderToStaticMarkup(React.createElement(CadenceProvider, null, element));
    assert.equal(
      errors.length,
      0,
      `Expected 0 console.error calls during render, got: ${JSON.stringify(errors)}`
    );
    assert.ok(html.length > 50, 'Expected non-empty rendered markup');
    return html;
  } finally {
    console.error = origError;
  }
}

describe('Green Gate Smoke Tests: Render Every Main View Without Console Errors', () => {
  const noop = () => {};

  it('renders TodayView cleanly', () => {
    const html = renderWithZeroConsoleErrors(
      React.createElement(TodayView, {
        onOpenVoiceCapture: noop,
        onNavigateTab: noop,
        onOpenSetupWizard: noop,
      })
    );
    assert.ok(html.includes('Today') || html.includes('Timeline') || html.includes('Cadence'));
  });

  it('renders TimetableView cleanly', () => {
    const html = renderWithZeroConsoleErrors(
      React.createElement(TimetableView, {
        onOpenVoiceCapture: noop,
      })
    );
    assert.ok(html.includes('Timetable') || html.includes('Week'));
  });

  it('renders SemesterCalendarView in both Month and Semester modes cleanly', () => {
    const monthHtml = renderWithZeroConsoleErrors(
      React.createElement(SemesterCalendarView, {
        mode: 'month',
        onSwitchMode: noop,
        onOpenImportModal: noop,
        onOpenVoiceCapture: noop,
      })
    );
    assert.ok(monthHtml.includes('Export .ics'));

    const semHtml = renderWithZeroConsoleErrors(
      React.createElement(SemesterCalendarView, {
        mode: 'semester',
        onSwitchMode: noop,
        onOpenImportModal: noop,
        onOpenVoiceCapture: noop,
      })
    );
    assert.ok(semHtml.includes('Semester') || semHtml.includes('Export .ics'));
  });

  it('renders TasksView cleanly', () => {
    const html = renderWithZeroConsoleErrors(
      React.createElement(TasksView, {
        onOpenVoiceCapture: noop,
      })
    );
    assert.ok(html.includes('Tasks') || html.includes('Assignments'));
  });

  it('renders GymMessView in Gym and Mess subtabs cleanly', () => {
    const gymHtml = renderWithZeroConsoleErrors(
      React.createElement(GymMessView, { initialSubtab: 'gym' })
    );
    assert.ok(gymHtml.includes('Gym'));

    const messHtml = renderWithZeroConsoleErrors(
      React.createElement(GymMessView, { initialSubtab: 'mess' })
    );
    assert.ok(messHtml.includes('Mess'));
  });

  it('renders LifeView across all subtabs (habits, payments, health, email, settings) cleanly', () => {
    for (const subtab of ['habits', 'payments', 'health', 'email', 'settings']) {
      const html = renderWithZeroConsoleErrors(
        React.createElement(LifeView, {
          initialSubtab: subtab,
          onOpenSetupWizard: noop,
        })
      );
      assert.ok(html.length > 100, `LifeView(${subtab}) rendered unexpectedly short markup`);
    }
  });

  it('renders DailyHabitsPanel with 8 PM nudge control cleanly', () => {
    const html = renderWithZeroConsoleErrors(
      React.createElement(DailyHabitsPanel, { todayLocal: '2026-11-29' })
    );
    assert.ok(html.includes('8:00 PM') || html.includes('Daily Habits'));
  });

  it('renders DayDetailSheet cleanly for a selected date', () => {
    const html = renderWithZeroConsoleErrors(
      React.createElement(DayDetailSheet, {
        dateLocal: '2026-11-29',
        layers: DEFAULT_CALENDAR_LAYER_PREFS,
        onClose: noop,
        onOpenVoiceCapture: noop,
      })
    );
    assert.ok(html.includes('Nov') || html.includes('29'));
  });

  it('Bug H: TodayView pending count excludes classroom-excluded tasks, matching TasksView', () => {
    const base = createInitialSnapshot('u1');
    const excludedTask: TaskItem = {
      id: 't_excl', ownerId: 'u1', title: 'Excluded Classroom Task', source: 'classroom',
      classroomCourseId: 'gc_excluded', externalId: 'classroom_gc_excluded_cw1',
      completed: false, effort: 'medium', subtasksById: {},
      dueAtUtc: '2026-12-25T11:00:00Z', updatedAtUtc: '2026-12-08T00:00:00Z', schemaVersion: SCHEMA_VERSION, hasDueTime: true,
    };
    const manualTask: TaskItem = {
      id: 't_manual', ownerId: 'u1', title: 'Manual Pending Task', source: 'manual',
      completed: false, effort: 'medium', subtasksById: {},
      dueAtUtc: '2026-12-25T10:00:00Z', updatedAtUtc: '2026-12-08T00:00:00Z', schemaVersion: SCHEMA_VERSION, hasDueTime: true,
    };
    const snapshot = {
      ...base,
      profile: { ...base.profile, selectedClassroomCourseIds: [], excludedClassroomCourseIds: ['gc_excluded'] },
      tasks: [excludedTask, manualTask],
      classroomCourses: [],
    };
    const store = {
      getItem: () => JSON.stringify(snapshot),
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    };
    const orig = (globalThis as { localStorage?: Storage }).localStorage;
    (globalThis as { localStorage?: Storage }).localStorage = store;
    try {
      const html = renderToStaticMarkup(
        React.createElement(CadenceProvider, null,
          React.createElement(TodayView, {
            onOpenVoiceCapture: noop,
            onNavigateTab: noop,
            onOpenSetupWizard: noop,
          })
        )
      );
      // Non-excluded pending task is visible; excluded classroom task is not.
      assert.ok(html.includes('Manual Pending Task'), 'non-excluded pending task should render');
      assert.ok(!html.includes('Excluded Classroom Task'), 'excluded classroom task must not render');
    } finally {
      (globalThis as { localStorage?: Storage }).localStorage = orig;
    }
  });
});
