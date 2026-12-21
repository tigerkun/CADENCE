import { Type, type FunctionDeclaration, type Schema } from '@google/genai';
import { ACTION_REGISTRY } from '../actions/registry';
import { QUERY_REGISTRY, type QueryName } from '../actions/queries';
import type { ActionJsonSchema, ActionJsonSchemaProperty, ActionName } from '../actions/types';

export type VoiceActionPolicy = 'safe' | 'confirm' | 'blocked';

/**
 * Explicit voice safety policy for EVERY registered action in ACTION_REGISTRY.
 * Dangerous / destructive / bulk-admin actions are 'blocked' by default.
 * `task.delete` is 'confirm' (requires explicit 1-tap confirmation card).
 */
export const VOICE_ACTION_POLICY: Record<ActionName, VoiceActionPolicy> = {
  // Blocked by default (destructive / admin / settings overrides)
  'profile.update': 'blocked',
  'academicTerm.update': 'blocked',
  'course.save': 'blocked',
  'course.delete': 'blocked',
  'academicEvent.delete': 'blocked',
  'dayOrderOverride.delete': 'blocked',
  'workoutLog.delete': 'blocked',
  'messSchedule.save': 'blocked',
  'gymDay.save': 'blocked',
  'supplements.save': 'blocked',
  'payment.delete': 'blocked',
  'recurringDue.save': 'blocked',
  'recurringDue.delete': 'blocked',
  'habit.delete': 'blocked',
  'sampleData.loadWeek': 'blocked',
  'sampleData.clear': 'blocked',

  // Confirm-level (explicit 1-tap confirmation required before execution)
  'task.delete': 'confirm',

  // Safe & undoable via voice (immediate execution + Undo toast)
  'attendance.setStatus': 'safe',
  'task.save': 'safe',
  'task.markOpened': 'safe',
  'academicEvent.save': 'safe',
  'dayOrderOverride.save': 'safe',
  'workoutLog.save': 'safe',
  'payment.save': 'safe',
  'paymentReview.add': 'safe',
  'paymentReview.approve': 'safe',
  'paymentReview.dismiss': 'safe',
  'dailyMetric.save': 'safe',
  'habit.save': 'safe',
  'habit.toggle': 'safe',
  'habit.setAllForDate': 'safe',
  'email.markOpened': 'safe',
  'calendarEvent.linkCourse': 'safe',
  navigateTo: 'safe',
  setLayer: 'safe',
  startRestTimer: 'safe',
  startFocusTimer: 'safe',
  skipMeal: 'safe',
  logWater: 'safe',
  logProtein: 'safe',
  startWorkout: 'safe',
  logWorkoutSet: 'safe',
  finishWorkout: 'safe',
  acceptEmailItem: 'safe',
  dismissEmailItem: 'safe',
  acceptTransaction: 'safe',
  dismissTransaction: 'safe',

  // S6a (X1–X6): destructive deletes require explicit 1-tap confirmation; mutations are safe & undoable
  'studyBlock.save': 'safe',
  'studyBlock.delete': 'confirm',
  'focusSession.log': 'safe',
  'focusSession.delete': 'confirm',
  'examPrep.save': 'safe',
  'courseGrade.save': 'safe',
  'personalReminder.save': 'safe',
  'personalReminder.complete': 'safe',
  'personalReminder.snooze': 'safe',
  'personalReminder.delete': 'confirm',
  'course.updateContact': 'safe',

  // S6b (X10, Customization Pack, X9, X8, X7)
  'driveBackup.recordMeta': 'blocked',
  'uiPrefs.update': 'safe',
  'uiPrefs.reset': 'confirm',
  'billSplit.savePerson': 'safe',
  'billSplit.saveExpense': 'safe',
  'billSplit.deleteExpense': 'confirm',
  'billSplit.recordSettlement': 'safe',
  'whiteboardNote.save': 'safe',
  'whiteboardNote.delete': 'confirm',
  'lectureRecap.save': 'safe',
  'lectureRecap.delete': 'confirm',
};

export interface VoiceToolDeclaration {
  toolName: string;
  kind: 'query' | 'action';
  registryName: ActionName | QueryName;
  policy: 'readonly' | 'safe' | 'confirm';
  description: string;
  parameters: ActionJsonSchema;
}

/**
 * Deterministic bijection between ActionName/QueryName and Gemini function name
 * (Gemini function names allow [a-zA-Z0-9_-] only — no dots).
 */
export function registryNameToToolName(name: ActionName | QueryName): string {
  return name.replace(/\./g, '_');
}

