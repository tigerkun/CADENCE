import { Type, type FunctionDeclaration } from '@google/genai';
import {
  generateGeminiFunctionDeclarations,
  generateVoiceToolDeclarations,
  registryNameToToolName,
  type VoiceToolDeclaration,
} from './declarations';

export const ALWAYS_ON_VOICE_TOOLS = [
  'navigateTo',
  'queryTodaySchedule',
  'queryPendingTasks',
  'queryNextClass',
  'undo',
] as const;

export const MIN_ROUTED_TOOLS = 8;
export const MAX_ROUTED_TOOLS = 15;
export const TARGET_MAX_DECLARATION_TOKENS = 1500;

export const UNDO_GEMINI_DECLARATION: FunctionDeclaration = {
  name: 'undo',
  description: 'Undo the most recent Cadence action.',
  parameters: {
    type: Type.OBJECT,
    properties: {},
  },
};

export interface VoiceRouteEntities {
  courseCodes?: string[];
  friendNames?: string[];
  habitNames?: string[];
}

export interface VoiceRouteInput {
  utterance: string;
  activeScreen?: string;
  entities?: VoiceRouteEntities;
  minTools?: number;
  maxTools?: number;
}

export interface VoiceRouteResult {
  toolNames: string[];
  declarations: VoiceToolDeclaration[];
  geminiDeclarations: FunctionDeclaration[];
  matchedDomains: string[];
  estimatedTokens: number;
  fullSetToolCount: number;
  fullSetEstimatedTokens: number;
}

interface DomainRule {
  id: string;
  screens: string[];
  keywords: RegExp;
  tools: string[];
}

/**
 * Deterministic keyword + screen + entity domain routing table.
 * Each domain maps to its tightest set of voice-allowed tool names (registryNameToToolName form).
 */
