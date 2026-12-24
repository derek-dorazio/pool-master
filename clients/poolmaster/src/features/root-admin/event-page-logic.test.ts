import { describe, expect, it } from 'vitest';
import type { DisplayPreferences } from '@/features/shared/ui';
import { EVENT_PAGE_TABS } from './event-page-context';
import { releaseCheckValueText, releaseTriesText } from './event-release-checks-text';
import { editsEventName, settingsRequestBody, settingsSavable } from './event-settings-form';
import { EventNameSetBy } from '@poolmaster/contract';

// The Event page's pure parts (#1890): which tabs it shows, how a ready check's value and the
// release's timing read, and what the ⚙ dialog's Save sends.

const preferences: DisplayPreferences = { timeZone: 'UTC', locale: 'en-US', hour12: undefined };

describe('EVENT_PAGE_TABS', () => {
  it('lists Field, Slots, Rounds and matches, Contests and Activity, with no Tools tab on any event', () => {
    expect(EVENT_PAGE_TABS.map((tab) => tab.segment)).toEqual(['field', 'slots', 'rounds', 'contests', 'activity']);
  });
});

describe('releaseCheckValueText', () => {
  it('reads each check\'s value as data, singular and plural', () => {
    expect(releaseCheckValueText({ key: 'ROUNDS_SCHEDULED', passed: true, holds: 'AUTOMATIC_RELEASE', value: 1 })).toBe('1 round');
    expect(releaseCheckValueText({ key: 'FIELD_LOADED', passed: true, holds: 'EVERY_RELEASE', value: 80 })).toBe('80 participants active');
    expect(releaseCheckValueText({ key: 'TIERS_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: 1 })).toBe('1 participant without a tier');
    expect(releaseCheckValueText({ key: 'TIERS_FILLED', passed: true, holds: 'EVERY_RELEASE', value: [] })).toBe('None empty');
    expect(releaseCheckValueText({ key: 'TIERS_FILLED', passed: false, holds: 'EVERY_RELEASE', value: [5, 6] })).toBe('Empty: Tier 5, Tier 6');
    expect(releaseCheckValueText({ key: 'PRICES_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: null })).toBe('Not priced');
    expect(releaseCheckValueText({ key: 'PRICES_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: 2 })).toBe('2 participants without a price');
    expect(releaseCheckValueText({ key: 'BRACKET_COMPLETE', passed: true, holds: 'EVERY_RELEASE', value: [] })).toBe('Complete');
    expect(releaseCheckValueText({ key: 'BRACKET_COMPLETE', passed: false, holds: 'EVERY_RELEASE', value: ['seed the East'] })).toBe('seed the East');
    expect(releaseCheckValueText({ key: 'SEEDS_PRESENT', passed: false, holds: 'NOTHING', value: 3 })).toBe('3 participants without a seed');
    expect(releaseCheckValueText({ key: 'CONTEST_SETUPS_ON', passed: true, holds: 'AUTOMATIC_RELEASE', value: 2 })).toBe('2 contest templates on');
    expect(releaseCheckValueText({ key: 'SEATS_FILLED', passed: true, holds: 'EVERY_RELEASE', value: { emptySeats: 0, unnamedSeedGroups: [] } })).toBe('0 bracket seats empty');
    expect(releaseCheckValueText({ key: 'SEATS_FILLED', passed: false, holds: 'EVERY_RELEASE', value: { emptySeats: 2, unnamedSeedGroups: ['Region 1'] } })).toBe('2 bracket seats empty; No name this season: Region 1');
    expect(releaseCheckValueText({ key: 'FORMAT_SCORED', passed: false, holds: 'EVERY_RELEASE', value: 'TEAM_SCORE' })).toBe('Team stroke play');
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
  const testEvent = { isTestData: true, nameSetBy: EventNameSetBy.ADMIN };
  const fedName = { isTestData: false, nameSetBy: EventNameSetBy.FEED };
  const competitionName = { isTestData: false, nameSetBy: EventNameSetBy.COMPETITION };

  it('sends nothing when nothing changed', () => {
    expect(settingsRequestBody(current, current, testEvent)).toEqual({});
  });

  it('sends each changed value of a test event, a cleared one as null, with no note', () => {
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
  it('edits the name of a test event and of one whose feed sets it, and of no other', () => {
    expect(editsEventName({ isTestData: true, nameSetBy: EventNameSetBy.ADMIN })).toBe(true);
    expect(editsEventName({ isTestData: false, nameSetBy: EventNameSetBy.FEED })).toBe(true);
    expect(editsEventName({ isTestData: false, nameSetBy: EventNameSetBy.COMPETITION })).toBe(false);
    expect(editsEventName({ isTestData: false, nameSetBy: EventNameSetBy.SLOT_DEFINITION })).toBe(false);
    expect(editsEventName({ isTestData: false, nameSetBy: null })).toBe(false);
  });
});

describe('settingsSavable', () => {
  const current = { name: 'The Open', venue: 'Royal Liverpool', location: 'Hoylake', note: '' };
  const synced = { isTestData: false, nameSetBy: EventNameSetBy.FEED };

  it('holds a synced event\'s correction until it has a note', () => {
    expect(settingsSavable(synced, current, { ...current, venue: 'Royal Troon' })).toBe(false);
    expect(settingsSavable(synced, current, { ...current, venue: 'Royal Troon', note: 'Moved' })).toBe(true);
  });

  it('never clears a synced event\'s venue, and saves a test event\'s cleared venue', () => {
    expect(settingsSavable(synced, current, { ...current, venue: '', note: 'Gone' })).toBe(false);
    expect(settingsSavable({ isTestData: true, nameSetBy: EventNameSetBy.ADMIN }, current, { ...current, venue: '' })).toBe(true);
  });
});
