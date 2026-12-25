import type {
  BillBalancesQueryResult,
  BudgetStatusQueryResult,
  CourseContactQueryResult,
  DriveBackupStatusQueryResult,
  ExamPrepStatusQueryResult,
  FocusSummaryQueryResult,
  FreeSlotsQueryResult,
  GradeStandingQueryResult,
  LectureRecapsQueryResult,
  MealsTodayQueryResult,
  NewEmailsQueryResult,
  PersonalRemindersQueryResult,
  QueryName,
  StudyPlanQueryResult,
  TodayScheduleQueryResult,
  UiPrefsQueryResult,
  WeekWorkloadQueryResult,
  WhiteboardNotesQueryResult,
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
import { formatPaiseInr } from '../lib/billSplits';
import { formatInr, formatUtcForDisplay } from '../lib/dates';
import { courseDisplayName, courseDisplayNameWithCode } from '../lib/courseLabels';
import { formatBytesCompact } from '../lib/whiteboardNotes';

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
          value: courseDisplayNameWithCode(c),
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
            : `You have ${data.classes.length} classes on ${data.dateLocal}, starting with ${courseDisplayName(data.classes[0])} at ${data.classes[0].startLocal}.`,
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
        headline: courseDisplayNameWithCode(cls),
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
            ? `${courseDisplayName(data[0].course)}: ${Math.round(data[0].summary.currentPct)}%`
            : `${data.length} course${data.length === 1 ? '' : 's'} tracked`,
        rows: data.map(({ course, summary }) => ({
          label: courseDisplayName(course),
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
          label: courseDisplayName(course),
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
            : `${data.length} courses need attention: ${data.map((d) => courseDisplayName(d.course)).join(', ')}.`,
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
          value: courseDisplayNameWithCode(c),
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

    case 'queryNewEmails': {
      const data = result as NewEmailsQueryResult;
      return {
        queryName,
        title: 'College Email Digest',
        headline:
          data.pendingCount === 0
            ? data.newCount > 0
              ? `${data.newCount} unread whitelisted email${data.newCount === 1 ? '' : 's'}`
              : 'No new college email items'
            : `${data.pendingCount} pending review${data.newCount > 0 ? ` (${data.newCount} new)` : ''}`,
        rows: data.items.slice(0, 5).map((item) => ({
          label: item.category.replace('_', ' '),
          value: item.title,
          sublabel: [item.from.split('<')[0].trim(), item.dateLocal || ''].filter(Boolean).join(' · '),
          tone: item.isNew ? 'positive' : 'neutral',
        })),
        spokenText:
          data.pendingCount === 0
            ? 'Your college email review queue is clear.'
            : `You have ${data.pendingCount} college email items to review. Top item is ${data.items[0].title}.`,
      };
    }

    case 'queryMealsToday': {
      const data = result as MealsTodayQueryResult;
      return {
        queryName,
        title: `Mess Menu · ${data.dateLocal} (${data.weekLabel})`,
        headline: data.countdownLabel,
        subtitle: data.dietaryFilter !== 'all' ? `Filter: ${data.dietaryFilter}` : undefined,
        rows: data.meals.map((m) => ({
          label: `${m.type} (${m.startLocal})`,
          value: m.skipped
            ? 'Skipped'
            : m.items.length > 0
              ? m.items.slice(0, 4).join(', ')
              : 'No items matching filter',
          sublabel:
            m.favoriteItems.length > 0 ? `★ Favorite: ${m.favoriteItems.join(', ')}` : undefined,
          tone: m.skipped ? 'neutral' : m.status === 'serving_now' ? 'positive' : 'neutral',
        })),
        spokenText: data.isMessOff
          ? `Mess is off on ${data.dateLocal}.`
          : `${data.countdownLabel}. ${data.meals
              .filter((m) => !m.skipped)
              .slice(0, 2)
              .map((m) => `${m.type}: ${m.items.slice(0, 3).join(', ')}`)
              .join('. ')}.`,
      };
    }

    case 'queryBudgetStatus': {
      const data = result as BudgetStatusQueryResult;
      return {
        queryName,
        title: `Budget Cycle (${data.cycleStart} to ${data.cycleEnd})`,
        headline: data.isOverBudget
          ? `Over budget by ${formatInr(data.overBudgetAmount)}`
          : `${formatInr(data.remaining)} left of ${formatInr(data.monthlyBudget)}`,
        subtitle: `Spent ${formatInr(data.totalSpent)} (${data.percentUsed}%) · ${data.daysRemaining}d left${
          data.pendingTransactionsCount > 0
            ? ` · ${data.pendingTransactionsCount} bank alert${data.pendingTransactionsCount === 1 ? '' : 's'} to review`
            : ''
        }`,
        rows: data.topCategories.slice(0, 4).map((cat) => ({
          label: cat.category,
          value: formatInr(cat.spent),
          sublabel: cat.budget ? `Budget ${formatInr(cat.budget)} (${cat.percentUsed}%)` : `${cat.count} txns`,
          tone: cat.overBudget ? 'danger' : 'neutral',
        })),
        spokenText: data.isOverBudget
          ? `You are over budget by ${formatInr(data.overBudgetAmount)}. Total spent this cycle is ${formatInr(data.totalSpent)}.`
          : `You have spent ${formatInr(data.totalSpent)} out of ${formatInr(data.monthlyBudget)} this cycle, with ${formatInr(data.remaining)} remaining.`,
      };
    }

    case 'queryStudyPlan': {
      const data = result as StudyPlanQueryResult;
      const rows: VoiceAnswerRow[] = [
        ...data.acceptedBlocks.map((b) => ({
          label: `${b.startLocal}–${b.endLocal}`,
          value: b.title,
          sublabel: `Accepted · ${b.durationMinutes}m`,
          tone: 'positive' as const,
        })),
        ...data.proposedBlocks.slice(0, 4).map((p) => ({
          label: `${p.startLocal}–${p.endLocal}`,
          value: p.title,
          sublabel: `Proposed · ${p.durationMinutes}m`,
          tone: 'neutral' as const,
        })),
      ];
      return {
        queryName,
        title: `Study Plan · ${data.dateLocal}`,
        headline:
          data.acceptedBlocks.length > 0
            ? `${data.acceptedBlocks.length} planned · ${data.freeGaps.length} free gap${data.freeGaps.length === 1 ? '' : 's'}`
            : `${data.proposedBlocks.length} suggested block${data.proposedBlocks.length === 1 ? '' : 's'}`,
        rows,
        spokenText:
          data.acceptedBlocks.length > 0
            ? `You have ${data.acceptedBlocks.length} study blocks planned on ${data.dateLocal}.`
            : data.proposedBlocks.length > 0
              ? `I found ${data.proposedBlocks.length} suggested study blocks on ${data.dateLocal}.`
              : `No free 45-minute study gaps left on ${data.dateLocal}.`,
      };
    }

    case 'queryFocusSummary': {
      const data = result as FocusSummaryQueryResult;
      const rows: VoiceAnswerRow[] = data.byCourse.slice(0, 5).map((b) => ({
        label: courseDisplayName(b),
        value: `${b.totalMinutes}m`,
        sublabel: `${b.sessionCount} session${b.sessionCount === 1 ? '' : 's'}`,
        tone: 'positive' as const,
      }));
      return {
        queryName,
        title: 'Focus Sessions Summary',
        headline: `${data.totalMinutes} min across ${data.sessionCount} session${data.sessionCount === 1 ? '' : 's'}`,
        subtitle:
          data.effortSuggestions.length > 0
            ? data.effortSuggestions[0].message
            : undefined,
        rows,
        spokenText: `You logged ${data.totalMinutes} focus minutes across ${data.sessionCount} sessions.`,
      };
    }

    case 'queryExamPrepStatus': {
      const data = result as ExamPrepStatusQueryResult;
      const rows: VoiceAnswerRow[] = data.exams.slice(0, 5).map((e) => ({
        label: e.progress.countdownLabel,
        value: e.title,
        sublabel: `${e.progress.doneTopics}/${e.progress.totalTopics} topics (${e.progress.progressPct}%) · ${e.progress.lowConfidenceCount} weak`,
        tone: e.progress.lowConfidenceCount > 0 ? ('warning' as const) : ('positive' as const),
      }));
      return {
        queryName,
        title: 'Exam Prep Status',
        headline:
          data.exams.length === 0
            ? 'No exams scheduled'
            : `${data.exams.length} exam${data.exams.length === 1 ? '' : 's'} tracked`,
        rows,
        spokenText:
          data.exams.length === 0
            ? 'No upcoming exams are currently tracked.'
            : `Next exam is ${data.exams[0].title} (${data.exams[0].progress.countdownLabel}) at ${data.exams[0].progress.progressPct} percent ready.`,
      };
    }

    case 'queryGradeStanding': {
      const data = result as GradeStandingQueryResult;
      const rows: VoiceAnswerRow[] = data.courses.slice(0, 6).map((c) => ({
        label: courseDisplayName(c),
        value:
          c.standing.currentNormalizedPct !== null
            ? `${c.standing.currentNormalizedPct}% (${c.standing.currentBand?.grade ?? '-'})`
            : 'No scores yet',
        sublabel: c.finalNeeded?.message ?? c.standing.weightWarning ?? `${c.standing.gradedWeightPct}% graded`,
        tone: c.standing.weightWarning ? ('warning' as const) : ('neutral' as const),
      }));
      return {
        queryName,
        title: 'Grades Standing',
        headline:
          data.cgpa.cgpa !== null
            ? `Est. CGPA ${data.cgpa.cgpa}/${data.cgpa.maxScalePoints}`
            : `${data.courses.length} course${data.courses.length === 1 ? '' : 's'}`,
        subtitle: data.scaleConfirmed ? undefined : 'Assumed 10-point scale — edit in Settings',
        rows,
        spokenText:
          data.courses.length === 1 && data.courses[0].finalNeeded
            ? data.courses[0].finalNeeded.message
            : data.cgpa.cgpa !== null
              ? `Your estimated CGPA is ${data.cgpa.cgpa} out of ${data.cgpa.maxScalePoints}.`
              : 'No graded course scores recorded yet.',
      };
    }

    case 'queryPersonalReminders': {
      const data = result as PersonalRemindersQueryResult;
      return {
        queryName,
        title: `Personal Reminders · ${data.dateLocal}`,
        headline:
          data.dueOnDate.length === 0
            ? 'No reminders due'
            : `${data.dueOnDate.length} reminder${data.dueOnDate.length === 1 ? '' : 's'} due`,
        rows: data.dueOnDate.slice(0, 6).map((r) => ({
          label: r.timeLocal,
          value: r.title,
          sublabel: r.recurrence.replace(/_/g, ' '),
          tone: 'neutral' as const,
        })),
        spokenText:
          data.dueOnDate.length === 0
            ? `You have no personal reminders due on ${data.dateLocal}.`
            : `You have ${data.dueOnDate.length} personal reminders due on ${data.dateLocal}, starting with ${data.dueOnDate[0].title}.`,
      };
    }

    case 'queryCourseContact': {
      const data = result as CourseContactQueryResult;
      return {
        queryName,
        title: 'Course Contacts',
        headline:
          data.contacts.length === 1
            ? `${courseDisplayName(data.contacts[0])} · ${data.contacts[0].professor}`
            : `${data.contacts.length} course contact${data.contacts.length === 1 ? '' : 's'}`,
        rows: data.contacts.slice(0, 6).map((c) => ({
          label: courseDisplayName(c),
          value: c.professor,
          sublabel:
            [
              c.professorEmail,
              c.officeHoursToday.length > 0 ? `Today: ${c.officeHoursToday.join(', ')}` : c.allOfficeHours[0],
            ]
              .filter(Boolean)
              .join(' · ') || 'No email/hours saved',
          tone: c.officeHoursToday.length > 0 ? ('positive' as const) : ('neutral' as const),
        })),
        spokenText:
          data.contacts.length === 1
            ? `${courseDisplayName(data.contacts[0])} is taught by ${data.contacts[0].professor}${
                data.contacts[0].officeHoursToday.length > 0
                  ? `, with office hours today at ${data.contacts[0].officeHoursToday[0]}`
                  : ''
              }.`
            : `Showing professor contacts for ${data.contacts.length} courses.`,
      };
    }

    case 'queryDriveBackupStatus': {
      const data = result as DriveBackupStatusQueryResult;
      return {
        queryName,
        title: 'Google Drive Backup',
        headline: data.lastBackupAtUtc
          ? `Last backed up ${formatUtcForDisplay(data.lastBackupAtUtc, timeZone)}`
          : 'No Drive backup recorded yet',
        subtitle: `Auto-backup ${data.autoBackupEnabled ? 'ON' : 'OFF'} · ${data.backupCount}/14 stored`,
        rows: [
          {
            label: 'Auto-backup (24h)',
            value: data.autoBackupDue ? 'Due now' : 'Up to date',
            tone: data.autoBackupDue ? 'warning' : 'positive',
          },
          {
            label: 'Include photos',
            value: data.includeWhiteboardImages ? 'Yes' : 'Metadata + text only',
            tone: 'neutral',
          },
        ],
        spokenText: data.lastBackupAtUtc
          ? `Your last Google Drive backup was ${formatUtcForDisplay(data.lastBackupAtUtc, timeZone)} with ${data.backupCount} backups kept.`
          : 'No Google Drive backup has been saved yet.',
      };
    }

    case 'queryUiPrefs': {
      const { prefs } = result as UiPrefsQueryResult;
      return {
        queryName,
        title: 'Appearance & Layout',
        headline: `${prefs.accentPreset} accent · ${prefs.priorityPreset.replace('_', '-')} priority`,
        subtitle: `${prefs.textSize} text · ${prefs.density} density · ${prefs.timeFormat}`,
        rows: [
          { label: 'Default Timetable', value: prefs.defaultTimetableView, tone: 'neutral' },
          {
            label: 'Hidden Today cards',
            value: prefs.hiddenTodayCards.length === 0 ? 'None' : String(prefs.hiddenTodayCards.length),
            tone: 'neutral',
          },
        ],
        spokenText: `Your theme uses the ${prefs.accentPreset} accent, ${prefs.timeFormat} clock, and ${prefs.priorityPreset.replace('_', ' ')} task priority.`,
      };
    }

    case 'queryBillBalances': {
      const data = result as BillBalancesQueryResult;
      return {
        queryName,
        title: 'Bill Splitting Balances',
        headline:
          data.transfers.length === 0
            ? 'All settled up'
            : `${data.transfers.length} transfer${data.transfers.length === 1 ? '' : 's'} to settle`,
        subtitle: `${data.expenseCount} expense${data.expenseCount === 1 ? '' : 's'} · ${data.peopleCount} friend${data.peopleCount === 1 ? '' : 's'}`,
        rows:
          data.transfers.length > 0
            ? data.transfers.slice(0, 6).map((t) => ({
                label: `${t.fromName} → ${t.toName}`,
                value: formatPaiseInr(t.amountPaise),
                tone: t.toPersonId === 'me' ? 'positive' : 'warning',
              }))
            : data.balances.slice(0, 4).map((b) => ({
                label: b.name,
                value: formatPaiseInr(b.netPaise),
                tone: 'neutral',
              })),
        spokenText:
          data.transfers.length === 0
            ? 'All bill splits are settled up.'
            : `${data.transfers[0].fromName} owes ${data.transfers[0].toName} ${formatPaiseInr(data.transfers[0].amountPaise)}.`,
      };
    }

    case 'queryWhiteboardNotes': {
      const data = result as WhiteboardNotesQueryResult;
      return {
        queryName,
        title: 'Whiteboard & Note Photos',
        headline: `${data.notes.length} note${data.notes.length === 1 ? '' : 's'}`,
        subtitle: `Storage ${formatBytesCompact(data.storage.usedBytes)} / ${formatBytesCompact(data.storage.limitBytes)} (${data.storage.percentUsed}%)`,
        rows: data.notes.slice(0, 5).map((n) => ({
          label: n.dateLocal,
          value: n.title,
          sublabel: n.keyPoints[0],
          tone: 'neutral',
        })),
        spokenText:
          data.notes.length === 0
            ? 'No whiteboard notes saved yet.'
            : `You have ${data.notes.length} whiteboard notes using ${data.storage.percentUsed} percent of storage.`,
      };
    }

    case 'queryLectureRecaps': {
      const data = result as LectureRecapsQueryResult;
      return {
        queryName,
        title: 'Lecture Recaps',
        headline: `${data.recaps.length} recap${data.recaps.length === 1 ? '' : 's'}`,
        rows: data.recaps.slice(0, 5).map((r) => ({
          label: r.dateLocal,
          value: r.title,
          sublabel: `${r.summaryBullets.length} points · ${r.examHints.length} exam hint${r.examHints.length === 1 ? '' : 's'}`,
          tone: r.examHints.length > 0 ? 'warning' : 'neutral',
        })),
        spokenText:
          data.recaps.length === 0
            ? 'No lecture recaps saved yet.'
            : `You have ${data.recaps.length} lecture recaps. Latest is ${data.recaps[0].title}.`,
      };
    }
  }
}
