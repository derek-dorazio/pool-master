/**
 * A sport league's structure in its one order (#2002, #2153): phases as a Season plays them, each
 * phase's competitions by their order, slots in play order, mappings by provider then the order the sync tries them; and the DTO the API sends.
 */
import { expect } from '@jest/globals';
import {
  CompetitionFieldSource,
  EventGrouping,
  LeaguePhase,
  orderSportLeagueStructure,
  SeriesFormat,
  MatchFormat,
  PeriodUnit,
  SlotKind,
  SlotPairing,
  SlotProviderMatchType,
  ProviderSeasonType,
  type ProviderSeasonPlace,
  type SlotProviderMappingDefinition,
  type SportLeagueCompetitionDefinition,
  type SportLeaguePhaseDefinition,
  type SportLeagueSlotDefinition,
} from '@poolmaster/shared/domain';
import { SportLeagueStructureResponseSchema } from '@poolmaster/shared/dto/sport-catalog.dto';
import { mapSportLeagueStructureToDto } from '../../../packages/core-api/src/mappers';

function slot(key: string, slotKind: SlotKind, overrides: Partial<SportLeagueSlotDefinition> = {}): SportLeagueSlotDefinition {
  return {
    id: `00000000-0000-4000-8000-${key.length.toString().padStart(12, '0')}`, key, slotKind, weekNumber: null, name: null, awardsTrophy: false, squaresEligible: false,
    isNeutralSite: false, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1, pairing: SlotPairing.FIXED,
    matchFormat: MatchFormat.HEAD_TO_HEAD, canEndTied: false, periodUnit: PeriodUnit.QUARTER, periodCount: 4, providerMappings: [], ...overrides,
  };
}

/** A slot mapping: a season place mapping takes its typed place, any other its value, if it has one. */
function mapping(providerName: string, matchType: SlotProviderMatchType, value: ProviderSeasonPlace | string | null): SlotProviderMappingDefinition {
  return {
    id: '00000000-0000-4000-8000-000000000001', providerId: '00000000-0000-4000-8000-000000000002', providerName,
    providerLeagueCode: 'nba', providerLeagueName: 'NBA', matchType,
    providerValue: typeof value === 'string' ? value : null,
    providerSeasonPlace: typeof value === 'string' ? null : value,
  };
}

const regularWeek = (place: number): ProviderSeasonPlace => ({ seasonType: ProviderSeasonType.REGULAR_SEASON, place });

function competition(code: string, orderIndex: number, slots: SportLeagueSlotDefinition[]): SportLeagueCompetitionDefinition {
  return { id: `00000000-0000-4000-8000-${String(orderIndex).padStart(12, '0')}`, code, orderIndex, conferenceId: null, eventGrouping: EventGrouping.ONE_EVENT, fieldSource: CompetitionFieldSource.FEED, slots };
}

/** A phase with one competition, coded as the phase, holding `slots`. */
function phase(value: LeaguePhase, slots: SportLeagueSlotDefinition[], competitions = [competition(value, 1, slots)]): SportLeaguePhaseDefinition {
  return { id: '00000000-0000-4000-8000-000000000003', phase: value, isSynced: true, competitions };
}

describe('orderSportLeagueStructure', () => {
  it('orders phases as a Season plays them: preseason, regular season, conference postseason, then postseason', () => {
    const { phases } = orderSportLeagueStructure([
      phase(LeaguePhase.POSTSEASON, []), phase(LeaguePhase.POSTSEASON_CONFERENCE, []), phase(LeaguePhase.PRESEASON, []), phase(LeaguePhase.REGULAR, []),
    ]);

    expect(phases.map((entry) => entry.phase)).toEqual([LeaguePhase.PRESEASON, LeaguePhase.REGULAR, LeaguePhase.POSTSEASON_CONFERENCE, LeaguePhase.POSTSEASON]);
  });

  it('orders a phase\'s competitions by their order index, not by code, and the slots within each', () => {
    const { phases } = orderSportLeagueStructure([phase(LeaguePhase.POSTSEASON, [], [
      competition('CFP', 2, [slot('FINAL', SlotKind.FINAL), slot('QUARTERFINAL', SlotKind.QUARTERFINAL)]),
      competition('BOWLS', 1, [slot('ROSE', SlotKind.TOURNAMENT), slot('ORANGE', SlotKind.TOURNAMENT)]),
    ])]);

    expect(phases[0]?.competitions.map((entry) => [entry.code, entry.slots.map((item) => item.key)])).toEqual([
      ['BOWLS', ['ORANGE', 'ROSE']],
      ['CFP', ['QUARTERFINAL', 'FINAL']],
    ]);
  });

  it('orders a phase\'s weeks by number, not by key, and its knockout rounds from the play-in to the final', () => {
    const { phases } = orderSportLeagueStructure([
      phase(LeaguePhase.REGULAR, [slot('WEEK_10', SlotKind.WEEK, { weekNumber: 10 }), slot('WEEK_2', SlotKind.WEEK, { weekNumber: 2 })]),
      phase(LeaguePhase.POSTSEASON, [slot('FINAL', SlotKind.FINAL), slot('PLAY_IN', SlotKind.PLAY_IN), slot('SEMIFINAL', SlotKind.SEMIFINAL), slot('THIRD_PLACE', SlotKind.THIRD_PLACE)]),
    ]);

    expect(phases.map((entry) => entry.competitions[0]?.slots.map((item) => item.key))).toEqual([
      ['WEEK_2', 'WEEK_10'],
      ['PLAY_IN', 'SEMIFINAL', 'THIRD_PLACE', 'FINAL'],
    ]);
  });

  it('orders undated tournaments by key, so the list is stable until a Season dates them', () => {
    const { phases } = orderSportLeagueStructure([phase(LeaguePhase.REGULAR, [slot('US_OPEN', SlotKind.TOURNAMENT), slot('MASTERS', SlotKind.TOURNAMENT)])]);

    expect(phases[0]?.competitions[0]?.slots.map((item) => item.key)).toEqual(['MASTERS', 'US_OPEN']);
  });

  it('orders a slot\'s mappings by provider, then season place before calendar week', () => {
    const { phases } = orderSportLeagueStructure([phase(LeaguePhase.REGULAR, [slot('WEEK_1', SlotKind.WEEK, {
      weekNumber: 1,
      providerMappings: [
        mapping('Second', SlotProviderMatchType.SEASON_PLACE, regularWeek(1)),
        mapping('First', SlotProviderMatchType.CALENDAR_WEEK, null),
        mapping('First', SlotProviderMatchType.SEASON_PLACE, regularWeek(1)),
      ],
    })])]);

    expect(phases[0]?.competitions[0]?.slots[0]?.providerMappings.map((entry) => [entry.providerName, entry.matchType])).toEqual([
      ['First', SlotProviderMatchType.SEASON_PLACE],
      ['First', SlotProviderMatchType.CALENDAR_WEEK],
      ['Second', SlotProviderMatchType.SEASON_PLACE],
    ]);
  });
});

