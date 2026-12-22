import { ProviderEventIdKind, ProviderCode, StartPrecision } from '@poolmaster/shared/domain';
import { CompetitionFormat, GameSideStatus, Sport } from '../../../../packages/shared/domain';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import {
  pgaTournamentCompetitorListSchema,
  pgaPlayerListSchema,
  pgaTournamentListSchema,
  pgaTournamentResultListSchema,
  type PgaTournament,
  type PgaTournamentResult,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/pga-contract';
import {
  fieldPlayerIds,
  isClassifiedTournament,
  isTournamentFinal,
  requireStrokePlay,
  toFieldParticipants,
  toGolfRoundUpdates,
  toSportEvent,
  toTourParticipant,
  UnsupportedPgaFormatError,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/pga-mapping';
import { expectDefined } from '../../../support/expect-defined';
import { readBalldontlieFixture, readRecordedResponse } from '../../../support/balldontlie-vendor-spec';
import { vendor } from '../../../support/provider-places';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';

const tournaments = pgaTournamentListSchema.parse(readBalldontlieFixture('pga', 'tournaments-2026.json')).data;
const tournament = (id: number): PgaTournament => expectDefined(tournaments.find((entry) => entry.id === id));
const wyndham = tournament(40);
const bmw = tournament(41);
const liveResults = pgaTournamentResultListSchema.parse(readBalldontlieFixture('pga', 'tournament-results-41-live.json')).data;
const finalResults = pgaTournamentResultListSchema.parse(readBalldontlieFixture('pga', 'tournament-results-40-final.json')).data;
const resultFor = (results: PgaTournamentResult[], playerId: number) =>
  expectDefined(results.find((result) => result.competitor.player?.id === playerId));

describe('BALLDONTLIE PGA tournament to sport event', () => {
  it('maps a final tournament with its course, place, dates and rounds', () => {
    expect(toSportEvent(wyndham, Sport.GOLF, BALLDONTLIE_PATHS.pga.tournaments)).toEqual({
      externalId: '40',
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: 'Wyndham Championship',
      venue: 'Sedgefield Country Club',
      location: 'Greensboro, North Carolina, United States of America',
      startDate: new Date('2026-08-06T00:00:00.000Z'),
      end: { at: new Date('2026-08-09T00:00:00.000Z'), precision: StartPrecision.DATE },
      rounds: 4,
      format: CompetitionFormat.INDIVIDUAL_SCORE,
      providerSlots: [
        { place: vendor('40'), startsAt: new Date('2026-08-06T00:00:00.000Z'), startsAtPrecision: StartPrecision.DATE, endsAt: new Date('2026-08-09T00:00:00.000Z'), endsAtPrecision: StartPrecision.DATE },
      ],
    });
  });

  it('leaves the round count, end date, venue and place unset when the vendor has none yet', () => {
    const bare: PgaTournament = { ...tournament(42), rounds: [], end_date: null, course_name: null, city: null, state: null, country: null };
    const event = toSportEvent(bare, Sport.GOLF, BALLDONTLIE_PATHS.pga.tournaments);
    expect(event.rounds).toBeUndefined();
    expect(event.end).toBeUndefined();
    expect(event.venue).toBeUndefined();
    expect(event.location).toBeUndefined();
  });

  it('refuses a tournament whose lifecycle the vendor marks unknown as not safely classifiable', () => {
    const unknown = tournament(43);
    expect(isClassifiedTournament(unknown)).toBe(false);
    expect(isClassifiedTournament(bmw)).toBe(true);
    expect(() => toSportEvent(unknown, Sport.GOLF, BALLDONTLIE_PATHS.pga.tournaments)).toThrow(BalldontlieContractError);
  });

  it('accepts only individual stroke play for scoring and names the format it refused', () => {
    expect(() => requireStrokePlay(bmw)).not.toThrow();
    expect(() => requireStrokePlay(tournament(44))).toThrow(new UnsupportedPgaFormatError(44, 'TEAM_STROKE'));
    expect(() => requireStrokePlay({ ...bmw, format_type: null })).toThrow('BALLDONTLIE tournament 41 is of no stated format; only STROKE_PLAY tournaments can be scored.');
  });

  it('names each tournament\'s format as the feed states it, so a team stroke play tournament reads as team stroke play and no stated format as another format', () => {
    const formatOf = (format_type: PgaTournament['format_type']) => toSportEvent({ ...bmw, format_type }, Sport.GOLF, BALLDONTLIE_PATHS.pga.tournaments).format;
    expect(toSportEvent(tournament(44), Sport.GOLF, BALLDONTLIE_PATHS.pga.tournaments).format).toBe(CompetitionFormat.TEAM_SCORE);
    expect(formatOf('STROKE_PLAY')).toBe(CompetitionFormat.INDIVIDUAL_SCORE);
    expect(formatOf('MATCH_PLAY')).toBe(CompetitionFormat.INDIVIDUAL_MATCH);
    expect(formatOf('TEAM_STROKE')).toBe(CompetitionFormat.TEAM_SCORE);
    expect(formatOf('TEAM_CUP')).toBe(CompetitionFormat.TEAM_MATCH);
    expect(formatOf('UNKNOWN_SPECIAL_FORMAT')).toBe(CompetitionFormat.OTHER);
    expect(formatOf(null)).toBe(CompetitionFormat.OTHER);
  });
});

describe('BALLDONTLIE PGA field to participants', () => {
  const competitors = pgaTournamentCompetitorListSchema.parse(readBalldontlieFixture('pga', 'tournament-competitors-41.json')).data;

  it('makes one active golfer per PLAYER competitor, keyed by the vendor player id, with the world ranking given', () => {
    const rankings = new Map<number, number | null>([[185, 1], [75, 9], [10, null]]);
    const participants = toFieldParticipants(competitors, rankings, Sport.GOLF, BALLDONTLIE_PATHS.pga.competitors);

    expect(participants.map((participant) => [participant.externalId, participant.ranking])).toEqual([
      ['10', undefined],
      ['75', 9],
      ['185', 1],
      ['3', undefined],
    ]);
    expect(participants[2]).toEqual({
      externalId: '185',
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: 'Scottie Scheffler',
      firstName: 'Scottie',
      lastName: 'Scheffler',
      nationality: 'USA',
      ranking: 1,
    });
  });

  it('leaves pairings, teams and cup teams out of a field and out of the ranking lookup', () => {
    const pairing = pgaTournamentCompetitorListSchema.parse(readBalldontlieFixture('pga', 'doc-example-tournament-competitors.json')).data;
    expect(toFieldParticipants(pairing, new Map(), Sport.GOLF, BALLDONTLIE_PATHS.pga.competitors)).toEqual([]);
    expect(fieldPlayerIds(pairing, BALLDONTLIE_PATHS.pga.competitors)).toEqual([]);
    expect(fieldPlayerIds(competitors, BALLDONTLIE_PATHS.pga.competitors)).toEqual([10, 75, 185, 3]);
  });

  it('refuses a PLAYER competitor that carries no player', () => {
    const broken = [{ ...competitors[0], player: null }];
    expect(() => toFieldParticipants(broken, new Map(), Sport.GOLF, BALLDONTLIE_PATHS.pga.competitors)).toThrow('competitor 5101 is a PLAYER with no player');
    expect(() => fieldPlayerIds(broken, BALLDONTLIE_PATHS.pga.competitors)).toThrow(BalldontlieContractError);
  });

  it('leaves names and nationality unset where the vendor has none', () => {
    const [first] = competitors;
    const anonymous = [{ ...first, player: { ...expectDefined(first.player), first_name: null, last_name: null, country_code: null } }];
    const [participant] = toFieldParticipants(anonymous, new Map(), Sport.GOLF, BALLDONTLIE_PATHS.pga.competitors);
    expect(participant.firstName).toBeUndefined();
    expect(participant.lastName).toBeUndefined();
    expect(participant.nationality).toBeUndefined();
  });

  it('maps a tour golfer with whether they are active and their world ranking', () => {
    const player = { id: 901, first_name: 'Retired', last_name: 'Golfer', display_name: 'Retired Golfer', country: null, country_code: null, owgr: null, active: false };
    expect(toTourParticipant(player, Sport.GOLF)).toMatchObject({ externalId: '901', name: 'Retired Golfer', status: 'WITHDRAWN', ranking: undefined });
    expect(toTourParticipant({ ...player, owgr: 12, active: true }, Sport.GOLF)).toMatchObject({ status: 'ACTIVE', ranking: 12 });
  });

  it('maps a tour golfer the vendor sends with only an id and a name as active, unranked and unnamed beyond that, since the list is read with active=true', () => {
    expect(toTourParticipant({ id: 902, display_name: 'Bare Golfer' }, Sport.GOLF)).toMatchObject({
      externalId: '902', name: 'Bare Golfer', status: 'ACTIVE', ranking: undefined, firstName: undefined, lastName: undefined, nationality: undefined,
    });
  });
});

describe('BALLDONTLIE PGA results to golf round updates', () => {
  it('marks rounds before the current one FINISHED and the current one still being played (no side status) with the holes played', () => {
    const updates = toGolfRoundUpdates(bmw, [resultFor(liveResults, 185)], BALLDONTLIE_PATHS.pga.results);
    expect(updates).toEqual([
      { participantExternalId: '185', round: 1, strokes: 65, scoreToPar: -5, place: { position: 1, tied: false }, status: GameSideStatus.FINISHED },
      { participantExternalId: '185', round: 2, strokes: 66, scoreToPar: -4, place: { position: 1, tied: false }, status: GameSideStatus.FINISHED },
      { participantExternalId: '185', round: 3, strokes: 67, scoreToPar: -3, place: { position: 1, tied: false }, status: null, thru: 12 },
    ]);
  });

  it('reads thru "F" as the current round finished', () => {
    const updates = toGolfRoundUpdates(bmw, [resultFor(liveResults, 75)], BALLDONTLIE_PATHS.pga.results);
    expect(updates.at(-1)).toEqual({ participantExternalId: '75', round: 3, strokes: 67, scoreToPar: -3, place: { position: 2, tied: true }, status: GameSideStatus.FINISHED });
  });

  it('reads a back-nine start ("4*") as four holes played, keeping a par-relative score that has no strokes yet', () => {
    const updates = toGolfRoundUpdates(bmw, [resultFor(liveResults, 3)], BALLDONTLIE_PATHS.pga.results);
    expect(updates.at(-1)).toEqual({ participantExternalId: '3', round: 3, strokes: null, scoreToPar: 0, place: { position: 2, tied: true }, status: null, thru: 4 });
  });

  it('reads a hole count as the round under way through those holes, leaving how many a round has to its slot, and a missing thru as under way', () => {
    const scheffler = resultFor(liveResults, 185);
    expect(toGolfRoundUpdates(bmw, [{ ...scheffler, thru: '18' }], BALLDONTLIE_PATHS.pga.results).at(-1)).toMatchObject({ status: null, thru: 18 });
    expect(toGolfRoundUpdates(bmw, [{ ...scheffler, thru: '19' }], BALLDONTLIE_PATHS.pga.results).at(-1)).toMatchObject({ status: null, thru: 19 });
    const noThru = toGolfRoundUpdates(bmw, [{ ...scheffler, thru: null }], BALLDONTLIE_PATHS.pga.results).at(-1);
    expect(noThru).toEqual({ participantExternalId: '185', round: 3, strokes: 67, scoreToPar: -3, place: { position: 1, tied: false }, status: null });
  });

  it('carries the place a position states on each of the golfer\'s rounds, tied when it shows a "T", and none for a golfer with no position yet', () => {
    const scheffler = resultFor(liveResults, 185);
    const places = (position: string | null) => toGolfRoundUpdates(bmw, [{ ...scheffler, position }], BALLDONTLIE_PATHS.pga.results).map((update) => update.place);
    expect(places('7')).toEqual([{ position: 7, tied: false }, { position: 7, tied: false }, { position: 7, tied: false }]);
    expect(places('T12')).toEqual([{ position: 12, tied: true }, { position: 12, tied: true }, { position: 12, tied: true }]);
    expect(places(null)).toEqual([undefined, undefined, undefined]);
  });

  it('marks a golfer who missed the cut on their last played round and sends no unplayed rounds', () => {
    expect(toGolfRoundUpdates(bmw, [resultFor(liveResults, 10)], BALLDONTLIE_PATHS.pga.results)).toEqual([
      { participantExternalId: '10', round: 1, strokes: 74, scoreToPar: 4, status: GameSideStatus.FINISHED },
      { participantExternalId: '10', round: 2, strokes: 73, scoreToPar: 3, status: GameSideStatus.FINISHED, missedCut: true },
    ]);
  });

  it('marks a withdrawal DID_NOT_FINISH and a disqualification DISQUALIFIED on the last played round', () => {
    const henley = resultFor(finalResults, 75);
    expect(toGolfRoundUpdates(wyndham, [henley], BALLDONTLIE_PATHS.pga.results).map((update) => update.status)).toEqual([
      GameSideStatus.FINISHED,
      GameSideStatus.DID_NOT_FINISH,
    ]);
    expect(toGolfRoundUpdates(wyndham, [{ ...henley, position: 'DQ' }], BALLDONTLIE_PATHS.pga.results).at(-1)?.status).toBe(GameSideStatus.DISQUALIFIED);
  });

  it('reads a golfer with no position yet, or a tied place, as still in it', () => {
    const scheffler = resultFor(liveResults, 185);
    const statuses = (position: string | null) => toGolfRoundUpdates(bmw, [{ ...scheffler, position }], BALLDONTLIE_PATHS.pga.results).map((update) => update.status);
    expect(statuses(null)).toEqual(statuses('1'));
    expect(statuses('T12')).toEqual(statuses('1'));
    expect(toGolfRoundUpdates(bmw, [{ ...scheffler, position: null }], BALLDONTLIE_PATHS.pga.results).some((update) => update.missedCut)).toBe(false);
  });

  it('refuses a position that is neither a place nor CUT, WD or DQ, rather than reading the golfer as still playing', () => {
    const scheffler = resultFor(liveResults, 185);
    for (const position of ['MDF', 'W/D', 'DNS']) {
      expect(() => toGolfRoundUpdates(bmw, [{ ...scheffler, position }], BALLDONTLIE_PATHS.pga.results)).toThrow(`position "${position}" is neither a place nor one of CUT, WD, DQ`);
    }
  });

  it('marks every round FINISHED once the tournament is final', () => {
    const updates = toGolfRoundUpdates(wyndham, [resultFor(finalResults, 10)], BALLDONTLIE_PATHS.pga.results);
    expect(updates.map((update) => [update.round, update.status, update.strokes, update.scoreToPar])).toEqual([
      [1, GameSideStatus.FINISHED, 64, -6],
      [2, GameSideStatus.FINISHED, 66, -4],
      [3, GameSideStatus.FINISHED, 67, -3],
      [4, GameSideStatus.FINISHED, 67, -3],
    ]);
  });

  it('works a round\'s score to par out from the course par when the vendor leaves it null', () => {
    const scheffler = resultFor(liveResults, 185);
    const noRelative = { ...scheffler, rounds: scheffler.rounds.map((round) => ({ ...round, par_relative_score: null })) };
    expect(toGolfRoundUpdates(bmw, [noRelative], BALLDONTLIE_PATHS.pga.results).map((update) => update.scoreToPar)).toEqual([-5, -4, -3]);
  });

  it('refuses a round with no score to par when no single course par can give one', () => {
    const scheffler = resultFor(liveResults, 185);
    const noRelative = { ...scheffler, rounds: scheffler.rounds.slice(0, 1).map((round) => ({ ...round, par_relative_score: null })) };
    const twoCourses: PgaTournament = { ...bmw, courses: [...bmw.courses, ...bmw.courses] };
    expect(() => toGolfRoundUpdates(twoCourses, [noRelative], BALLDONTLIE_PATHS.pga.results)).toThrow('round 1 has no par_relative_score and no single course par to work it out from');
    const noPar: PgaTournament = { ...bmw, courses: [{ ...bmw.courses[0], course: { par: null } }] };
    expect(() => toGolfRoundUpdates(noPar, [noRelative], BALLDONTLIE_PATHS.pga.results)).toThrow(BalldontlieContractError);
    const parMissing: PgaTournament = { ...bmw, courses: [{ ...bmw.courses[0], course: {} }] };
    expect(() => toGolfRoundUpdates(parMissing, [noRelative], BALLDONTLIE_PATHS.pga.results)).toThrow(BalldontlieContractError);
  });

  it('refuses a thru value that is neither "F" nor a hole count', () => {
    const scheffler = resultFor(liveResults, 185);
    expect(() => toGolfRoundUpdates(bmw, [{ ...scheffler, thru: 'TEE 10:40' }], BALLDONTLIE_PATHS.pga.results)).toThrow('thru "TEE 10:40" is neither "F" nor a hole count');
  });

  it('refuses a score for a round after the golfer\'s current round', () => {
    const scheffler = resultFor(liveResults, 185);
    expect(() => toGolfRoundUpdates(bmw, [{ ...scheffler, current_round: 2 }], BALLDONTLIE_PATHS.pga.results)).toThrow('has a score for round 3, after their current round 2');
  });

  it('refuses a non-PLAYER row and a PLAYER row with no player in stroke-play results', () => {
    const teamRows = pgaTournamentResultListSchema.parse(readBalldontlieFixture('pga', 'doc-example-tournament-results.json')).data;
    expect(() => toGolfRoundUpdates(bmw, teamRows, BALLDONTLIE_PATHS.pga.results)).toThrow('a STROKE_PLAY result has a TEAM competitor (62906)');
    const scheffler = resultFor(liveResults, 185);
    expect(() => toGolfRoundUpdates(bmw, [{ ...scheffler, competitor: { ...scheffler.competitor, player: null } }], BALLDONTLIE_PATHS.pga.results))
      .toThrow('is a PLAYER with no player');
  });

  it('maps a whole live leaderboard in result order, ignoring rounds not yet started', () => {
    const updates = toGolfRoundUpdates(bmw, liveResults, BALLDONTLIE_PATHS.pga.results);
    expect(updates).toHaveLength(3 + 3 + 3 + 2);
    expect(new Set(updates.map((update) => update.participantExternalId))).toEqual(new Set(['185', '75', '3', '10']));
  });
});

describe('PGA TOUR tournaments and players as the live feed sends them (recorded, #2797)', () => {
  it('makes an event of every recorded 2025 tournament, each one final', () => {
    const recorded = pgaTournamentListSchema.parse(readRecordedResponse('pga', 'recorded-tournaments-2025.json')).data;
    expect(recorded).toHaveLength(50);
    expect(recorded.every(isClassifiedTournament)).toBe(true);
    expect(recorded.map((each) => toSportEvent(each, Sport.GOLF, BALLDONTLIE_PATHS.pga.tournaments).externalId)).toHaveLength(50);
    expect(recorded.every(isTournamentFinal)).toBe(true);
  });

  it('reads every recorded active player as an active golfer', () => {
    const players = pgaPlayerListSchema.parse(readRecordedResponse('pga', 'recorded-players.json')).data;
    expect(players.map((player) => toTourParticipant(player, Sport.GOLF).status)).toEqual(players.map(() => 'ACTIVE'));
  });
});