const DOMAIN_RULES: DomainRule[] = [
  {
    id: 'tasks',
    screens: ['tasks'],
    keywords:
      /\b(task|tasks|homework|hw|assignment|assignments|quiz|lab|submit|due|deadline|deadlines|problem set|ps\d|mark done|complete|finish|delete task|remove task|reopen)\b/i,
    tools: ['task_save', 'task_delete', 'task_markOpened', 'queryUpcomingDeadlines', 'queryLocalSearch'],
  },
  {
    id: 'schedule_calendar',
    screens: ['today', 'timetable', 'calendar'],
    keywords:
      /\b(schedule|timetable|calendar|class|classes|lecture|slot|free|busy|workload|holiday|event|exam week|day order|override|layer|hide|show)\b/i,
    tools: [
      'academicEvent_save',
      'dayOrderOverride_save',
      'setLayer',
      'calendarEvent_linkCourse',
      'queryFreeSlots',
      'queryWeekWorkload',
    ],
  },
  {
    id: 'attendance',
    screens: ['timetable', 'today'],
    keywords:
      /\b(attend|attendance|bunk|skip class|skipped|absent|present|cancelled|canceled|75%|safe to skip|risk)\b/i,
    tools: ['attendance_setStatus', 'queryAttendanceSummary', 'queryCourseAttendanceRisk'],
  },
  {
    id: 'gym_workout',
    screens: ['gym_mess', 'gym'],
    keywords:
      /\b(gym|workout|workouts|push|pull|legs|bench|squat|deadlift|curl|press|row|reps|sets|kg|lb|lbs|rest timer|rest|protein|exercise|lift|pr)\b/i,
    tools: [
      'queryTodayWorkout',
      'queryWorkoutSummary',
      'startWorkout',
      'logWorkoutSet',
      'startRestTimer',
      'finishWorkout',
      'workoutLog_save',
      'logProtein',
    ],
  },
  {
    id: 'mess_food',
    screens: ['gym_mess', 'mess'],
    keywords:
      /\b(mess|meal|meals|breakfast|lunch|dinner|snacks|food|menu|eating|eat|skip meal|skip lunch|skip dinner|skip breakfast|canteen|water|hydrat)\b/i,
    tools: ['queryMealsToday', 'skipMeal', 'logWater', 'logProtein'],
  },
  {
    id: 'payments_budget',
    screens: ['life', 'payments'],
    keywords:
      /\b(spend|spent|spending|expense|expenses|paid|pay|payment|payments|upi|rupee|rupees|inr|rs\.?|₹|budget|over budget|transaction|transactions|bank|alert|merchant)\b/i,
    tools: [
      'payment_save',
      'querySpendingSummary',
      'queryBudgetStatus',
      'acceptTransaction',
      'dismissTransaction',
      'paymentReview_add',
    ],
  },
  {
    id: 'bill_splits',
    screens: ['life', 'payments'],
    keywords:
      /\b(split|splits|owe|owes|owed|settle|settled|settlement|splitwise|friend|friends|share bill|shared bill|who owes)\b/i,
    tools: [
      'queryBillBalances',
      'billSplit_savePerson',
      'billSplit_saveExpense',
      'billSplit_recordSettlement',
      'billSplit_deleteExpense',
    ],
  },
  {
    id: 'habits_health',
    screens: ['life', 'habits', 'health'],
    keywords:
      /\b(habit|habits|streak|water|liters|litres|ml|protein|sleep|steps|weight|metric|metrics|health|recovery|check in|check-in)\b/i,
    tools: [
      'queryDailyHabitsStatus',
      'habit_toggle',
      'habit_save',
      'habit_setAllForDate',
      'logWater',
      'logProtein',
      'dailyMetric_save',
    ],
  },
  {
    id: 'email_digest',
    screens: ['life', 'email'],
    keywords: /\b(email|emails|mail|gmail|inbox|digest|unread|professor email|notice|accept email|dismiss email)\b/i,
    tools: ['queryNewEmails', 'acceptEmailItem', 'dismissEmailItem', 'email_markOpened'],
  },
  {
    id: 'study_focus',
    screens: ['today', 'tasks'],
    keywords:
      /\b(plan my day|plan my week|study plan|study block|study blocks|focus|pomodoro|deep work|timer|session|sessions|minutes studied|study time)\b/i,
    tools: [
      'queryStudyPlan',
      'studyBlock_save',
      'studyBlock_delete',
      'startFocusTimer',
      'focusSession_log',
      'focusSession_delete',
      'queryFocusSummary',
    ],
  },
  {
    id: 'exam_prep',
    screens: ['timetable', 'tasks'],
    keywords: /\b(exam|exams|midsem|endsem|final|syllabus|revision|topic|topics|prep|confidence|weak topic)\b/i,
    tools: ['queryExamPrepStatus', 'examPrep_save', 'academicEvent_save', 'queryUpcomingDeadlines'],
  },
  {
    id: 'grades',
    screens: ['timetable', 'life'],
    keywords: /\b(grade|grades|gpa|cgpa|sgpa|score|marks|weight|what do i need|standing|midterm score|percentage)\b/i,
    tools: ['queryGradeStanding', 'courseGrade_save'],
  },
  {
    id: 'personal_reminders',
    screens: ['life', 'today'],
    keywords:
      /\b(remind|reminder|reminders|recurring|every day|every week|monthly|snooze|laundry|rent|medicine|vitamins|bills)\b/i,
    tools: [
      'queryPersonalReminders',
      'personalReminder_save',
      'personalReminder_complete',
      'personalReminder_snooze',
      'personalReminder_delete',
    ],
  },
  {
    id: 'contacts',
    screens: ['timetable', 'today'],
    keywords: /\b(professor|prof|teacher|instructor|ta|office hours|email prof|contact|room|cabin|phone)\b/i,
    tools: ['queryCourseContact', 'course_updateContact'],
  },
  {
    id: 'ui_prefs',
    screens: ['life', 'settings'],
    keywords:
      /\b(theme|accent|color|colour|compact|comfortable|density|font|text size|12h|24h|time format|priority preset|grade heavy|deadline heavy|balanced|reset preferences|customize|customise|settings)\b/i,
    tools: ['queryUiPrefs', 'uiPrefs_update', 'uiPrefs_reset'],
  },
  {
    id: 'drive_backup',
    screens: ['life', 'settings'],
    keywords: /\b(backup|backups|drive|restore|export|sync backup|last backup)\b/i,
    tools: ['queryDriveBackupStatus'],
  },
  {
    id: 'whiteboard_lecture',
    screens: ['tasks'],
    keywords:
      /\b(whiteboard|board photo|note photo|notes photo|lecture recap|recap|recording|transcript|lecture notes|key terms)\b/i,
    tools: [
      'queryWhiteboardNotes',
      'whiteboardNote_save',
      'whiteboardNote_delete',
      'queryLectureRecaps',
      'lectureRecap_save',
      'lectureRecap_delete',
    ],
  },
];