describe('orderSportLeagueStructure, ties', () => {
  it('orders one provider\'s season place mappings by season type then place, and keeps two valueless ones level', () => {
    const { phases } = orderSportLeagueStructure([phase(LeaguePhase.REGULAR, [slot('WEEK_1', SlotKind.WEEK, {
      weekNumber: 1,
      providerMappings: [
        mapping('Only', SlotProviderMatchType.SEASON_PLACE, { seasonType: ProviderSeasonType.POSTSEASON, place: 1 }),
        mapping('Only', SlotProviderMatchType.CALENDAR_WEEK, null),
        mapping('Only', SlotProviderMatchType.SEASON_PLACE, regularWeek(2)),
        mapping('Only', SlotProviderMatchType.CALENDAR_WEEK, null),
      ],
    })])]);

    expect(phases[0]?.competitions[0]?.slots[0]?.providerMappings.map((entry) => entry.providerSeasonPlace)).toEqual([regularWeek(2), { seasonType: ProviderSeasonType.POSTSEASON, place: 1 }, null, null]);
  });

  it('orders one provider\'s season place mappings of one season type by place, and keeps two with no place level', () => {
    const playIn = { seasonType: ProviderSeasonType.PLAY_IN, place: null };
    const { phases } = orderSportLeagueStructure([phase(LeaguePhase.POSTSEASON, [slot('QUARTERFINAL', SlotKind.QUARTERFINAL, {
      providerMappings: [
        mapping('Only', SlotProviderMatchType.SEASON_PLACE, { seasonType: ProviderSeasonType.POSTSEASON, place: 3 }),
        mapping('Only', SlotProviderMatchType.SEASON_PLACE, playIn),
        mapping('Only', SlotProviderMatchType.SEASON_PLACE, { seasonType: ProviderSeasonType.POSTSEASON, place: 1 }),
        mapping('Only', SlotProviderMatchType.SEASON_PLACE, playIn),
      ],
    })])]);

    expect(phases[0]?.competitions[0]?.slots[0]?.providerMappings.map((entry) => entry.providerSeasonPlace)).toEqual([
      playIn,
      playIn,
      { seasonType: ProviderSeasonType.POSTSEASON, place: 1 },
      { seasonType: ProviderSeasonType.POSTSEASON, place: 3 },
    ]);
  });

  it('puts a dated week before an undated tournament in one phase, and orders two weeks by number before key', () => {
    const { phases } = orderSportLeagueStructure([phase(LeaguePhase.REGULAR, [
      slot('MASTERS', SlotKind.TOURNAMENT),
      slot('B_WEEK', SlotKind.WEEK, { weekNumber: 1 }),
      slot('A_WEEK', SlotKind.WEEK, { weekNumber: 2 }),
    ])]);

    expect(phases[0]?.competitions[0]?.slots.map((item) => item.key)).toEqual(['B_WEEK', 'A_WEEK', 'MASTERS']);
  });
});

describe('mapSportLeagueStructureToDto', () => {
  it('sends every field of every phase, competition, slot and mapping as the response schema describes them', () => {
    const structure = orderSportLeagueStructure([phase(LeaguePhase.POSTSEASON, [
      slot('FINAL', SlotKind.FINAL, { name: 'NBA Finals', seriesFormat: SeriesFormat.BEST_OF, seriesGames: 7, awardsTrophy: true, providerMappings: [mapping('BALLDONTLIE', SlotProviderMatchType.SEASON_PLACE, { seasonType: ProviderSeasonType.POSTSEASON, place: 5 })] }),
    ])]);

    const dto = mapSportLeagueStructureToDto(structure);

    expect(SportLeagueStructureResponseSchema.parse(dto)).toEqual(dto);
    expect(dto.phases[0]?.competitions[0]).toEqual(expect.objectContaining({ code: LeaguePhase.POSTSEASON, orderIndex: 1 }));
    expect(dto.phases[0]?.competitions[0]?.slots[0]).toEqual(expect.objectContaining({ name: 'NBA Finals', seriesGames: 7, providerMappings: [expect.objectContaining({ providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.POSTSEASON, place: 5 } })] }));
  });
});
