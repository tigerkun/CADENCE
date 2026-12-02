import type {
  FreeSlotsQueryResult,
  QueryName,
  TodayScheduleQueryResult,
  WeekWorkloadQueryResult,
  queryAttendanceSummary,
  queryCourseAttendanceRisk,
  queryDailyHabitsStatus,
  queryLocalSearch,
  queryNextClass,
  queryPendingTasks,
  querySpendingSummary,
  queryTodayWorkout,
  queryUpcomingDeadlines,
  queryWorkoutSummary,
} from '../actions/queries';
import { formatUtcForDisplay } from '../lib/dates';

export interface VoiceAnswerRow {
  label: string;
  value: string;
  sublabel?: string;
  tone?: 'neutral' | 'positive' | 'warning' | 'danger';
}

export interface VoiceAnswerCard {
  queryName: QueryName;
  title: string;
  headline: string;
  subtitle?: string;
  rows: VoiceAnswerRow[];
  spokenText: string;
}

export function formatQueryResultAsAnswerCard(
  queryName: QueryName,
  result: unknown,
  timeZone: string
): VoiceAnswerCard {
  switch (queryName) {
    case 'queryTodaySchedule': {
      const data = result as TodayScheduleQueryResult;
      const rows: VoiceAnswerRow[] = [
        ...data.classes.map((c) => ({
          label: `${c.startLocal}–${c.endLocal}`,
          value: `${c.code} · ${c.name}`,
          sublabel: [c.location, c.attendanceStatus].filter(Boolean).join(' · ') || undefined,
          tone:
            c.attendanceStatus === 'attended'
              ? ('positive' as const)
              : c.attendanceStatus === 'missed'
                ? ('danger' as const)
                : ('neutral' as const),
        })),
        ...data.events.map((ev) => ({
          label: ev.allDay ? 'All day' : ev.startTimeLocal || 'Event',
          value: ev.title,
          sublabel: ev.room || ev.type,
          tone: ev.type === 'exam' ? ('warning' as const) : ('neutral' as const),
        })),
      ];
      const headline =
        data.classes.length === 0 && data.events.length === 0
          ? `No classes or events on ${data.dateLocal}`
          : `${data.classes.length} class${data.classes.length === 1 ? '' : 'es'}${
              data.events.length > 0
                ? ` · ${data.events.length} event${data.events.length === 1 ? '' : 's'}`
                : ''
            }`;
      return {
        queryName,
        title: `Schedule · ${data.dateLocal}`,
        headline,
        subtitle: data.dayOrderNote,
        rows,
        spokenText:
          data.classes.length === 0
            ? `You have no classes scheduled on ${data.dateLocal}.`
            : `You have ${data.classes.length} classes on ${data.dateLocal}, starting with ${data.classes[0].code} at ${data.classes[0].startLocal}.`,
      };
    }

    case 'queryNextClass': {
      const data = result as ReturnType<typeof queryNextClass>;
      if (data.status === 'done_for_today' || !data.classItem) {
        return {
          queryName,
          title: 'Next Class',
          headline: 'No more classes today',
          rows: [],
          spokenText: 'You have no more classes left today.',
        };
      }
      const cls = data.classItem;
      const label = data.status === 'in_progress' ? 'Happening now' : 'Up next';
      return {
        queryName,
        title: 'Next Class',
        headline: `${cls.code} · ${cls.name}`,
        subtitle: `${label} · ${cls.startLocal}–${cls.endLocal}${cls.location ? ` · ${cls.location}` : ''}`,
        rows: [
          {
            label: `${cls.startLocal}–${cls.endLocal}`,
            value: cls.name,
            sublabel: cls.location || 'Room not set',
            tone: data.status === 'in_progress' ? 'positive' : 'neutral',
          },
        ],
        spokenText:
          data.status === 'in_progress'
            ? `${cls.name} is in progress right now until ${cls.endLocal}.`
            : `Your next class is ${cls.name} at ${cls.startLocal}${cls.location ? ` in ${cls.location}` : ''}.`,
      };
    }

    case 'queryPendingTasks': {
      const data = result as ReturnType<typeof queryPendingTasks>;
      return {
        queryName,
        title: 'Pending Tasks',
        headline:
          data.length === 0
            ? 'All caught up'
            : `${data.length} pending task${data.length === 1 ? '' : 's'}`,
        rows: data.slice(0, 6).map((item) => ({
          label: item.task.dueAtUtc
            ? formatUtcForDisplay(item.task.dueAtUtc, timeZone, { hasDueTime: item.task.hasDueTime })
            : 'No due date',
          value: item.task.title,
          sublabel: [item.task.subjectLabel, `Priority ${Math.round(item.priorityScore)}`]
            .filter(Boolean)
            .join(' · '),
          tone: item.priorityScore >= 75 ? 'danger' : item.priorityScore >= 50 ? 'warning' : 'neutral',
        })),
        spokenText:
          data.length === 0
            ? 'You have no pending tasks.'
            : `You have ${data.length} pending tasks. Top priority is ${data[0].task.title}.`,
      };
    }

    case 'queryUpcomingDeadlines': {
      const data = result as ReturnType<typeof queryUpcomingDeadlines>;
      return {
        queryName,
        title: 'Upcoming Deadlines',
        headline:
          data.length === 0
            ? 'No upcoming deadlines in this window'
            : `${data.length} upcoming deadline${data.length === 1 ? '' : 's'}`,
        rows: data.slice(0, 6).map((item) => ({
          label: item.dateLocal,
          value: item.title,
          sublabel: item.kind === 'exam' ? 'Exam' : 'Task',
          tone: item.kind === 'exam' ? 'warning' : 'neutral',
        })),
        spokenText:
          data.length === 0
            ? 'No upcoming deadlines in this window.'
            : `You have ${data.length} upcoming deadlines. First up is ${data[0].title} on ${data[0].dateLocal}.`,
      };
    }

    case 'queryAttendanceSummary': {
      const data = result as ReturnType<typeof queryAttendanceSummary>;
      return {
        queryName,
        title: 'Attendance Summary',
        headline:
          data.length === 1
            ? `${data[0].course.code}: ${Math.round(data[0].summary.currentPct)}%`
            : `${data.length} course${data.length === 1 ? '' : 's'} tracked`,
        rows: data.map(({ course, summary }) => ({
          label: course.code,
          value: `${Math.round(summary.currentPct)}%`,
          sublabel:
            summary.mustAttendNext > 0
              ? `Attend next ${summary.mustAttendNext} to reach ${summary.targetPct}%`
              : `${summary.canSkip} skip${summary.canSkip === 1 ? '' : 's'} left (${summary.attended}/${summary.attended + summary.missed})`,
          tone:
            summary.status === 'below'
              ? 'danger'
              : summary.status === 'borderline'
                ? 'warning'
                : 'positive',
        })),
        spokenText:
          data.length === 1
            ? `${data[0].course.name} attendance is ${Math.round(data[0].summary.currentPct)} percent with ${data[0].summary.canSkip} skips left.`
            : `Tracked attendance across ${data.length} courses.`,
      };
    }

    case 'queryCourseAttendanceRisk': {
      const data = result as ReturnType<typeof queryCourseAttendanceRisk>;
      return {
        queryName,
        title: 'Attendance Risk',
        headline:
          data.length === 0
            ? 'All courses are safe above target'
            : `${data.length} course${data.length === 1 ? '' : 's'} need attention`,
        rows: data.map(({ course, summary }) => ({
          label: course.code,
          value: `${Math.round(summary.currentPct)}%`,
          sublabel:
            summary.mustAttendNext > 0
              ? `Attend next ${summary.mustAttendNext} to hit ${summary.targetPct}%`
              : '0 skips remaining',
          tone: summary.status === 'below' ? 'danger' : 'warning',
        })),
        spokenText:
          data.length === 0
            ? 'All your courses are safely above your attendance target.'
            : `${data.length} courses need attention: ${data.map((d) => d.course.code).join(', ')}.`,
      };
    }

    case 'querySpendingSummary': {
      const data = result as ReturnType<typeof querySpendingSummary>;
      const cats = Object.entries(data.byCategory).sort((a, b) => b[1] - a[1]);
      return {
        queryName,
        title: 'Spending Summary',
        headline: `₹${Math.round(data.totalInr).toLocaleString('en-IN')}`,
        subtitle: `${data.count} transaction${data.count === 1 ? '' : 's'}`,
        rows: cats.slice(0, 6).map(([cat, amt]) => ({
          label: cat,
          value: `₹${Math.round(amt).toLocaleString('en-IN')}`,
          tone: 'neutral',
        })),
        spokenText: `You spent ${Math.round(data.totalInr)} rupees across ${data.count} transactions.`,
      };
    }

    case 'queryDailyHabitsStatus': {
      const data = result as ReturnType<typeof queryDailyHabitsStatus>;
      return {
        queryName,
        title: `Daily Habits · ${data.dateLocal}`,
        headline: `${data.completedCount}/${data.totalCount} done`,
        rows: data.habits.map((h) => ({
          label: h.completedToday ? 'Done' : 'Pending',
          value: h.title,
          sublabel: h.currentStreak > 0 ? `${h.currentStreak}d streak` : undefined,
          tone: h.completedToday ? 'positive' : 'warning',
        })),
        spokenText: `${data.completedCount} of ${data.totalCount} daily habits are done for ${data.dateLocal}.`,
      };
    }

    case 'queryWorkoutSummary': {
      const data = result as ReturnType<typeof queryWorkoutSummary>;
      return {
        queryName,
        title: 'Workouts Summary',
        headline: `${data.totalSessions} session${data.totalSessions === 1 ? '' : 's'} · ${data.totalDurationMin} min`,
        rows: data.logs.slice(0, 5).map((log) => ({
          label: log.dateLocal,
          value: log.focusTitle,
          sublabel: `${log.exercises.length} exercises${log.durationMinutes ? ` · ${log.durationMinutes}m` : ''}`,
          tone: 'positive',
        })),
        spokenText: `You logged ${data.totalSessions} workouts totaling ${data.totalDurationMin} minutes.`,
      };
    }

    case 'queryTodayWorkout': {
      const data = result as ReturnType<typeof queryTodayWorkout>;
      const rows: VoiceAnswerRow[] = data.exercises.slice(0, 8).map((rec) => ({
        label: `${rec.recommendedSets}×${rec.reps}`,
        value: rec.exercise.name,
        sublabel: [
          rec.exercise.equipment,
          rec.swapReason ? rec.swapReason : undefined,
          rec.volumeReduced ? 'Lighter recovery volume' : undefined,
        ]
          .filter(Boolean)
          .join(' · '),
        tone: rec.volumeReduced ? 'warning' : 'neutral',
      }));
      const subtitle =
        data.reasons.length > 0
          ? `${data.reasons[0]} ${data.disclaimer}`
          : `${data.exercises.length} curated movement${data.exercises.length === 1 ? '' : 's'} · ${data.disclaimer}`;
      return {
        queryName,
        title: `Today’s Workout · ${data.dateLocal}`,
        headline: data.focusTitle,
        subtitle,
        rows,
        spokenText:
          data.exercises.length === 0
            ? `Today is ${data.focusTitle}.`
            : `Today is ${data.focusTitle} with ${data.exercises.length} movements, starting with ${data.exercises[0].exercise.name}.${
                data.recoveryAdjusted ? ' Volume was adjusted for recovery.' : ''
              }`,
      };
    }

    case 'queryLocalSearch': {
      const data = result as ReturnType<typeof queryLocalSearch>;
      const total =
        data.courses.length + data.tasks.length + data.events.length + data.payments.length;
      const rows: VoiceAnswerRow[] = [
        ...data.courses.slice(0, 3).map((c) => ({
          label: 'Course',
          value: `${c.code} · ${c.name}`,
          sublabel: c.location || c.professor,
        })),
        ...data.tasks.slice(0, 3).map((t) => ({
          label: t.completed ? 'Task (done)' : 'Task',
          value: t.title,
          sublabel: t.subjectLabel,
        })),
        ...data.events.slice(0, 3).map((e) => ({
          label: 'Event',
          value: e.title,
          sublabel: e.startDate,
        })),
        ...data.payments.slice(0, 2).map((p) => ({
          label: 'Expense',
          value: `₹${p.amount} · ${p.merchant}`,
          sublabel: p.category,
        })),
      ];
      return {
        queryName,
        title: 'Local Search',
        headline: total === 0 ? 'No local matches found' : `${total} match${total === 1 ? '' : 'es'}`,
        rows,
        spokenText: total === 0 ? 'No local matches found.' : `Found ${total} local matches.`,
      };
    }

    case 'queryFreeSlots': {
      const data = result as FreeSlotsQueryResult;
      return {
        queryName,
        title: `Free Time · ${data.dateLocal}`,
        headline:
          data.freeSlots.length === 0
            ? `No free slot ≥ ${data.minMinutes} min`
            : `${data.freeSlots.length} free window${data.freeSlots.length === 1 ? '' : 's'} (≥ ${data.minMinutes} min)`,
        subtitle: `Checked ${data.windowStartLocal}–${data.windowEndLocal}`,
        rows: data.freeSlots.map((slot) => ({
          label: `${slot.startLocal}–${slot.endLocal}`,
          value: `${slot.durationMinutes} min free`,
          tone: 'positive',
        })),
        spokenText:
          data.freeSlots.length === 0
            ? `You have no free slots of at least ${data.minMinutes} minutes on ${data.dateLocal}.`
            : `You have ${data.freeSlots.length} free windows on ${data.dateLocal}. The first is ${data.freeSlots[0].startLocal} to ${data.freeSlots[0].endLocal}.`,
      };
    }

    case 'queryWeekWorkload': {
      const data = result as WeekWorkloadQueryResult;
      const band =
        data.crunchRanges.length > 0 || (data.heaviestDay?.totalIntensity ?? 0) >= 65
          ? 'Heavy week'
          : data.totalGradedTasks + data.totalExams >= 3
            ? 'Moderate week'
            : 'Light week';
      return {
        queryName,
        title: `Week Workload · ${data.startDate} to ${data.endDate}`,
        headline: `${band} · ${data.totalGradedTasks} tasks, ${data.totalExams} exam${data.totalExams === 1 ? '' : 's'}`,
        subtitle: `${data.totalClasses} classes${
          data.crunchRanges.length > 0 ? ` · ${data.crunchRanges.length} crunch window` : ''
        }`,
        rows: data.days.map((d) => ({
          label: d.dateLocal,
          value: `Intensity ${d.totalIntensity}/100`,
          sublabel: `${d.classCount} class${d.classCount === 1 ? '' : 'es'} · ${d.gradedCount} graded`,
          tone: d.totalIntensity >= 65 ? 'danger' : d.totalIntensity >= 35 ? 'warning' : 'positive',
        })),
        spokenText: `This is a ${band.toLowerCase()} with ${data.totalGradedTasks} graded tasks and ${data.totalExams} exams.${
          data.heaviestDay && data.heaviestDay.totalIntensity > 0
            ? ` Heaviest day is ${data.heaviestDay.dateLocal}.`
            : ''
        }`,
      };
    }
  }
}
