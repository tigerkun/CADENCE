import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ACTION_REGISTRY } from '../../actions/registry';
import { QUERY_REGISTRY } from '../../actions/queries';
import { VOICE_ACTION_POLICY, generateVoiceToolDeclarations } from '../../voice/declarations';
import {
  ALWAYS_ON_VOICE_TOOLS,
  MAX_ROUTED_TOOLS,
  MIN_ROUTED_TOOLS,
  TARGET_MAX_DECLARATION_TOKENS,
  runVoiceIntentWithFallback,
  selectVoiceToolSubset,
} from '../../voice/intentRouter';

describe('S7 Pre-Fixes (P1 Voice Tool Subsetting & P2 Voice Exposure Arithmetic)', () => {
  it('P2: exact voice exposure arithmetic (69 actions = 52 exposed + 17 blocked; + 27 queries = 79 tools)', () => {
    const actionNames = Object.keys(ACTION_REGISTRY);
    const queryNames = Object.keys(QUERY_REGISTRY);
    const blocked = actionNames.filter(
      (n) => VOICE_ACTION_POLICY[n as keyof typeof VOICE_ACTION_POLICY] === 'blocked'
    );
    const exposedActions = actionNames.filter(
      (n) => VOICE_ACTION_POLICY[n as keyof typeof VOICE_ACTION_POLICY] !== 'blocked'
    );
    const decls = generateVoiceToolDeclarations();

    assert.equal(actionNames.length, 69);
    assert.equal(blocked.length, 17);
    assert.equal(exposedActions.length, 52);
    assert.equal(queryNames.length, 27);
    assert.equal(exposedActions.length + queryNames.length, 79);
    assert.equal(decls.length, 79);
  });

  const FIXTURE_CASES: Array<{
    category: string;
    utterance: string;
    activeScreen?: string;
    entities?: { courseCodes?: string[]; friendNames?: string[]; habitNames?: string[] };
    mustInclude: string[];
  }> = [
    {
      category: 'tasks',
      utterance: 'Add CS301 Dynamic Programming homework due Friday 5pm',
      activeScreen: 'tasks',
      entities: { courseCodes: ['CS301'] },
      mustInclude: ['task_save', 'queryUpcomingDeadlines'],
    },
    {
      category: 'attendance',
      utterance: 'Can I skip DBMS class tomorrow without dropping below 75% attendance?',
      activeScreen: 'timetable',
      mustInclude: ['queryCourseAttendanceRisk', 'queryAttendanceSummary', 'attendance_setStatus'],
    },
    {
      category: 'gym_workout',
      utterance: 'Start push workout and log bench press 8 reps at 60 kg with 90s rest timer',
      activeScreen: 'gym_mess',
      mustInclude: ['startWorkout', 'logWorkoutSet', 'startRestTimer', 'queryTodayWorkout'],
    },
    {
      category: 'mess_food',
      utterance: 'What is for dinner in the mess today and skip lunch',
      activeScreen: 'gym_mess',
      mustInclude: ['queryMealsToday', 'skipMeal'],
    },
    {
      category: 'payments_budget',
      utterance: 'I spent 240 rupees at Campus Canteen via UPI, am I over budget?',
      activeScreen: 'payments',
      mustInclude: ['payment_save', 'queryBudgetStatus', 'querySpendingSummary'],
    },
    {
      category: 'bill_splits',
      utterance: 'Split 450 dinner with Aarav equally and check who owes me',
      activeScreen: 'payments',
      entities: { friendNames: ['Aarav'] },
      mustInclude: ['billSplit_saveExpense', 'queryBillBalances'],
    },
    {
      category: 'habits_health',
      utterance: 'Log 500 ml water and mark my Homework habit done today',
      activeScreen: 'habits',
      entities: { habitNames: ['Homework'] },
      mustInclude: ['logWater', 'habit_toggle', 'queryDailyHabitsStatus'],
    },
    {
      category: 'email_digest',
      utterance: 'Any new unread emails in my inbox digest?',
      activeScreen: 'life',
      mustInclude: ['queryNewEmails', 'acceptEmailItem'],
    },
    {
      category: 'study_focus',
      utterance: 'Plan my day and start a 25 minute focus pomodoro session',
      activeScreen: 'today',
      mustInclude: ['queryStudyPlan', 'startFocusTimer', 'focusSession_log'],
    },
    {
      category: 'exam_prep',
      utterance: 'Show my OS midsem exam prep topics and revision status',
      activeScreen: 'timetable',
      mustInclude: ['queryExamPrepStatus', 'examPrep_save'],
    },
    {
      category: 'grades',
      utterance: 'What grade do I need on the final exam to keep my CGPA?',
      activeScreen: 'timetable',
      mustInclude: ['queryGradeStanding', 'courseGrade_save'],
    },
    {
      category: 'personal_reminders',
      utterance: 'Remind me every Sunday to do laundry and snooze rent reminder',
      activeScreen: 'life',
      mustInclude: ['personalReminder_save', 'personalReminder_snooze', 'queryPersonalReminders'],
    },
    {
      category: 'contacts',
      utterance: 'When are Professor Mehta office hours and room number?',
      activeScreen: 'timetable',
      mustInclude: ['queryCourseContact', 'course_updateContact'],
    },
    {
      category: 'ui_prefs',
      utterance: 'Switch accent theme to emerald and priority preset to grade heavy',
      activeScreen: 'settings',
      mustInclude: ['uiPrefs_update', 'queryUiPrefs'],
    },
    {
      category: 'drive_backup',
      utterance: 'When was my last Google Drive backup?',
      activeScreen: 'settings',
      mustInclude: ['queryDriveBackupStatus'],
    },
    {
      category: 'whiteboard_lecture',
      utterance: 'Show my saved whiteboard photos and lecture recap notes',
      activeScreen: 'tasks',
      mustInclude: ['queryWhiteboardNotes', 'queryLectureRecaps'],
    },
  ];

  it('P1: routes 8-15 relevant tools <= 1,500 tokens with always-on set across all 16 fixture categories', () => {
    for (const tc of FIXTURE_CASES) {
      const route = selectVoiceToolSubset({
        utterance: tc.utterance,
        activeScreen: tc.activeScreen,
        entities: tc.entities,
      });

      assert.ok(
        route.toolNames.length >= MIN_ROUTED_TOOLS && route.toolNames.length <= MAX_ROUTED_TOOLS,
        `[${tc.category}] expected ${MIN_ROUTED_TOOLS}-${MAX_ROUTED_TOOLS} tools, got ${route.toolNames.length}`
      );
      assert.ok(
        route.estimatedTokens <= TARGET_MAX_DECLARATION_TOKENS,
        `[${tc.category}] expected <= ${TARGET_MAX_DECLARATION_TOKENS} tokens, got ${route.estimatedTokens}`
      );
      assert.ok(
        route.estimatedTokens < route.fullSetEstimatedTokens / 4,
        `[${tc.category}] expected substantial token reduction vs full set (${route.estimatedTokens} vs ${route.fullSetEstimatedTokens})`
      );

      for (const core of ALWAYS_ON_VOICE_TOOLS) {
        assert.ok(
          route.toolNames.includes(core),
          `[${tc.category}] missing always-on tool: ${core}`
        );
      }
      for (const reqTool of tc.mustInclude) {
        assert.ok(
          route.toolNames.includes(reqTool),
          `[${tc.category}] missing domain tool "${reqTool}" in [${route.toolNames.join(', ')}]`
        );
      }
    }
  });

  it('P1: executes in 1 attempt when subset suffices, and retries once with full set on missing tool or low confidence', async () => {
    const normal = await runVoiceIntentWithFallback(
      { utterance: 'What is for dinner in the mess?', activeScreen: 'gym_mess' },
      async (decls, attempt) => {
        assert.equal(attempt, 1);
        assert.ok(decls.length <= MAX_ROUTED_TOOLS);
        return { toolCalls: [{ name: 'queryMealsToday', args: {} }], confidence: 0.94 };
      }
    );
    assert.equal(normal.attempts, 1);
    assert.equal(normal.usedFallbackFullSet, false);
    assert.ok(normal.finalDeclarationTokens <= TARGET_MAX_DECLARATION_TOKENS);

    const seenCounts: number[] = [];
    const retried = await runVoiceIntentWithFallback(
      { utterance: 'Do that unusual cross-screen thing', activeScreen: 'today' },
      async (decls, attempt) => {
        seenCounts.push(decls.length);
        if (attempt === 1) {
          return { toolCalls: [], missingTool: true, confidence: 0.35 };
        }
        return { toolCalls: [{ name: 'queryGradeStanding', args: {} }], confidence: 0.9 };
      }
    );
    assert.equal(retried.attempts, 2);
    assert.equal(retried.usedFallbackFullSet, true);
    assert.ok(seenCounts[0] <= MAX_ROUTED_TOOLS);
    assert.equal(seenCounts[1], 80); // 79 registry voice tools + undo
  });
});
