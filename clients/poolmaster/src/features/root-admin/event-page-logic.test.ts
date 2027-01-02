import { describe, expect, it } from 'vitest';
import type { DisplayPreferences } from '@/features/shared/ui';
import { releaseCheckValueText, releaseTriesText } from './event-release-checks-text';
import { editsEventName, settingsRequestBody, settingsSavable } from './event-settings-form';
import { EventNameSetBy, Sport } from '@poolmaster/contract';

// The Event page's pure parts (#1890): which tabs it shows, how a ready check's value and the
// release's timing read, and what the ⚙ dialog's Save sends.

const preferences: DisplayPreferences = { timeZone: 'UTC', locale: 'en-US', hour12: undefined };

describe('releaseCheckValueText', () => {
  it('reads a passed check\'s value as data, and a failed check\'s reasons in words', () => {
    expect(releaseCheckValueText({ key: 'ROUNDS_SCHEDULED', passed: true, holds: 'AUTOMATIC_RELEASE', value: 1 }, Sport.GOLF)).toBe('1 round');
    expect(releaseCheckValueText({ key: 'FIELD_LOADED', passed: true, holds: 'EVERY_RELEASE', value: 80 }, Sport.GOLF)).toBe('80 participants active');
    expect(releaseCheckValueText({ key: 'TIERS_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: 1 }, Sport.GOLF)).toBe('1 active participant(s) have no tier');
    expect(releaseCheckValueText({ key: 'TIERS_FILLED', passed: true, holds: 'EVERY_RELEASE', value: [] }, Sport.GOLF)).toBe('None empty');
    expect(releaseCheckValueText({ key: 'TIERS_FILLED', passed: false, holds: 'EVERY_RELEASE', value: [5, 6] }, Sport.GOLF)).toBe('Tier 5 has no golfers, Tier 6 has no golfers');
    expect(releaseCheckValueText({ key: 'PRICES_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: null }, Sport.GOLF)).toBe('its prices have not been assigned');
    expect(releaseCheckValueText({ key: 'PRICES_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: 2 }, Sport.GOLF)).toBe('2 active participant(s) have no price');
    expect(releaseCheckValueText({ key: 'BRACKET_COMPLETE', passed: true, holds: 'EVERY_RELEASE', value: [] }, Sport.GOLF)).toBe('Complete');
    expect(releaseCheckValueText({ key: 'BRACKET_COMPLETE', passed: false, holds: 'EVERY_RELEASE', value: [{ kind: 'NOT_LOADED' }] }, Sport.GOLF)).toBe('its bracket is not loaded');
    expect(releaseCheckValueText({ key: 'CONTEST_SETUPS_ON', passed: true, holds: 'AUTOMATIC_RELEASE', value: 2 }, Sport.GOLF)).toBe('2 contest templates on');
    expect(releaseCheckValueText({ key: 'SEATS_FILLED', passed: true, holds: 'EVERY_RELEASE', value: { emptySeats: 0, unnamedSeedGroups: [] } }, Sport.GOLF)).toBe('0 bracket seats empty');
    expect(releaseCheckValueText({ key: 'SEATS_FILLED', passed: false, holds: 'EVERY_RELEASE', value: { emptySeats: 2, unnamedSeedGroups: ['Region 1'] } }, Sport.GOLF)).toBe('2 bracket seat(s) have no team, Region 1 has no name this season');
    expect(releaseCheckValueText({ key: 'FORMAT_SCORED', passed: false, holds: 'EVERY_RELEASE', value: 'TEAM_SCORE' }, Sport.GOLF)).toBe('its provider does not score team stroke play');
  });
});

describe('releaseTriesText', () => {
  it('says when automatic release tries, when the event was released, or a dash', () => {
    expect(releaseTriesText(undefined, preferences)).toBe('—');
    expect(releaseTriesText({ releaseAt: null, releaseAtKind: null }, preferences)).toBe('—');
    expect(releaseTriesText({ releaseAt: '2026-05-01T12:00:00.000Z', releaseAtKind: 'PLANNED' }, preferences)).toMatch(/^Hourly from /);
    expect(releaseTriesText({ releaseAt: '2026-05-01T12:00:00.000Z', releaseAtKind: 'ACTUAL' }, preferences)).toMatch(/^Released /);
  });
});

describe('settingsRequestBody', () => {
  const current = { name: 'The Open', venue: 'Royal Liverpool', location: 'Hoylake', note: '' };
  const testEvent = { nameSetBy: EventNameSetBy.ADMIN };
  const fedName = { nameSetBy: EventNameSetBy.FEED };
  const competitionName = { nameSetBy: EventNameSetBy.COMPETITION };

  it('sends nothing when nothing changed', () => {
    expect(settingsRequestBody(current, current, testEvent)).toEqual({});
  });

  it('sends each changed value of an event its admin owns (made by hand, no provider feeding it), a cleared one as null, with no note', () => {
    expect(settingsRequestBody({ ...current, name: 'The 154th Open', venue: '', location: '' }, current, testEvent))
      .toEqual({ name: 'The 154th Open', venue: null, location: null });
  });

  it('sends a synced event\'s changed name and venue as a correction with the note, where its feed sets the name', () => {
    expect(settingsRequestBody({ ...current, name: 'The 153rd Open', venue: 'Royal Troon', note: 'Feed has last year\'s' }, current, fedName))
      .toEqual({ name: 'The 153rd Open', venue: 'Royal Troon', note: 'Feed has last year\'s' });
  });

  it('never sends a name its competition sets, and sends a venue change with its note', () => {
    expect(settingsRequestBody({ ...current, name: 'Other', venue: 'Royal Troon', location: 'Wirral', note: 'Moved' }, current, competitionName))
      .toEqual({ venue: 'Royal Troon', location: 'Wirral', note: 'Moved' });
  });

  it('sends a synced event\'s changed location alone as a correction with the note, as its feed states one', () => {
    expect(settingsRequestBody({ ...current, location: 'Wirral', note: 'Feed has the old town' }, current, fedName)).toEqual({ location: 'Wirral', note: 'Feed has the old town' });
  });
});

describe('editsEventName', () => {
  it('edits the name of an event its admin owns and of one whose feed sets it, and of no other', () => {
    expect(editsEventName({ nameSetBy: EventNameSetBy.ADMIN })).toBe(true);
    expect(editsEventName({ nameSetBy: EventNameSetBy.FEED })).toBe(true);
    expect(editsEventName({ nameSetBy: EventNameSetBy.COMPETITION })).toBe(false);
    expect(editsEventName({ nameSetBy: EventNameSetBy.SLOT_DEFINITION })).toBe(false);
    expect(editsEventName({ nameSetBy: null })).toBe(false);
  });
});

describe('settingsSavable', () => {
  const current = { name: 'The Open', venue: 'Royal Liverpool', location: 'Hoylake', note: '' };
  const synced = { nameSetBy: EventNameSetBy.FEED };

  it('holds a synced event\'s correction until it has a note', () => {
    expect(settingsSavable(synced, current, { ...current, venue: 'Royal Troon' })).toBe(false);
    expect(settingsSavable(synced, current, { ...current, venue: 'Royal Troon', note: 'Moved' })).toBe(true);
  });

  it('never clears a fed event\'s venue, and saves the cleared venue of an event its admin owns', () => {
    expect(settingsSavable(synced, current, { ...current, venue: '', note: 'Gone' })).toBe(false);
    expect(settingsSavable({ nameSetBy: EventNameSetBy.ADMIN }, current, { ...current, venue: '' })).toBe(true);
  });
});
