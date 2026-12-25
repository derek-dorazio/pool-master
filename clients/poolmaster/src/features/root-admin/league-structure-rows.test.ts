import { describe, expect, it } from 'vitest';
import type { SportLeaguePhaseDefinitionDto } from '@/lib/api';
import { competitionCodesText, mappingText, periodsText, phaseSlotCount, providerCodeText, seriesText, slotRowsOf } from './league-structure-rows';

// The Structure tab's words for a slot (#2002): its name, series and provider mappings.

describe('league structure rows', () => {
  it('says a single game alone, and a series or legs with their games', () => {
    expect(seriesText({ seriesFormat: 'SINGLE_GAME', seriesGames: 1 })).toBe('Single game');
    expect(seriesText({ seriesFormat: 'AGGREGATE', seriesGames: 2 })).toBe('Aggregate · 2 games');
  });

  it('writes a mapping as its provider and league, how it matches, and its value when it has one', () => {
    const mapping = {
      id: 'm', providerId: 'p', providerName: 'BALLDONTLIE', providerLeagueCode: 'pga', providerLeagueName: 'PGA TOUR', matchType: 'NAME_PATTERN', providerValue: 'masters tournament', providerSeasonPlace: null,
    } as const;
    expect(mappingText(mapping)).toBe('BALLDONTLIE pga · Name pattern masters tournament');
  });

  it('writes a season place mapping as its season type and the provider\'s week or round, or the season type alone', () => {
    const mapping = { id: 'm', providerId: 'p', providerName: 'BALLDONTLIE', providerLeagueCode: 'nba', providerLeagueName: 'NBA', matchType: 'SEASON_PLACE', providerValue: null } as const;
    expect(mappingText({ ...mapping, providerSeasonPlace: { seasonType: 'POSTSEASON', place: 3 } })).toBe('BALLDONTLIE nba · Season place Postseason · 3');
    expect(mappingText({ ...mapping, providerSeasonPlace: { seasonType: 'PLAY_IN', place: null } })).toBe('BALLDONTLIE nba · Season place Play-in');
  });

  it('writes a position\'s provider code as its provider and league, then the code the feed sends', () => {
    expect(providerCodeText({ provider: 'BALLDONTLIE', providerLeagueCode: 'nfl', providerLeagueName: 'NFL', providerCode: 'QB' })).toBe('BALLDONTLIE nfl · QB');
  });

  it('says what a game is played in with how many, and that a game kept by no period has none', () => {
    expect(periodsText({ periodUnit: 'QUARTER', periodCount: 4 })).toBe('Quarters · 4');
    expect(periodsText({ periodUnit: null, periodCount: null })).toBe('No periods');
    expect(periodsText({ periodUnit: 'QUARTER', periodCount: null })).toBe('No periods');
  });

  it('flattens phases and their competitions into slot rows that carry their phase and competition code, in the order given', () => {
    const final: SportLeaguePhaseDefinitionDto['competitions'][number]['slots'][number] = {
      id: 's', key: 'FINAL', slotKind: 'FINAL', weekNumber: null, name: null, awardsTrophy: true, squaresEligible: true, isNeutralSite: true,
      seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
      matchFormat: 'HEAD_TO_HEAD', canEndTied: false, periodUnit: 'QUARTER', periodCount: 4, providerMappings: [],
    };
    const phases: SportLeaguePhaseDefinitionDto[] = [
      { id: 'a', phase: 'REGULAR', isSynced: true, competitions: [{ id: 'ca', code: 'REGULAR', orderIndex: 1, conferenceId: null, eventGrouping: 'EVENT_PER_SLOT', fieldSource: 'FEED', slots: [] }] },
      {
        id: 'b', phase: 'POSTSEASON', isSynced: true, competitions: [
          { id: 'cb', code: 'BOWLS', orderIndex: 1, conferenceId: null, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', slots: [{ ...final, id: 'bowl', key: 'BOWL' }] },
          { id: 'cc', code: 'CFP', orderIndex: 2, conferenceId: null, eventGrouping: 'ONE_EVENT', fieldSource: 'SEATS', slots: [final] },
        ],
      },
    ];
    expect(slotRowsOf(phases).map((row) => [row.phase, row.competitionCode, row.key])).toEqual([['POSTSEASON', 'BOWLS', 'BOWL'], ['POSTSEASON', 'CFP', 'FINAL']]);
    expect(phases.map((phase) => [competitionCodesText(phase), phaseSlotCount(phase)])).toEqual([['REGULAR', 0], ['BOWLS, CFP', 2]]);
  });
});
