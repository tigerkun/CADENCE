import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CuratedExercise } from '../../types/cadence';
import {
  parseBlobTerms,
  matchExercise,
  parseRoutineBlob,
  planWeek,
} from '../gymRoutineParser';
import { CURATED_EXERCISES } from '../../data/exercises';

const OPTS = {
  ownerId: 'u_test',
  weekStartDateLocal: '2026-12-21', // Monday
  availableEquipment: ['bodyweight'] as string[],
  defaultRestSeconds: 90,
};

describe('parseBlobTerms', () => {
  it('splits on commas/and/newlines, trims, dedupes, lowercases', () => {
    assert.deepStrictEqual(parseBlobTerms('Push-ups, bench and squats\nplanks'), [
      'push-ups',
      'bench',
      'squats',
      'planks',
    ]);
  });

  it('empty blob yields no terms', () => {
    assert.deepStrictEqual(parseBlobTerms(''), []);
    assert.deepStrictEqual(parseBlobTerms('   , , '), []);
  });
});

describe('matchExercise', () => {
  it('matches bench to a bench-press exercise', () => {
    const m = matchExercise('bench', CURATED_EXERCISES);
    assert.ok(m && m.name.toLowerCase().includes('bench'));
  });

  it('matches push-up to pushup variant', () => {
    const m = matchExercise('push-up', CURATED_EXERCISES);
    assert.ok(m);
  });

  it('returns null for unknown term', () => {
    assert.strictEqual(matchExercise('zigzag frobnication', CURATED_EXERCISES), null);
  });
});

describe('planWeek', () => {
  it('empty terms yields no days', () => {
    const { days, unmatched } = planWeek([], OPTS);
    assert.deepStrictEqual(days, []);
    assert.deepStrictEqual(unmatched, []);
  });

  it('maps known blob to per-day GymDay slots with valid fields', () => {
    const { days, unmatched } = planWeek(['push-ups', 'bench', 'squats', 'planks'], {
      ...OPTS,
      library: CURATED_EXERCISES,
    });
    assert.ok(days.length > 0, 'expected at least one day');
    for (const d of days) {
      assert.strictEqual(d.ownerId, 'u_test');
      assert.ok(typeof d.dayOfWeek === 'number' && d.dayOfWeek >= 0 && d.dayOfWeek <= 6);
      assert.ok(typeof d.focusTitle === 'string' && d.focusTitle.length > 0);
      assert.ok(typeof d.startLocal === 'string' && d.startLocal.length > 0);
      assert.ok(typeof d.endLocal === 'string' && d.endLocal.length > 0);
      assert.ok(Array.isArray(d.exercises));
      for (const e of d.exercises) {
        assert.ok(typeof e.exerciseId === 'string' && e.exerciseId.length > 0);
        assert.ok(typeof e.sets === 'number' && e.sets > 0);
        assert.ok(typeof e.reps === 'string' && e.reps.length > 0);
        assert.ok(typeof e.weightKg === 'number');
        assert.ok(typeof e.restSeconds === 'number' && e.restSeconds > 0);
        assert.ok(typeof e.completedSets === 'number');
      }
    }
    assert.ok(Array.isArray(unmatched));
    for (const u of unmatched) assert.ok(typeof u === 'string');
  });

  it('unmatched terms reported', () => {
    const { unmatched } = planWeek(['zigzag frobnication', 'bench'], {
      ...OPTS,
      library: CURATED_EXERCISES,
    });
    assert.deepStrictEqual(unmatched, ['zigzag frobnication']);
  });

  it('respects MAX exercises per day and starts new day', () => {
    // bench=Arms, squat=Legs, row=Back → day 1 full (3); plank=Core → day 2.
    const many = ['bench', 'squat', 'row', 'plank'];
    const { days } = planWeek(many, { ...OPTS, library: CURATED_EXERCISES });
    assert.strictEqual(days.length, 2, 'expected 2 days: 3 exercises then 1');
    assert.strictEqual(days[0].exercises.length, 3);
    assert.strictEqual(days[1].exercises.length, 1);
  });
});

describe('parseRoutineBlob', () => {
  it('empty blob yields no days and no unmatched', () => {
    const res = parseRoutineBlob('', OPTS);
    assert.deepStrictEqual(res.days, []);
    assert.deepStrictEqual(res.unmatched, []);
  });

  it('produces days from a real blob', () => {
    const res = parseRoutineBlob('push-ups, bench, squats, planks', {
      ...OPTS,
      library: CURATED_EXERCISES,
    });
    assert.ok(res.days.length > 0);
    for (const d of res.days) {
      assert.strictEqual(d.ownerId, 'u_test');
      assert.ok(d.exercises.length > 0);
    }
  });

  it('reports unknown terms as unmatched', () => {
    const res = parseRoutineBlob('bench, frobnication', {
      ...OPTS,
      library: CURATED_EXERCISES,
    });
    assert.deepStrictEqual(res.unmatched, ['frobnication']);
  });
});
