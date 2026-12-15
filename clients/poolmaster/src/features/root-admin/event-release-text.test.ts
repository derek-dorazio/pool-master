import { describe, expect, it } from 'vitest';
import { eventReleaseText } from './event-release-text';

// The words for what a release will do: every number and fact in the sentence is the API's, so
// each test words one answer and expects exactly that.

const BASE = { eventBecomes: 'SCHEDULED', slotsToStart: 3, slotsStarted: 0, locksTiers: false, locksSeeds: false, undoable: false } as const;

describe('eventReleaseText', () => {
  it('counts the slots still to start and says what the event becomes, leaving out the locks the answer does not carry', () => {
    expect(eventReleaseText(BASE)).toBe('Commissioners can make contests on its 3 slots still to start. The event becomes Scheduled. It cannot be returned to a draft.');
  });

  it('says a late release serves none of its started slots and lands where its slots put it', () => {
    expect(eventReleaseText({ ...BASE, eventBecomes: 'IN_PROGRESS', slotsToStart: 1, slotsStarted: 2 }))
      .toBe('Commissioners can make contests on its 1 slot still to start. 2 slots already started and are not served. The event becomes In progress. It cannot be returned to a draft.');
  });

  it('says the tiers and prices, and the seeds, lock when the answer says so, and that no slot is left when none is to start', () => {
    expect(eventReleaseText({ ...BASE, slotsToStart: 0, slotsStarted: 1, locksTiers: true, locksSeeds: true }))
      .toBe('Commissioners can make contests on none of its slots: none is still to start. 1 slot already started and is not served. Its tiers and prices lock for good. Its seeds lock. The event becomes Scheduled. It cannot be returned to a draft.');
  });

  it('says it can be undone only when the answer says so', () => {
    expect(eventReleaseText({ ...BASE, undoable: true })).toContain('This can be undone.');
  });
});
