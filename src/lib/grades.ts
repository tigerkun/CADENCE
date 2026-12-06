import type {
  Course,
  CourseGradeRecord,
  GradeComponent,
  GradeScaleBand,
} from '../types/cadence';

export const DEFAULT_TEN_POINT_GRADE_SCALE: GradeScaleBand[] = [
  { grade: 'O', minPct: 90, points: 10 },
  { grade: 'A+', minPct: 80, points: 9 },
  { grade: 'A', minPct: 70, points: 8 },
  { grade: 'B+', minPct: 60, points: 7 },
  { grade: 'B', minPct: 50, points: 6 },
  { grade: 'C', minPct: 45, points: 5 },
  { grade: 'P', minPct: 40, points: 4 },
  { grade: 'F', minPct: 0, points: 0 },
];

export function roundGradePct(value: number): number {
  return Math.round(value * 10) / 10;
}

export function normalizeGradeScale(scale?: GradeScaleBand[]): GradeScaleBand[] {
  const source = Array.isArray(scale) && scale.length > 0 ? scale : DEFAULT_TEN_POINT_GRADE_SCALE;
  return [...source]
    .filter((b) => typeof b.grade === 'string' && b.grade.trim().length > 0 && Number.isFinite(b.minPct) && Number.isFinite(b.points))
    .sort((a, b) => b.minPct - a.minPct);
}

export function lookupGradeBand(pct: number, scale?: GradeScaleBand[]): GradeScaleBand {
  const sorted = normalizeGradeScale(scale);
  for (const band of sorted) {
    if (pct >= band.minPct) return band;
  }
  return sorted[sorted.length - 1] ?? { grade: 'F', minPct: 0, points: 0 };
}

export interface ComponentStandingDetail {
  component: GradeComponent;
  pct: number | null;
  weightedContribution: number;
}

export interface CourseStandingSummary {
  courseId: string;
  totalWeightPct: number;
  gradedWeightPct: number;
  remainingWeightPct: number;
  earnedWeightedPct: number;
  currentNormalizedPct: number | null;
  maxPossiblePct: number;
  weightWarning: string | null;
  currentBand: GradeScaleBand | null;
  components: ComponentStandingDetail[];
}

/**
 * Deterministic weighted standing calculation for a single course.
 * Warns explicitly whenever configured component weights do not sum to 100%.
 */
export function computeCourseStanding(
  record: CourseGradeRecord,
  scale?: GradeScaleBand[]
): CourseStandingSummary {
  let totalWeightPct = 0;
  let gradedWeightPct = 0;
  let earnedWeightedPct = 0;
  const components: ComponentStandingDetail[] = [];

  for (const comp of record.components) {
    const w = Math.max(0, Number.isFinite(comp.weightPct) ? comp.weightPct : 0);
    const maxS = Number.isFinite(comp.maxScore) && comp.maxScore > 0 ? comp.maxScore : 100;
    totalWeightPct += w;

    if (comp.score !== null && comp.score !== undefined && Number.isFinite(comp.score)) {
      const clampedScore = Math.max(0, comp.score);
      const pct = (clampedScore / maxS) * 100;
      const contrib = (pct / 100) * w;
      gradedWeightPct += w;
      earnedWeightedPct += contrib;
      components.push({
        component: comp,
        pct: roundGradePct(pct),
        weightedContribution: roundGradePct(contrib),
      });
    } else {
      components.push({
        component: comp,
        pct: null,
        weightedContribution: 0,
      });
    }
  }

  const totalRounded = roundGradePct(totalWeightPct);
  const gradedRounded = roundGradePct(gradedWeightPct);
  const ungradedConfiguredWeight = Math.max(0, totalWeightPct - gradedWeightPct);
  const remainingWeightPct = roundGradePct(ungradedConfiguredWeight);
  const earnedRounded = roundGradePct(earnedWeightedPct);
  const currentNormalizedPct =
    gradedWeightPct > 0 ? roundGradePct((earnedWeightedPct / gradedWeightPct) * 100) : null;
  const maxPossiblePct = roundGradePct(earnedWeightedPct + ungradedConfiguredWeight);

  let weightWarning: string | null = null;
  if (record.components.length > 0 && Math.abs(totalWeightPct - 100) > 0.05) {
    if (totalWeightPct < 100) {
      weightWarning = `Weights total ${totalRounded}% (${roundGradePct(100 - totalWeightPct)}% unaccounted for).`;
    } else {
      weightWarning = `Weights total ${totalRounded}% (exceeds 100% by ${roundGradePct(totalWeightPct - 100)}%).`;
    }
  }

  const currentBand =
    currentNormalizedPct !== null ? lookupGradeBand(currentNormalizedPct, scale) : null;

  return {
    courseId: record.courseId,
    totalWeightPct: totalRounded,
    gradedWeightPct: gradedRounded,
    remainingWeightPct,
    earnedWeightedPct: earnedRounded,
    currentNormalizedPct,
    maxPossiblePct,
    weightWarning,
    currentBand,
    components,
  };
}

export type FinalNeededStatus = 'guaranteed' | 'impossible' | 'achievable' | 'complete';

export interface FinalNeededResult {
  targetPct: number;
  status: FinalNeededStatus;
  remainingWeightPct: number;
  requiredPctOnRemaining: number | null;
  requiredRawScore: number | null;
  finalComponentName: string | null;
  finalComponentMaxScore: number | null;
  message: string;
}

