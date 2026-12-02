import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import {
  BENCHMARK_COURSES,
  BENCHMARK_LOCAL_NOW_LABEL,
  BENCHMARK_REFERENCE_NOW_ISO,
  BENCHMARK_TIMEZONE,
  VOICE_BENCHMARK_FIXTURES,
  scoreVoiceBenchmarkFixture,
  type FixtureScore,
} from '../src/lib/voiceBenchmarkFixtures';
import {
  VOICE_TASK_RESPONSE_SCHEMA,
  VoiceTaskResponseSchema,
  buildVoiceTaskPrompt,
} from '../src/lib/voiceExtraction';

const MODELS_TO_COMPARE = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] as const;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

async function runDryRun() {
  console.log(
    `[dry-run] Loaded ${VOICE_BENCHMARK_FIXTURES.length} homework fixtures across ${BENCHMARK_COURSES.length} courses.`
  );
  console.log(`[dry-run] Reference clock: ${BENCHMARK_LOCAL_NOW_LABEL} (${BENCHMARK_TIMEZONE})`);
  console.log(`[dry-run] Models configured for live run: ${MODELS_TO_COMPARE.join(', ')}`);
  console.log('[dry-run] Set GEMINI_API_KEY and run `npm run benchmark:voice-models` to execute live comparison.');
}

async function runLiveBenchmark() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    console.error('Error: GEMINI_API_KEY is not set in the environment.');
    console.error('Set GEMINI_API_KEY (or pass --dry-run to validate fixtures locally) and re-run.');
    process.exitCode = 1;
    return;
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const referenceNow = new Date(BENCHMARK_REFERENCE_NOW_ISO);
  const courseInputs = BENCHMARK_COURSES.map((c) => ({
    id: c.id,
    code: c.code,
    name: c.name,
    professor: c.professor ?? '',
  }));
  const basePrompt = buildVoiceTaskPrompt({
    courses: courseInputs,
    activeCourseId: null,
    localNowLabel: BENCHMARK_LOCAL_NOW_LABEL,
    timeZone: BENCHMARK_TIMEZONE,
  });

  const summaryRows: Array<{
    model: string;
    schemaValid: string;
    courseAcc: string;
    dateAcc: string;
    timeAcc: string;
    overallAcc: string;
    p50Ms: number;
    p95Ms: number;
  }> = [];

  for (const model of MODELS_TO_COMPARE) {
    console.log(`\n=== Benchmarking ${model} (${VOICE_BENCHMARK_FIXTURES.length} fixtures) ===`);
    const scores: FixtureScore[] = [];
    const latenciesMs: number[] = [];
    let schemaValidCount = 0;

    for (const fixture of VOICE_BENCHMARK_FIXTURES) {
      const start = performance.now();
      try {
        const res = await ai.models.generateContent({
          model,
          contents: `${basePrompt}\n\nStudent typed note:\n"""${fixture.sentence}"""`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: VOICE_TASK_RESPONSE_SCHEMA,
          },
        });
        const elapsed = performance.now() - start;
        latenciesMs.push(elapsed);

        const raw = JSON.parse((res.text ?? '{}').trim());
        const validated = VoiceTaskResponseSchema.safeParse(raw);
        if (!validated.success) {
          console.log(`  [SCHEMA FAIL] ${fixture.id} (${Math.round(elapsed)}ms)`);
          scores.push(scoreVoiceBenchmarkFixture(fixture, undefined, BENCHMARK_COURSES, referenceNow));
          continue;
        }
        schemaValidCount += 1;
        const firstTask = validated.data.tasks[0];
        const candidate = firstTask
          ? {
              ...firstTask,
              relativeDateExpr: {
                kind: firstTask.relativeDateExpr.kind,
                weekday: firstTask.relativeDateExpr.weekday ?? undefined,
                weekOffset: firstTask.relativeDateExpr.weekOffset ?? undefined,
                daysOffset: firstTask.relativeDateExpr.daysOffset ?? undefined,
                isoDate: firstTask.relativeDateExpr.isoDate ?? undefined,
                timeLocal: firstTask.relativeDateExpr.timeLocal ?? undefined,
                isMidnightPhrase: firstTask.relativeDateExpr.isMidnightPhrase,
              },
            }
          : undefined;
        const score = scoreVoiceBenchmarkFixture(fixture, candidate, BENCHMARK_COURSES, referenceNow);
        scores.push(score);
        const tag = score.overallOk ? 'PASS' : 'MISS';
        console.log(
          `  [${tag}] ${fixture.id} (${Math.round(elapsed)}ms) course=${score.actualCourseId ?? 'null'} date=${score.actualDateLocal ?? 'null'} time=${score.actualTimeLocal ?? 'null'}`
        );
      } catch (err) {
        const elapsed = performance.now() - start;
        latenciesMs.push(elapsed);
        console.log(
          `  [ERR ] ${fixture.id} (${Math.round(elapsed)}ms): ${err instanceof Error ? err.message : String(err)}`
        );
        scores.push(scoreVoiceBenchmarkFixture(fixture, undefined, BENCHMARK_COURSES, referenceNow));
      }
    }

    const total = VOICE_BENCHMARK_FIXTURES.length;
    const sortedLat = [...latenciesMs].sort((a, b) => a - b);
    summaryRows.push({
      model,
      schemaValid: `${schemaValidCount}/${total}`,
      courseAcc: `${scores.filter((s) => s.courseOk).length}/${total}`,
      dateAcc: `${scores.filter((s) => s.dateOk).length}/${total}`,
      timeAcc: `${scores.filter((s) => s.timeOk).length}/${total}`,
      overallAcc: `${scores.filter((s) => s.overallOk).length}/${total}`,
      p50Ms: percentile(sortedLat, 50),
      p95Ms: percentile(sortedLat, 95),
    });
  }

  console.log('\n=== Benchmark Summary (do not switch GEMINI_TEXT_MODEL without reviewing results) ===');
  console.table(summaryRows);
}

const isDryRun = process.argv.includes('--dry-run');
if (isDryRun) {
  void runDryRun();
} else {
  void runLiveBenchmark();
}
