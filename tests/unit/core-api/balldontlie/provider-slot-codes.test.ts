import { gameSlotCodeOf, ProviderSeasonType, providerSlotCode, slotPlaysOf } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/provider-slot-codes';
import { NFL_GAMES_ENDPOINT } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nfl-contract';
import { EPL_MATCHES_ENDPOINT } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/soccer-contract';
import { WORLD_CUP_MATCHES_ENDPOINT } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/fifa-world-cup-contract';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';

// The adapter's one reduction of a game to the code the vendor names its place by (#2005).

describe('providerSlotCode', () => {
  it('names a game by its season type and the vendor\'s own week or round', () => {
    expect(providerSlotCode(ProviderSeasonType.REGULAR_SEASON, 5)).toBe('REG:5');
    expect(providerSlotCode(ProviderSeasonType.POSTSEASON, 0)).toBe('POST:0');
  });
});

describe('gameSlotCodeOf (#2182)', () => {
  it('builds a game\'s code from its league\'s endpoint row: the NFL\'s postseason flag spelled REG or POST with its week, a Premier League match\'s round in the regular season', () => {
    const state = CompetitionStatusState.SCHEDULED;
    expect(gameSlotCodeOf(NFL_GAMES_ENDPOINT, { week: 12, postseason: false, status_state: state })).toBe('REG:12');
    expect(gameSlotCodeOf(NFL_GAMES_ENDPOINT, { week: 2, postseason: true, status_state: state })).toBe('POST:2');
    expect(gameSlotCodeOf(EPL_MATCHES_ENDPOINT, { round_number: 11, status_state: state })).toBe('REG:11');
  });

  it('gives no code to a game that names no place or no season type its row spells, so no slot can take it', () => {
    const state = CompetitionStatusState.SCHEDULED;
    expect(gameSlotCodeOf(NFL_GAMES_ENDPOINT, { postseason: false, status_state: state })).toBeNull();
    expect(gameSlotCodeOf(NFL_GAMES_ENDPOINT, { week: 3, status_state: state })).toBeNull();
    expect(gameSlotCodeOf(EPL_MATCHES_ENDPOINT, { round_number: null, status_state: state })).toBeNull();
  });

  it('reads a place held in a field of the game\'s place object where the row names one (the World Cup\'s stage order, 10h.3a), and gives no code when that object or field is missing', () => {
    const state = CompetitionStatusState.SCHEDULED;
    expect(gameSlotCodeOf(WORLD_CUP_MATCHES_ENDPOINT, { stage: { order: 3 }, group: null, status_state: state })).toBe('POST:3');
    expect(gameSlotCodeOf(WORLD_CUP_MATCHES_ENDPOINT, { stage: {}, status_state: state })).toBeNull();
    expect(gameSlotCodeOf(WORLD_CUP_MATCHES_ENDPOINT, { status_state: state })).toBeNull();
    expect(gameSlotCodeOf(WORLD_CUP_MATCHES_ENDPOINT, { stage: { order: 1 }, group: { name: 'A' }, status_state: state })).toBeNull();
  });
});

describe('slotPlaysOf', () => {
  it('gives each code once, with its games\' earliest and latest start, the earliest code first', () => {
    const at = (iso: string) => Date.parse(iso);
    expect(slotPlaysOf([
      { code: 'POST:2', start: at('2027-01-17T21:00:00Z') },
      { code: 'POST:1', start: at('2027-01-11T01:00:00Z') },
      { code: 'POST:1', start: at('2027-01-10T18:00:00Z') },
      { code: 'POST:2', start: at('2027-01-16T21:00:00Z') },
    ])).toEqual([
      { code: 'POST:1', startsAt: new Date('2027-01-10T18:00:00Z'), endsAt: new Date('2027-01-11T01:00:00Z') },
      { code: 'POST:2', startsAt: new Date('2027-01-16T21:00:00Z'), endsAt: new Date('2027-01-17T21:00:00Z') },
    ]);
  });

  it('gives no play for no games', () => {
    expect(slotPlaysOf([])).toEqual([]);
  });
});