/**
 * Computes "What do I need on the final (or remaining ungraded weight) to reach targetPct?"
 */
export function computeFinalNeededForTarget(
  record: CourseGradeRecord,
  targetPct: number,
  finalComponentId?: string
): FinalNeededResult {
  const safeTarget = Math.max(0, Math.min(100, Number.isFinite(targetPct) ? targetPct : 80));
  const standing = computeCourseStanding(record);

  const ungraded = record.components.filter(
    (c) => c.score === null || c.score === undefined || !Number.isFinite(c.score)
  );
  const targetComp =
    (finalComponentId ? ungraded.find((c) => c.id === finalComponentId) : undefined) ??
    (ungraded.length === 1 ? ungraded[0] : undefined);

  const remainingWeight = targetComp
    ? Math.max(0, targetComp.weightPct)
    : standing.remainingWeightPct;

  if (remainingWeight <= 0.001) {
    const reached = standing.earnedWeightedPct >= safeTarget - 0.05;
    return {
      targetPct: safeTarget,
      status: 'complete',
      remainingWeightPct: 0,
      requiredPctOnRemaining: null,
      requiredRawScore: null,
      finalComponentName: null,
      finalComponentMaxScore: null,
      message: reached
        ? `All components graded — final standing is ${standing.earnedWeightedPct}% (reached ${safeTarget}%).`
        : `All components graded — final standing is ${standing.earnedWeightedPct}% (short of ${safeTarget}%).`,
    };
  }

  const neededWeightedPoints = safeTarget - standing.earnedWeightedPct;
  if (neededWeightedPoints <= 0) {
    return {
      targetPct: safeTarget,
      status: 'guaranteed',
      remainingWeightPct: roundGradePct(remainingWeight),
      requiredPctOnRemaining: 0,
      requiredRawScore: targetComp ? 0 : null,
      finalComponentName: targetComp?.name ?? null,
      finalComponentMaxScore: targetComp?.maxScore ?? null,
      message: `Guaranteed: you already have ${standing.earnedWeightedPct}% secured (target ${safeTarget}%).`,
    };
  }

  const requiredPct = (neededWeightedPoints / remainingWeight) * 100;
  const roundedReqPct = roundGradePct(requiredPct);
  const requiredRawScore =
    targetComp && targetComp.maxScore > 0
      ? roundGradePct((requiredPct / 100) * targetComp.maxScore)
      : null;

  if (requiredPct > 100.001) {
    return {
      targetPct: safeTarget,
      status: 'impossible',
      remainingWeightPct: roundGradePct(remainingWeight),
      requiredPctOnRemaining: roundedReqPct,
      requiredRawScore,
      finalComponentName: targetComp?.name ?? null,
      finalComponentMaxScore: targetComp?.maxScore ?? null,
      message: `Impossible without extra credit: needs ${roundedReqPct}% on remaining ${roundGradePct(remainingWeight)}% weight (max possible is ${standing.maxPossiblePct}%).`,
    };
  }

  const label = targetComp ? targetComp.name : `the remaining ${roundGradePct(remainingWeight)}%`;
  const rawSuffix =
    targetComp && requiredRawScore !== null
      ? ` (${requiredRawScore}/${targetComp.maxScore})`
      : '';

  return {
    targetPct: safeTarget,
    status: 'achievable',
    remainingWeightPct: roundGradePct(remainingWeight),
    requiredPctOnRemaining: roundedReqPct,
    requiredRawScore,
    finalComponentName: targetComp?.name ?? null,
    finalComponentMaxScore: targetComp?.maxScore ?? null,
    message: `Need ${roundedReqPct}%${rawSuffix} on ${label} to reach ${safeTarget}%.`,
  };
}

export interface CgpaEstimateResult {
  cgpa: number | null;
  totalCredits: number;
  maxScalePoints: number;
  gradedCourseCount: number;
  courses: Array<{
    courseId: string;
    code: string;
    credits: number;
    pct: number;
    grade: string;
    points: number;
  }>;
}

export function computeCgpaEstimate(
  courseGrades: CourseGradeRecord[],
  courses: Course[],
  scale?: GradeScaleBand[]
): CgpaEstimateResult {
  const normalizedScale = normalizeGradeScale(scale);
  const maxScalePoints = normalizedScale[0]?.points ?? 10;
  const courseMap = new Map(courses.map((c) => [c.id, c]));

  let weightedPoints = 0;
  let totalCredits = 0;
  const details: CgpaEstimateResult['courses'] = [];

  for (const record of courseGrades) {
    const standing = computeCourseStanding(record, normalizedScale);
    if (standing.currentNormalizedPct === null || !standing.currentBand) continue;
    const credits = Math.max(0.5, Number.isFinite(record.credits) ? record.credits : 3);
    const course = courseMap.get(record.courseId);
    weightedPoints += standing.currentBand.points * credits;
    totalCredits += credits;
    details.push({
      courseId: record.courseId,
      code: course?.code ?? record.courseId,
      credits,
      pct: standing.currentNormalizedPct,
      grade: standing.currentBand.grade,
      points: standing.currentBand.points,
    });
  }

  return {
    cgpa: totalCredits > 0 ? Math.round((weightedPoints / totalCredits) * 100) / 100 : null,
    totalCredits,
    maxScalePoints,
    gradedCourseCount: details.length,
    courses: details,
  };
}