let cachedFullVoiceDecls: VoiceToolDeclaration[] | null = null;
let cachedFullGeminiDecls: FunctionDeclaration[] | null = null;
let cachedVoiceDeclByTool: Map<string, VoiceToolDeclaration> | null = null;
let cachedGeminiDeclByTool: Map<string, FunctionDeclaration> | null = null;

function ensureCaches() {
  if (!cachedFullVoiceDecls) {
    cachedFullVoiceDecls = generateVoiceToolDeclarations();
    cachedFullGeminiDecls = generateGeminiFunctionDeclarations();
    cachedVoiceDeclByTool = new Map(cachedFullVoiceDecls.map((d) => [d.toolName, d]));
    cachedGeminiDeclByTool = new Map(
      cachedFullGeminiDecls
        .filter((d): d is FunctionDeclaration & { name: string } => Boolean(d.name))
        .map((d) => [d.name, d])
    );
  }
  return {
    fullVoiceDecls: cachedFullVoiceDecls,
    fullGeminiDecls: cachedFullGeminiDecls!,
    voiceByTool: cachedVoiceDeclByTool!,
    geminiByTool: cachedGeminiDeclByTool!,
  };
}

/**
 * Deterministic token estimator (~4 chars per token on compact JSON schemas).
 */
export function estimateDeclarationTokens(decls: unknown[]): number {
  return Math.ceil(JSON.stringify(decls).length / 4);
}

/**
 * Compacts a Gemini FunctionDeclaration description when building a subset so routed calls
 * consistently stay well below the 1,500-token target while keeping parameter names & enums intact.
 */
function compactGeminiDeclaration(decl: FunctionDeclaration): FunctionDeclaration {
  const shortDesc = decl.description
    ? decl.description.length > 96
      ? `${decl.description.slice(0, 93)}...`
      : decl.description
    : undefined;
  const props = decl.parameters?.properties;
  if (!props) {
    return { ...decl, ...(shortDesc ? { description: shortDesc } : {}) };
  }
  const compactProps: Record<string, (typeof props)[string]> = {};
  for (const [k, v] of Object.entries(props)) {
    compactProps[k] = {
      ...v,
      ...(v.description && v.description.length > 48
        ? { description: v.description.slice(0, 48) }
        : {}),
    };
  }
  return {
    ...decl,
    ...(shortDesc ? { description: shortDesc } : {}),
    parameters: {
      ...decl.parameters,
      properties: compactProps,
    },
  };
}

/**
 * Local, deterministic intent router that selects 8-15 relevant tools per utterance
 * based on transcript/typed text, matched entities, and the current active screen.
 */