export type ResolvedVoiceTool =
  | { kind: 'query'; queryName: QueryName; policy: 'readonly' }
  | { kind: 'action'; actionName: ActionName; policy: VoiceActionPolicy }
  | null;

const TOOL_NAME_LOOKUP = new Map<string, ResolvedVoiceTool>();

for (const queryName of Object.keys(QUERY_REGISTRY) as QueryName[]) {
  TOOL_NAME_LOOKUP.set(registryNameToToolName(queryName), {
    kind: 'query',
    queryName,
    policy: 'readonly',
  });
}

for (const actionName of Object.keys(ACTION_REGISTRY) as ActionName[]) {
  const policy = VOICE_ACTION_POLICY[actionName];
  TOOL_NAME_LOOKUP.set(registryNameToToolName(actionName), {
    kind: 'action',
    actionName,
    policy,
  });
  // Also allow raw dot-name lookup in case tests or callers pass ActionName directly
  TOOL_NAME_LOOKUP.set(actionName, {
    kind: 'action',
    actionName,
    policy,
  });
}

export function resolveVoiceTool(toolName: string): ResolvedVoiceTool {
  return TOOL_NAME_LOOKUP.get(toolName) ?? null;
}

export function isVoiceToolAllowed(toolName: string): boolean {
  const resolved = resolveVoiceTool(toolName);
  if (!resolved) return false;
  if (resolved.kind === 'query') return true;
  return resolved.policy !== 'blocked';
}

