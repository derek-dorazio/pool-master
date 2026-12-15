import { describe, expect, it } from 'vitest';
import { slotResettleQueuedText, slotResettleText } from './slot-resettle-text';

// The words for what a slot's Re-settle will do: every number in the sentence is the API's, so
// each test words one answer and expects exactly that.

const NONE = { contests: 0, leagues: 0 };

describe('slotResettleText', () => {
  it('counts the contests settled again and leaves out the standing clause when no league closed the year', () => {
    expect(slotResettleText({ resettles: { contests: 3, leagues: 2 }, standsYearClosed: NONE, undoable: false }))
      .toBe('Re-settling settles 3 contests in 2 leagues again from the results stored now: where a result changed, standings, totals and finishes are rewritten and each league\'s commissioners are told. This cannot be undone.');
  });

  it('says the contests whose league closed the year stand, and that no contest is settled again when none is open', () => {
    expect(slotResettleText({ resettles: NONE, standsYearClosed: { contests: 1, leagues: 1 }, undoable: false }))
      .toBe('Re-settling settles no contest again. 1 contest in 1 league stand as they are: their leagues have closed the year. This cannot be undone.');
  });

  it('says it can be undone only when the answer says so', () => {
    expect(slotResettleText({ resettles: NONE, standsYearClosed: NONE, undoable: true })).toBe('Re-settling settles no contest again. This can be undone.');
  });
});

describe('slotResettleQueuedText', () => {
  it('counts the contests queued from the answer', () => {
    expect(slotResettleQueuedText({ resettles: { contests: 1, leagues: 1 }, standsYearClosed: NONE, undoable: false })).toBe('Re-settle queued for 1 contest');
  });
});
