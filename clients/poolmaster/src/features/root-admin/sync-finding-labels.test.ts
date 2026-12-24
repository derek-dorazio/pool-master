import { describe, expect, it } from 'vitest';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { syncFindingReason, syncFindingSubject, syncFindingTitle } from './sync-finding-labels';

// What a sync finding is about and its dialog's title (#1999, #2011), from the finding's own fields.

function finding(overrides: Partial<ProviderSyncFindingDto> = {}): ProviderSyncFindingDto {
  return {
    id: 'finding-1', kind: 'SLOT_NAME_UNMATCHED', severity: 'INFO', status: 'OPEN',
    sportLeague: { id: 'pga', name: 'PGA TOUR', sport: 'GOLF', sportUrlSegment: 'golf' }, sportEvent: null, sportLeagueSeason: null, match: null, provider: { id: 'provider-1', name: 'BALLDONTLIE' },
    providerValue: 'the new open', providerValueName: 'The 2027 New Open', providerSeasonPlace: null, syncKind: null, participant: null, seasonSlot: null, cup: null, competition: null, adminOverride: null, reason: null, reasonCount: null, waiveNote: null,
    firstSeenAt: '2026-11-20T12:00:00.000Z', lastSeenAt: '2026-11-23T12:00:00.000Z', seenCount: 1,
    statusChangedAt: '2026-11-20T12:00:00.000Z', statusChangedBy: null, needsAction: false, actions: ['LINK_SLOT', 'RESOLVE', 'WAIVE'], kickoffGame: null, slotStart: null, resettleQueuedAt: null,
    ...overrides,
  };
}

describe('syncFindingSubject', () => {
  it('names the feed\'s value with the feed\'s name for it, the value alone when it sent no name', () => {
    expect(syncFindingSubject(finding())).toBe('The 2027 New Open (the new open)');
    expect(syncFindingSubject(finding({ providerValueName: null }))).toBe('the new open');
  });

  it('names a feed place by its season type and the feed\'s week or round, with the event\'s name when the feed sent one', () => {
    const noValue = { providerValue: null, providerValueName: null };
    expect(syncFindingSubject(finding({ ...noValue, providerSeasonPlace: { seasonType: 'POSTSEASON', place: 5 } }))).toBe('Postseason · 5');
    expect(syncFindingSubject(finding({ ...noValue, providerSeasonPlace: { seasonType: 'PLAY_IN', place: null } }))).toBe('Play-in');
    expect(syncFindingSubject(finding({ providerValue: null, providerValueName: 'NFL Week 2', providerSeasonPlace: { seasonType: 'REGULAR_SEASON', place: 2 } })))
      .toBe('NFL Week 2 (Regular season · 2)');
  });

  it('names our own team for a finding about it, and our own slot with its event for one about a slot', () => {
    const noValue = { providerValue: null, providerValueName: null };
    expect(syncFindingSubject(finding({ ...noValue, participant: { id: 'team-1', name: 'Kansas City Chiefs' } }))).toBe('Kansas City Chiefs');
    const slot = { id: 'slot-1', name: null, slotKind: 'WEEK' as const, weekNumber: 5 };
    expect(syncFindingSubject(finding({ ...noValue, seasonSlot: slot, sportEvent: { id: 'event-1', name: 'NFL 2026', weekName: null } }))).toBe('Week 5 · NFL 2026');
  });

  it('names a series match by its round, number and length with the Games the feed gives a winner and its event, and without the count when none is sent', () => {
    const noValue = { providerValue: null, providerValueName: null };
    const match = { id: 'match-1', roundNumber: 2, matchNumber: 1, seriesGames: 7, seriesFormat: 'BEST_OF' as const };
    expect(syncFindingSubject(finding({ ...noValue, kind: 'SERIES_GAMES_DO_NOT_FIT', match, reasonCount: 5, sportEvent: { id: 'event-1', name: 'NBA Playoffs', weekName: null } })))
      .toBe('Round 2, match 1, best of 7: 5 games won · NBA Playoffs');
    expect(syncFindingSubject(finding({ ...noValue, kind: 'SERIES_GAMES_DO_NOT_FIT', match }))).toBe('Round 2, match 1, best of 7');
  });

  it('names a single-game match by its place and event alone, with no best-of, for a refused fed final', () => {
    const noValue = { providerValue: null, providerValueName: null };
    const match = { id: 'match-2', roundNumber: 2, matchNumber: 1, seriesGames: 1, seriesFormat: 'SINGLE_GAME' as const };
    expect(syncFindingSubject(finding({ ...noValue, kind: 'FEED_RESULT_NOT_APPLIED', match, sportEvent: { id: 'event-2', name: 'NFL Playoffs', weekName: null } })))
      .toBe('Round 2, match 1 · NFL Playoffs');
  });

  it('names a tie over legs by its legs, counting the legs the feed gives as played, never games won', () => {
    const noValue = { providerValue: null, providerValueName: null };
    const match = { id: 'match-1', roundNumber: 1, matchNumber: 3, seriesGames: 2, seriesFormat: 'AGGREGATE' as const };
    expect(syncFindingSubject(finding({ ...noValue, kind: 'SERIES_GAMES_DO_NOT_FIT', match, reasonCount: 1 }))).toBe('Round 1, match 3, over 2 legs: 1 of them played');
    expect(syncFindingSubject(finding({ ...noValue, kind: 'SERIES_GAMES_DO_NOT_FIT', match }))).toBe('Round 1, match 3, over 2 legs');
  });

  it('falls back to the event, then the Provider, then nothing', () => {
    const noValue = { providerValue: null, providerValueName: null };
    expect(syncFindingSubject(finding({ ...noValue, sportEvent: { id: 'event-1', name: 'Masters Tournament', weekName: null } }))).toBe('Masters Tournament');
    expect(syncFindingSubject(finding(noValue))).toBe('BALLDONTLIE');
    expect(syncFindingSubject(finding({ ...noValue, provider: null }))).toBeNull();
  });
});

describe('syncFindingTitle', () => {
  it('reads the kind\'s words, then what it is about, or the kind alone when it is about nothing', () => {
    expect(syncFindingTitle(finding())).toBe('Tournament name not matched to a slot · The 2027 New Open (the new open)');
    expect(syncFindingTitle(finding({ kind: 'SEASON_MISSING', providerValue: null, providerValueName: null, provider: null }))).toBe('No Season to sync');
  });
});

describe('syncFindingReason', () => {
  it('reads the reason\'s code then its words, with the count it carries, and nothing for a finding with no reason', () => {
    expect(syncFindingReason({ reason: 'SEASON_NOT_AT_TARGET', reasonCount: null })).toBe('SEASON_NOT_AT_TARGET: A Season the provider league being switched to has no id for');
    expect(syncFindingReason({ reason: 'GAME_AMBIGUOUS_ON_DAY', reasonCount: 3 })).toBe('GAME_AMBIGUOUS_ON_DAY: More than one game of its two teams on its day (3)');
    expect(syncFindingReason({ reason: null, reasonCount: null })).toBeNull();
  });
});