function cloneEnrichedSchema(
  schema: ActionJsonSchema,
  registryName: ActionName | QueryName
): ActionJsonSchema {
  const properties: Record<string, ActionJsonSchemaProperty> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    let description = prop.description;
    if (key === 'courseId') {
      description = `${description ? `${description} ` : ''}(Pass enrolled courseId or spoken course code/acronym/name for local fuzzy matching.)`;
    } else if (
      (key === 'id' || key === 'taskId') &&
      (registryName === 'task.delete' || registryName === 'task.markOpened')
    ) {
      description = `${description ? `${description} ` : ''}(Pass task id or spoken task title fragment for local fuzzy matching.)`;
    } else if (key === 'habitId') {
      description = `${description ? `${description} ` : ''}(Pass habit id or spoken habit name like "Homework" or "Gym".)`;
    } else if (key === 'dateLocal' || key === 'startDateLocal') {
      description = `${description ? `${description} ` : ''}(YYYY-MM-DD or relative phrase like "today", "tomorrow", "friday".)`;
    }
    properties[key] = { ...prop, ...(description ? { description } : {}) };
  }

  // For flat voice ergonomics on task.save / payment.save / academicEvent.save, keep the registry's
  // exact schema intact and also allow optional top-level confidence hint (stripped before registry validation).
  if (registryName === 'task.save') {
    properties.title = {
      type: 'string',
      description: 'Task title (for creating or updating a task).',
    };
    properties.courseId = {
      type: 'string',
      description: 'Optional courseId or spoken course code/acronym/name (e.g. "DBMS", "CS301").',
    };
    properties.dueDateLocal = {
      type: 'string',
      description: 'Optional due date (YYYY-MM-DD or relative phrase like "tomorrow", "next Tuesday", "Friday").',
    };
    properties.dueTimeLocal = {
      type: 'string',
      description: 'Optional due time in HH:mm 24h format (e.g. "17:00", "23:59").',
    };
    properties.completed = {
      type: 'boolean',
      description: 'Set true to mark an existing task done, false to reopen.',
    };
    properties.taskQuery = {
      type: 'string',
      description: 'When modifying or completing an existing task, the existing task title or ID.',
    };
    properties.effort = {
      type: 'string',
      enum: ['low', 'medium', 'high'],
      description: 'Optional effort level.',
    };
    properties.weightPct = {
      type: 'number',
      description: 'Optional grade weight percentage (0-100).',
    };
  } else if (registryName === 'payment.save') {
    properties.amountInr = {
      type: 'number',
      description: 'Amount in INR (e.g. 120).',
    };
    properties.merchant = {
      type: 'string',
      description: 'Merchant or payee name (e.g. "Campus Canteen").',
    };
    properties.category = {
      type: 'string',
      enum: ['food', 'mess', 'transport', 'books', 'rent', 'subscriptions', 'other'],
      description: 'Expense category.',
    };
    properties.dateLocal = {
      type: 'string',
      description: 'Optional YYYY-MM-DD date (defaults to today).',
    };
    properties.note = {
      type: 'string',
      description: 'Optional short note.',
    };
  } else if (registryName === 'academicEvent.save') {
    properties.title = {
      type: 'string',
      description: 'Academic event title (e.g. "OS Midsem Quiz").',
    };
    properties.type = {
      type: 'string',
      enum: ['holiday', 'exam', 'exam_week', 'academic_milestone', 'campus_event', 'personal'],
      description: 'Event type.',
    };
    properties.startDate = {
      type: 'string',
      description: 'Start date YYYY-MM-DD or relative phrase.',
    };
    properties.endDate = {
      type: 'string',
      description: 'Optional end date YYYY-MM-DD (defaults to startDate).',
    };
    properties.startTimeLocal = {
      type: 'string',
      description: 'Optional HH:mm start time.',
    };
    properties.courseId = {
      type: 'string',
      description: 'Optional courseId or course name/code.',
    };
    properties.room = {
      type: 'string',
      description: 'Optional room/location.',
    };
  } else if (registryName === 'studyBlock.save') {
    properties.title = { type: 'string', description: 'Study block title.' };
    properties.dateLocal = { type: 'string', description: 'Date YYYY-MM-DD or relative.' };
    properties.startLocal = { type: 'string', description: 'HH:mm start.' };
    properties.endLocal = { type: 'string', description: 'HH:mm end.' };
    properties.courseId = { type: 'string', description: 'Optional course.' };
  } else if (registryName === 'focusSession.log') {
    properties.title = { type: 'string', description: 'Task or subject studied.' };
    properties.actualMinutes = { type: 'integer', description: 'Actual minutes studied.' };
    properties.courseId = { type: 'string', description: 'Optional course.' };
    properties.mode = { type: 'string', enum: ['pomodoro_25_5', 'deep_50_10', 'custom'] };
  } else if (registryName === 'examPrep.save') {
    properties.examQuery = { type: 'string', description: 'Exam title or ID.' };
    properties.addTopicTitle = { type: 'string', description: 'Topic to add.' };
    properties.toggleTopicTitle = { type: 'string', description: 'Topic to mark done.' };
    properties.confidence = { type: 'string', enum: ['low', 'medium', 'high'] };
  } else if (registryName === 'courseGrade.save') {
    properties.courseId = { type: 'string', description: 'Course code/name/ID.' };
    properties.componentName = { type: 'string', description: 'Component e.g. Midsem.' };
    properties.score = { type: 'number', description: 'Score earned.' };
    properties.maxScore = { type: 'number', description: 'Max score (default 100).' };
    properties.weightPct = { type: 'number', description: 'Weight % (0..100).' };
  } else if (registryName === 'personalReminder.save') {
    properties.title = { type: 'string', description: 'Reminder title.' };
    properties.timeLocal = { type: 'string', description: 'HH:mm time.' };
    properties.recurrence = {
      type: 'string',
      enum: ['daily', 'weekdays', 'specific_weekdays', 'every_n_days', 'monthly_day'],
    };
    properties.nextDueDateLocal = { type: 'string', description: 'Start date YYYY-MM-DD or relative.' };
    properties.dayOfMonth = { type: 'integer', description: 'Day 1..31 for monthly_day.' };
    properties.intervalDays = { type: 'integer', description: 'Days interval for every_n_days.' };
  } else if (registryName === 'uiPrefs.update') {
    properties.accentPreset = { type: 'string', enum: ['blue', 'emerald', 'violet', 'amber', 'rose'] };
    properties.textSize = { type: 'string', enum: ['small', 'normal', 'large'] };
    properties.density = { type: 'string', enum: ['compact', 'comfortable'] };
    properties.timeFormat = { type: 'string', enum: ['12h', '24h'] };
    properties.priorityPreset = { type: 'string', enum: ['balanced', 'deadline_heavy', 'grade_heavy'] };
    properties.defaultTimetableView = { type: 'string', enum: ['week', 'month', 'semester'] };
  } else if (registryName === 'billSplit.savePerson') {
    properties.name = { type: 'string', description: 'Friend name.' };
    properties.upiId = { type: 'string', description: 'Optional UPI ID.' };
  } else if (registryName === 'billSplit.saveExpense') {
    properties.title = { type: 'string', description: 'Expense title.' };
    properties.amountInr = { type: 'number', description: 'Total INR.' };
    properties.paidBy = { type: 'string', description: 'Payer name or "me".' };
    properties.participants = { type: 'string', description: 'Comma-separated names.' };
    properties.splitMode = { type: 'string', enum: ['equal', 'exact', 'percentage', 'shares'] };
  } else if (registryName === 'billSplit.recordSettlement') {
    properties.fromPerson = { type: 'string', description: 'Who paid.' };
    properties.toPerson = { type: 'string', description: 'Who received.' };
    properties.amountInr = { type: 'number', description: 'Amount in INR.' };
  } else if (registryName === 'whiteboardNote.save') {
    properties.title = { type: 'string', description: 'Note title.' };
    properties.extractedText = { type: 'string', description: 'Note text.' };
    properties.courseId = { type: 'string', description: 'Optional course.' };
  } else if (registryName === 'lectureRecap.save') {
    properties.title = { type: 'string', description: 'Lecture title.' };
    properties.summaryText = { type: 'string', description: 'Summary text.' };
    properties.courseId = { type: 'string', description: 'Optional course.' };
  }

  const flatVoiceAction =
    registryName === 'task.save' ||
    registryName === 'payment.save' ||
    registryName === 'academicEvent.save' ||
    registryName === 'studyBlock.save' ||
    registryName === 'focusSession.log' ||
    registryName === 'examPrep.save' ||
    registryName === 'courseGrade.save' ||
    registryName === 'personalReminder.save' ||
    registryName === 'uiPrefs.update' ||
    registryName === 'billSplit.savePerson' ||
    registryName === 'billSplit.saveExpense' ||
    registryName === 'billSplit.recordSettlement' ||
    registryName === 'whiteboardNote.save' ||
    registryName === 'lectureRecap.save';

  return {
    type: 'object',
    properties,
    required: flatVoiceAction
      ? undefined
      : schema.required
        ? [...schema.required]
        : undefined,
  };
}