export function selectVoiceToolSubset(input: VoiceRouteInput): VoiceRouteResult {
  const { fullVoiceDecls, fullGeminiDecls, voiceByTool, geminiByTool } = ensureCaches();
  const minTools = Math.max(ALWAYS_ON_VOICE_TOOLS.length, input.minTools ?? MIN_ROUTED_TOOLS);
  const maxTools = Math.max(minTools, Math.min(MAX_ROUTED_TOOLS, input.maxTools ?? MAX_ROUTED_TOOLS));

  const utterance = (input.utterance || '').trim();
  const lower = utterance.toLowerCase();
  const screen = (input.activeScreen || '').toLowerCase();

  const domainScores = new Map<string, number>();

  for (const rule of DOMAIN_RULES) {
    let score = 0;
    const matches = utterance.match(new RegExp(rule.keywords.source, 'gi'));
    if (matches && matches.length > 0) {
      score += 10 + matches.length * 4;
    }
    if (screen && rule.screens.includes(screen)) {
      score += 3;
    }
    if (score > 0) {
      domainScores.set(rule.id, score);
    }
  }

  // Entity-based boosts (course codes, friend names, habit names)
  if (input.entities?.courseCodes?.some((c) => c && lower.includes(c.toLowerCase()))) {
    domainScores.set('tasks', (domainScores.get('tasks') ?? 0) + 5);
    domainScores.set('attendance', (domainScores.get('attendance') ?? 0) + 4);
    domainScores.set('grades', (domainScores.get('grades') ?? 0) + 2);
  }
  if (input.entities?.friendNames?.some((f) => f && lower.includes(f.toLowerCase()))) {
    domainScores.set('bill_splits', (domainScores.get('bill_splits') ?? 0) + 12);
  }
  if (input.entities?.habitNames?.some((h) => h && lower.includes(h.toLowerCase()))) {
    domainScores.set('habits_health', (domainScores.get('habits_health') ?? 0) + 8);
  }

  const rankedDomains = [...domainScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);

  const selected = new Set<string>(ALWAYS_ON_VOICE_TOOLS);
  const matchedDomains: string[] = [];

  for (const domainId of rankedDomains) {
    const rule = DOMAIN_RULES.find((r) => r.id === domainId);
    if (!rule) continue;
    const beforeSize = selected.size;
    for (const rawTool of rule.tools) {
      if (selected.size >= maxTools) break;
      const normalized = registryNameToToolName(rawTool as Parameters<typeof registryNameToToolName>[0]);
      if (voiceByTool.has(normalized) || normalized === 'undo') {
        selected.add(normalized);
      }
    }
    if (selected.size > beforeSize) {
      matchedDomains.push(domainId);
    }
    if (selected.size >= maxTools) break;
  }

  // Pad up to minTools (8) with high-utility general tools so short/ambiguous utterances still have core coverage
  const fallbackFill = [
    'task_save',
    'queryUpcomingDeadlines',
    'queryLocalSearch',
    'payment_save',
    'habit_toggle',
    'queryMealsToday',
    'queryTodayWorkout',
    'personalReminder_save',
  ];
  for (const tool of fallbackFill) {
    if (selected.size >= minTools) break;
    if (voiceByTool.has(tool)) {
      selected.add(tool);
    }
  }

  const toolNames = [...selected].slice(0, maxTools);
  const declarations: VoiceToolDeclaration[] = [];
  const geminiDeclarations: FunctionDeclaration[] = [];

  for (const name of toolNames) {
    if (name === 'undo') {
      geminiDeclarations.push(UNDO_GEMINI_DECLARATION);
      continue;
    }
    const vDecl = voiceByTool.get(name);
    const gDecl = geminiByTool.get(name);
    if (vDecl) declarations.push(vDecl);
    if (gDecl) geminiDeclarations.push(compactGeminiDeclaration(gDecl));
  }

  // Enforce strict <= TARGET_MAX_DECLARATION_TOKENS by trimming lowest-priority non-always-on tools if needed
  const alwaysOnSet = new Set<string>(ALWAYS_ON_VOICE_TOOLS);
  while (
    geminiDeclarations.length > minTools &&
    estimateDeclarationTokens(geminiDeclarations) > TARGET_MAX_DECLARATION_TOKENS
  ) {
    let removedIdx = -1;
    for (let i = geminiDeclarations.length - 1; i >= 0; i--) {
      const n = geminiDeclarations[i].name || '';
      if (!alwaysOnSet.has(n)) {
        removedIdx = i;
        break;
      }
    }
    if (removedIdx === -1) break;
    const [removed] = geminiDeclarations.splice(removedIdx, 1);
    const removedName = removed.name || '';
    const vIdx = declarations.findIndex((d) => d.toolName === removedName);
    if (vIdx !== -1) declarations.splice(vIdx, 1);
    const tIdx = toolNames.indexOf(removedName);
    if (tIdx !== -1) toolNames.splice(tIdx, 1);
  }

  return {
    toolNames,
    declarations,
    geminiDeclarations,
    matchedDomains,
    estimatedTokens: estimateDeclarationTokens(geminiDeclarations),
    fullSetToolCount: fullVoiceDecls.length,
    fullSetEstimatedTokens: estimateDeclarationTokens(fullGeminiDecls),
  };
}

