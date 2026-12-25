import { ProviderSeasonType, StartPrecision } from '@poolmaster/shared/domain';
import { gamePlaceOf, POSTSEASON_FLAG_REQUEST, seasonTypeReads, slotPlaysOf } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/provider-slot-places';
import { NFL_GAMES_ENDPOINT } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nfl-contract';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import { soccerMatchweekEndpoint } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/soccer-contract';
import { WORLD_CUP_MATCHES_ENDPOINT } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/fifa-world-cup-contract';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import { post, reg } from '../../../support/provider-places';

const SOCCER_MATCHWEEKS = soccerMatchweekEndpoint(BALLDONTLIE_PATHS.epl);

// The adapter's one reduction of a game to the place the vendor puts it in (#2005, #2442), and
// the reads that ask an endpoint for the season types a league's slot mappings name.

describe('gamePlaceOf (#2182)', () => {
  it('reads a game\'s place from its league\'s endpoint row: the NFL\'s postseason flag as its season type with its week, a Premier League match\'s round in the regular season', () => {
    const state = CompetitionStatusState.SCHEDULED;
    expect(gamePlaceOf(NFL_GAMES_ENDPOINT, { week: 12, postseason: false, status_state: state })).toEqual(reg(12));
    expect(gamePlaceOf(NFL_GAMES_ENDPOINT, { week: 2, postseason: true, status_state: state })).toEqual(post(2));
    expect(gamePlaceOf(SOCCER_MATCHWEEKS, { round_number: 11, status_state: state })).toEqual(reg(11));
  });

  it('gives no place to a game that names no place or no season type its row spells, so no slot can take it', () => {
    const state = CompetitionStatusState.SCHEDULED;
    expect(gamePlaceOf(NFL_GAMES_ENDPOINT, { postseason: false, status_state: state })).toBeNull();
    expect(gamePlaceOf(NFL_GAMES_ENDPOINT, { week: 3, status_state: state })).toBeNull();
    expect(gamePlaceOf(SOCCER_MATCHWEEKS, { round_number: null, status_state: state })).toBeNull();
  });

  it('reads a place held in a field of the game\'s place object where the row names one (the World Cup\'s stage order, 10h.3a), and gives no place when that object or field is missing', () => {
    const state = CompetitionStatusState.SCHEDULED;
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, { stage: { order: 3 }, group: null, status_state: state })).toEqual(post(3));
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, { stage: {}, status_state: state })).toBeNull();
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, { status_state: state })).toBeNull();
    expect(gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, { stage: { order: 1 }, group: { name: 'A' }, status_state: state })).toBeNull();
  });
});

describe('slotPlaysOf', () => {
  it('gives each place once, with its games\' earliest and latest start, the earliest place first', () => {
    const timed = (iso: string) => ({ at: new Date(iso), precision: StartPrecision.DATE_TIME });
    expect(slotPlaysOf([
      { place: post(2), start: timed('2027-01-17T21:00:00Z') },
      { place: post(1), start: timed('2027-01-11T01:00:00Z') },
      { place: post(1), start: timed('2027-01-10T18:00:00Z') },
      { place: post(2), start: timed('2027-01-16T21:00:00Z') },
    ])).toEqual([
      { place: post(1), startsAt: new Date('2027-01-10T18:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-01-11T01:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME },
      { place: post(2), startsAt: new Date('2027-01-16T21:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2027-01-17T21:00:00Z'), endsAtPrecision: StartPrecision.DATE_TIME },
    ]);
  });

  it('gives no play for no games', () => {
    expect(slotPlaysOf([])).toEqual([]);
  });
});

describe('seasonTypeReads (#2442)', () => {
  const list = NFL_GAMES_ENDPOINT.seasonTypeRequest;

  it('asks a list parameter for every mapped season type the endpoint spells, in one read', () => {
    expect(seasonTypeReads(list, [ProviderSeasonType.REGULAR_SEASON, ProviderSeasonType.POSTSEASON]))
      .toEqual([{ query: { 'season_types[]': [2, 3] }, seasonType: null }]);
    expect(seasonTypeReads(list, [ProviderSeasonType.POSTSEASON])).toEqual([{ query: { 'season_types[]': [3] }, seasonType: ProviderSeasonType.POSTSEASON }]);
  });

  it('asks a single-value parameter once for each mapped season type, and never for one the league\'s mappings leave out', () => {
    expect(seasonTypeReads(POSTSEASON_FLAG_REQUEST, [ProviderSeasonType.POSTSEASON])).toEqual([{ query: { postseason: true }, seasonType: ProviderSeasonType.POSTSEASON }]);
    expect(seasonTypeReads(POSTSEASON_FLAG_REQUEST, [ProviderSeasonType.REGULAR_SEASON, ProviderSeasonType.POSTSEASON])).toEqual([
      { query: { postseason: false }, seasonType: ProviderSeasonType.REGULAR_SEASON },
      { query: { postseason: true }, seasonType: ProviderSeasonType.POSTSEASON },
    ]);
  });

  it('reads nothing where no mapped season type is one the endpoint spells, and reads an endpoint with no season-type filter once, unfiltered', () => {
    expect(seasonTypeReads(list, [])).toEqual([]);
    expect(seasonTypeReads(POSTSEASON_FLAG_REQUEST, [ProviderSeasonType.PLAY_IN])).toEqual([]);
    expect(seasonTypeReads(undefined, [ProviderSeasonType.POSTSEASON])).toEqual([{ query: {}, seasonType: null }]);
  });
});