/**
 * Generates ALL voice-allowed function declarations directly from ACTION_REGISTRY and QUERY_REGISTRY.
 * Single source of truth: adding or editing an action/query in the registries automatically
 * reflects here, and blocked actions are excluded by construction.
 */
export function generateVoiceToolDeclarations(): VoiceToolDeclaration[] {
  const declarations: VoiceToolDeclaration[] = [];

  for (const query of Object.values(QUERY_REGISTRY)) {
    declarations.push({
      toolName: registryNameToToolName(query.name),
      kind: 'query',
      registryName: query.name,
      policy: 'readonly',
      description: `[Read-only] ${query.description}`,
      parameters: cloneEnrichedSchema(query.jsonSchema, query.name),
    });
  }

  for (const action of Object.values(ACTION_REGISTRY)) {
    const policy = VOICE_ACTION_POLICY[action.name];
    if (policy === 'blocked') continue;
    const prefix = policy === 'confirm' ? '[Confirm required] ' : '';
    declarations.push({
      toolName: registryNameToToolName(action.name),
      kind: 'action',
      registryName: action.name,
      policy,
      description: `${prefix}${action.description}`,
      parameters: cloneEnrichedSchema(action.schema.jsonSchema, action.name),
    });
  }

  return declarations;
}

function mapPropertyTypeToGemini(type: ActionJsonSchemaProperty['type']): Type {
  switch (type) {
    case 'string':
      return Type.STRING;
    case 'number':
      return Type.NUMBER;
    case 'integer':
      return Type.INTEGER;
    case 'boolean':
      return Type.BOOLEAN;
    case 'array':
      return Type.ARRAY;
    case 'object':
    default:
      return Type.OBJECT;
  }
}

/**
 * Converts registry-generated voice declarations directly into `@google/genai` `FunctionDeclaration[]`
 * for server-side Gemini function calling.
 */
export function generateGeminiFunctionDeclarations(): FunctionDeclaration[] {
  return generateVoiceToolDeclarations().map((decl) => {
    const properties: Record<string, Schema> = {};
    for (const [key, prop] of Object.entries(decl.parameters.properties)) {
      const schemaProp: Schema = {
        type: mapPropertyTypeToGemini(prop.type),
        ...(prop.description ? { description: prop.description } : {}),
        ...(prop.enum ? { enum: prop.enum } : {}),
        ...(prop.nullable ? { nullable: true } : {}),
      };
      properties[key] = schemaProp;
    }

    return {
      name: decl.toolName,
      description: decl.description,
      parameters: {
        type: Type.OBJECT,
        properties,
        ...(decl.parameters.required && decl.parameters.required.length > 0
          ? { required: decl.parameters.required }
          : {}),
      },
    };
  });
}

export function listVoiceAllowedToolNames(): string[] {
  return generateVoiceToolDeclarations().map((d) => d.toolName);
}

export function listVoiceBlockedActionNames(): ActionName[] {
  return (Object.keys(ACTION_REGISTRY) as ActionName[]).filter(
    (name) => VOICE_ACTION_POLICY[name] === 'blocked'
  );
}