export interface ModelToolCallResponse {
  toolCalls: Array<{ name: string; args?: Record<string, unknown> }>;
  confidence?: number;
  missingTool?: boolean;
  textReply?: string;
}

export interface VoiceFallbackExecutionResult {
  response: ModelToolCallResponse;
  usedFallbackFullSet: boolean;
  attempts: number;
  initialRoute: VoiceRouteResult;
  finalDeclarationTokens: number;
}

/**
 * Runs a model call using ONLY the routed 8-15 declarations first.
 * If the response indicates a missing tool, an unknown tool outside the subset,
 * no tool calls on an actionable utterance, or low confidence (< 0.65),
 * retries ONCE with the full 79-tool declaration set.
 */
export async function runVoiceIntentWithFallback(
  input: VoiceRouteInput,
  invokeModel: (declarations: FunctionDeclaration[], attempt: 1 | 2) => Promise<ModelToolCallResponse>
): Promise<VoiceFallbackExecutionResult> {
  const route = selectVoiceToolSubset(input);
  const first = await invokeModel(route.geminiDeclarations, 1);

  const subsetNames = new Set(route.toolNames);
  const hasUnknownTool = first.toolCalls.some((c) => !subsetNames.has(c.name));
  const isLowConfidence = typeof first.confidence === 'number' && first.confidence < 0.65;
  const noToolsForUtterance =
    first.toolCalls.length === 0 && input.utterance.trim().length > 0 && !first.textReply;
  const needsFallback = Boolean(first.missingTool || hasUnknownTool || isLowConfidence || noToolsForUtterance);

  if (!needsFallback) {
    return {
      response: first,
      usedFallbackFullSet: false,
      attempts: 1,
      initialRoute: route,
      finalDeclarationTokens: route.estimatedTokens,
    };
  }

  const fullDecls = [...generateGeminiFunctionDeclarations(), UNDO_GEMINI_DECLARATION];
  const second = await invokeModel(fullDecls, 2);
  return {
    response: second,
    usedFallbackFullSet: true,
    attempts: 2,
    initialRoute: route,
    finalDeclarationTokens: estimateDeclarationTokens(fullDecls),
  };
}

export interface VoiceLatencyStats {
  count: number;
  p50Ms: number | null;
  p95Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
}

/**
 * Computes local voice request latency percentiles (p50 / p95 / min / max)
 * from recorded CommandHistoryEntry latencyMs samples.
 */
export function computeVoiceLatencyStats(
  entries: ReadonlyArray<{ latencyMs?: number }>
): VoiceLatencyStats {
  const samples = entries
    .map((e) => e.latencyMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  if (samples.length === 0) {
    return { count: 0, p50Ms: null, p95Ms: null, minMs: null, maxMs: null };
  }

  const percentile = (p: number): number => {
    const idx = Math.min(samples.length - 1, Math.max(0, Math.ceil((p / 100) * samples.length) - 1));
    return Math.round(samples[idx]);
  };

  return {
    count: samples.length,
    p50Ms: percentile(50),
    p95Ms: percentile(95),
    minMs: Math.round(samples[0]),
    maxMs: Math.round(samples[samples.length - 1]),
  };
}

