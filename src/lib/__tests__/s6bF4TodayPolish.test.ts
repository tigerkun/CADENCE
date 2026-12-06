import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { annotateTimelineTemporalStatus, type TimelineItem } from '../timeline';

function makeTimelineFixtures(): TimelineItem[] {
  return [
    {
      id: 'item_1',
      kind: 'mess',
      precedence: 'soft',
      title: 'Breakfast · Mess',
      startLocal: '07:30',
      endLocal: '09:00',
      startMin: 7 * 60 + 30,
      endMin: 9 * 60,
      color: '#15803D',
    },
    {
      id: 'item_2',
      kind: 'class',
      precedence: 'hard',
      title: 'CS301 · DBMS',
      startLocal: '09:30',
      endLocal: '10:30',
      startMin: 9 * 60 + 30,
      endMin: 10 * 60 + 30,
      color: '#2563EB',
    },
    {
      id: 'item_3',
      kind: 'class',
      precedence: 'hard',
      title: 'CS302 · Operating Systems',
      startLocal: '11:30',
      endLocal: '12:30',
      startMin: 11 * 60 + 30,
      endMin: 12 * 60 + 30,
      color: '#7C3AED',
    },
    {
      id: 'item_4',
      kind: 'gym',
      precedence: 'movable',
      title: 'Gym · Push Day',
      startLocal: '17:30',
      endLocal: '18:30',
      startMin: 17 * 60 + 30,
      endMin: 18 * 60 + 30,
      color: '#7C3AED',
    },
  ];
}

describe('F4 — Today Timeline Polish (dim past, highlight next, Now / Next marker, stable order)', () => {
  it('dims items whose end time has passed, highlights the next upcoming item, places Now / Next marker, and keeps order unchanged', () => {
    const items = makeTimelineFixtures();
    // 10:45 AM (645 min): Breakfast & CS301 are past; CS302 is next; Gym is upcoming
    const res = annotateTimelineTemporalStatus(items, 10 * 60 + 45, true);

    assert.deepEqual(
      res.entries.map((e) => e.item.id),
      ['item_1', 'item_2', 'item_3', 'item_4'],
      'Chronological order must remain completely unchanged'
    );
    assert.deepEqual(
      res.entries.map((e) => e.temporalStatus),
      ['past', 'past', 'next', 'upcoming']
    );
    assert.equal(res.entries[2].showNowNextMarker, true);
    assert.equal(res.entries[2].markerLabel, 'Next');
    assert.equal(res.entries.filter((e) => e.showNowNextMarker).length, 1);
    assert.equal(res.allFinishedToday, false);
    assert.equal(res.nowTimeLocal, '10:45');
  });

  it('marks an ongoing item as now with the Now marker AND still highlights the following item as next', () => {
    const items = makeTimelineFixtures();
    // 09:50 AM: Breakfast past, CS301 ongoing (now), CS302 next, Gym upcoming
    const res = annotateTimelineTemporalStatus(items, 9 * 60 + 50, true);

    assert.deepEqual(
      res.entries.map((e) => e.temporalStatus),
      ['past', 'now', 'next', 'upcoming']
    );
    assert.equal(res.entries[1].showNowNextMarker, true);
    assert.equal(res.entries[1].markerLabel, 'Now');
    assert.equal(res.entries[2].showNowNextMarker, false);
    assert.equal(res.entries[2].markerLabel, 'Next');
  });

  it('flags allFinishedToday when every scheduled item has ended and never dims Tomorrow view', () => {
    const items = makeTimelineFixtures();
    const lateEvening = annotateTimelineTemporalStatus(items, 21 * 60, true);
    assert.equal(lateEvening.allFinishedToday, true);
    assert.ok(lateEvening.entries.every((e) => e.temporalStatus === 'past'));

    const tomorrow = annotateTimelineTemporalStatus(items, 21 * 60, false);
    assert.equal(tomorrow.allFinishedToday, false);
    assert.ok(tomorrow.entries.every((e) => e.temporalStatus === 'upcoming' && !e.showNowNextMarker));
  });
});
