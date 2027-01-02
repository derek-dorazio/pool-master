import { Sport } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { eventReleaseText, releaseCheckText } from './event-release-text';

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

describe('releaseCheckText', () => {
  it('reads a passed check\'s value as data, and a failed check\'s reasons in words', () => {
    expect(releaseCheckText({ key: 'ROUNDS_SCHEDULED', passed: true, holds: 'AUTOMATIC_RELEASE', value: 1 }, Sport.GOLF)).toBe('1 round');
    expect(releaseCheckText({ key: 'FIELD_LOADED', passed: true, holds: 'EVERY_RELEASE', value: 80 }, Sport.GOLF)).toBe('80 participants active');
    expect(releaseCheckText({ key: 'TIERS_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: 1 }, Sport.GOLF)).toBe('1 active participant(s) have no tier');
    expect(releaseCheckText({ key: 'TIERS_ASSIGNED', passed: true, holds: 'EVERY_RELEASE', value: 0 }, Sport.GOLF)).toBe('Every active participant has a tier');
    expect(releaseCheckText({ key: 'PRICES_ASSIGNED', passed: true, holds: 'EVERY_RELEASE', value: 0 }, Sport.GOLF)).toBe('Every active participant has a price');
    expect(releaseCheckText({ key: 'FORMAT_SCORED', passed: true, holds: 'EVERY_RELEASE', value: 'TEAM_SCORE' }, Sport.GOLF)).toBe('Team stroke play');
    expect(releaseCheckText({ key: 'TIERS_FILLED', passed: true, holds: 'EVERY_RELEASE', value: [] }, Sport.GOLF)).toBe('None empty');
    expect(releaseCheckText({ key: 'TIERS_FILLED', passed: false, holds: 'EVERY_RELEASE', value: [5, 6] }, Sport.GOLF)).toBe('Tier 5 has no golfers, Tier 6 has no golfers');
    expect(releaseCheckText({ key: 'PRICES_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: null }, Sport.GOLF)).toBe('its prices have not been assigned');
    expect(releaseCheckText({ key: 'PRICES_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: 2 }, Sport.GOLF)).toBe('2 active participant(s) have no price');
    expect(releaseCheckText({ key: 'BRACKET_COMPLETE', passed: true, holds: 'EVERY_RELEASE', value: [] }, Sport.GOLF)).toBe('Complete');
    expect(releaseCheckText({ key: 'BRACKET_COMPLETE', passed: false, holds: 'EVERY_RELEASE', value: [{ kind: 'NOT_LOADED' }] }, Sport.GOLF)).toBe('its bracket is not loaded');
    expect(releaseCheckText({ key: 'CONTEST_SETUPS_ON', passed: true, holds: 'AUTOMATIC_RELEASE', value: 2 }, Sport.GOLF)).toBe('2 contest templates on');
    expect(releaseCheckText({ key: 'SEATS_FILLED', passed: true, holds: 'EVERY_RELEASE', value: { emptySeats: 0, unnamedSeedGroups: [] } }, Sport.GOLF)).toBe('None empty');
    expect(releaseCheckText({ key: 'SEATS_FILLED', passed: false, holds: 'EVERY_RELEASE', value: { emptySeats: 2, unnamedSeedGroups: ['Region 1'] } }, Sport.GOLF)).toBe('2 bracket seat(s) have no team, Region 1 has no name this season');
    expect(releaseCheckText({ key: 'FORMAT_SCORED', passed: false, holds: 'EVERY_RELEASE', value: 'TEAM_SCORE' }, Sport.GOLF)).toBe('its provider does not score team stroke play');
  });
});
