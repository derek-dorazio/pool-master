import type {
  FedFinalRefusalCode,
  FedGameStatusMove,
  FedGameStatusOutcome,
  MatchResultInput,
  MatchResultRecorded,
} from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { viaJobHandler, SYSTEM_START } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import {
  CodedError,
  BackgroundJobType,
  CompetitionFieldSource,
  ProviderSyncFindingKind,
  ProviderSyncFindingReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  AdminOverrideSubject,
  HomeAway,
  MatchStatus,
  PeriodKind,
  ProviderCode,
  ProviderGameState,
  SeriesFormat,
  SyncWriteSubject,
  type AdminOverrideScope,
  type BackgroundJobRequest,
  type SportEventRoundMatchResults,
  type StandingAdminOverride,
  type MatchPlace,
  type FedFactsWrite,
  isCodedError,
  AutoWriteFlag,
  SyncRowFailureReason,
} from '@poolmaster/shared/domain';
import type { GamePeriodScoreUpdate, GameScoreUpdate } from '@poolmaster/shared/dto';
import type { MatchStatusWrite, ProviderMappedGame, SportEventRoundMatchGameScoreWrite, SportEventRoundMatchGameSync } from '@poolmaster/shared/db';
import {
  countGameResultsDiffering,
  writeGameScores as writeScores,
  type GameScoreWriterDeps,
} from '../../../packages/core-api/src/modules/scoring-families/head-to-head/game-score-writer';
import { bracketMatches } from '../../support/bracket-fixtures';
import { bracketRoundSlots } from '../../support/round-slots';
import { expectDefined } from '../../support/expect-defined';
import { OVERRIDE_EVENT_ID, standingOverrideOn } from '../../support/standing-overrides';
import { fakeLogger } from '../../support/fake-logger';
import { testDomainEvents } from '../../support/domain-events';
import { homeAwayResult, MatchSide, type HomeAwayFields, withHomeAway } from '../../support/match-sides';
import { eventPagesClearJob } from '../../support/event-pages-jobs';
import { voidUnplayedGamePicksJob } from '../../support/slot-tiebreaker-jobs';
import { buildSportEventParticipant } from '../../factories';
import { writtenRowsOf, unreadGameOf } from '../../support/feed-rows';

// A provider's final for a match's Game is written through the admin's result path (#1496); a
// provider game id is the Game it is mapped to (#2007).
// Field rows `sep-<team>` play for participants `p-<team>`; the provider calls the teams `bdl-<team>`.

const EVENT_ID = 'event-1';
/** A league that plays single games in every round. */
const EVENT = { id: EVENT_ID, fieldSource: CompetitionFieldSource.FEED };

/** The provider game id each match's Game 1 is mapped to, by match id; null while it has none. */
const LINKS = new Map<string, string | null>();
beforeEach(() => LINKS.clear());

function linked(match: SportEventRoundMatchResults, providerGameId: string | null, overrides: HomeAwayFields & Partial<SportEventRoundMatchResults> = {}): SportEventRoundMatchResults {
  LINKS.set(match.id, providerGameId);
  return withHomeAway(match, overrides);
}

/** A match as a sync's write of one of its Games leaves it stored: that Game's status and each side's score, where it played and its shoot-out. */
function withWrittenGame(match: SportEventRoundMatchResults, write: SportEventRoundMatchGameScoreWrite): SportEventRoundMatchResults {
  return {
    ...match,
    games: match.games.map((stored) => (stored.id !== write.id ? stored : {
      ...stored,
      status: write.status,
      completedAt: write.completedAt,
      sides: write.sides.map(({ sideNumber, homeAway }) => ({ sideNumber, homeAway })),
      sideResults: write.sides.map((side) => ({
        sportEventRoundMatchSideId: `${match.id}-s${String(side.sideNumber)}`,
        sideNumber: side.sideNumber,
        score: side.score,
        position: null,
        startPosition: null,
        scoreToPar: null,
        periodsCompleted: null,
        status: null,
        periodScores: side.shootoutScore === null ? [] : [{ kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: side.shootoutScore }],
      })),
    })),
  };
}

/** Each Game score the syncs wrote, as `[Game id, status, [side 1's score and where it played, side 2's]]`. */
function scoresOf(applySync: jest.Mock<Promise<void>, [SportEventRoundMatchGameSync, (readonly BackgroundJobRequest[])?]>) {
  return applySync.mock.calls.flatMap(([sync]) => sync.scores.map((each) => [each.id, each.status, each.sides.map((side) => [side.score, side.homeAway])]));
}

function bracket(): SportEventRoundMatchResults[] {
  const [first, second, third] = bracketMatches(EVENT_ID, [
    { matchNumber: 1, round: 1, home: 'sep-KC', away: 'sep-BUF' },
    { matchNumber: 2, round: 1, home: 'sep-PHI', away: 'sep-DAL' },
    { matchNumber: 3, round: 2, home: null, away: null },
  ]);
  return [linked(first, 'g1'), linked(second, 'g2'), linked(third, 'g3')];
}

function game(providerGameId: string, home: string, away: string, homeScore: number | null, awayScore: number | null, state: ProviderGameState = ProviderGameState.FINAL): GameScoreUpdate {
  return { providerGameId, homeTeamExternalId: `bdl-${home}`, awayTeamExternalId: `bdl-${away}`, homeScore, awayScore, state };
}

/** A series game: `game`, numbered in its series. */
function nth(gameNumber: number, each: GameScoreUpdate): GameScoreUpdate {
  return { ...each, gameNumber };
}

/** The provider ids one sync mapped, as `[Game id, provider id]`. */
function mappedOf(applySync: jest.Mock<Promise<void>, [SportEventRoundMatchGameSync, (readonly BackgroundJobRequest[])?]>): [string, string][] {
  return applySync.mock.calls.flatMap(([sync]) => sync.mapped.map((each): [string, string] => [each.sportEventRoundMatchGameId, each.externalId]));
}

/** The codes the feed's batch answers a refused final with (`FedFinalRefusalCode`): a test queues one of them. */
const FED_FINAL_REFUSALS: readonly string[] = ['MATCH_SIDES_NOT_SET', 'MATCH_RESULT_INVALID', 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED', 'BRACKET_MATCH_NOT_FOUND', 'SPORT_EVENT_NOT_RELEASED', 'SPORT_EVENT_TAKES_NO_SCORES'] satisfies readonly FedFinalRefusalCode[];
function isFedFinalRefusal(code: string): code is FedFinalRefusalCode {
  return FED_FINAL_REFUSALS.includes(code);
}

/** What the status owner answers for one move, apart from the move itself. */
type FedAnswer = { written: { after: SportEventRoundMatchResults[]; wrote: EventWrite[]; decided: boolean } } | { refused: CodedError };

function writer(matches: SportEventRoundMatchResults[], unmappedTeams: readonly string[] = [], elsewhere: readonly ProviderMappedGame[] = [], standing: readonly StandingAdminOverride[] = []) {
  // Each final the sync's one batch (#3800) writes, as `[event, place, input, facts]`, read off its
  // match as the results before it in the batch answered it. A coded refusal a test queues
  // refuses that final, as the service answers it; any other error fails the batch.
  const recordResult = jest.fn<Promise<SportEventRoundMatchResults[]>, [string, MatchPlace, MatchResultInput, FedFactsWrite]>().mockResolvedValue([]);
  // What the batch's results report writing, beyond the result itself: a test sets a filled side (#3913).
  const resultsWrote: EventWrite[] = [];
  const recordResults: GameScoreWriterDeps['results']['recordResults'] = async (sportEventId, finals) => {
    const current = new Map(matches.map((match) => [match.id, match]));
    const recorded: MatchResultRecorded[] = [];
    for (const { place, resultOn } of finals) {
      const match = [...current.values()].find((each) => each.roundNumber === place.roundNumber && each.matchNumber === place.matchNumber);
      const resolved = match === undefined ? null : resultOn(match);
      if (resolved === null) {
        recorded.push({ outcome: 'SKIPPED' });
        continue;
      }
      try {
        for (const each of await recordResult(sportEventId, place, resolved.input, resolved.facts)) current.set(each.id, each);
        recorded.push({ outcome: 'WRITTEN' });
      } catch (error) {
        if (!isCodedError(error) || !isFedFinalRefusal(error.code)) throw error;
        recorded.push({ outcome: 'REFUSED', refusal: new CodedError(error.code, error.message) });
      }
    }
    return { bracket: [...current.values()], recorded, wrote: [...resultsWrote] };
  };
  // The single game's status owner as the sync calls it (#3748): each move's match moved, with what a status move writes,
  // unless a test queues another answer (`fed.answers`) or a failure (`fed.failures`) for the next call.
  const fed = { calls: [] as [string, readonly FedGameStatusMove[], unknown][], answers: [] as ((move: FedGameStatusMove) => FedAnswer)[], failures: [] as Error[] };
  const written = (move: FedGameStatusMove): FedAnswer => {
    const match = matches.find((each) => each.games.some((one) => one.id === move.gameId));
    return { written: { after: match === undefined ? [] : [{ ...match, status: move.status }], wrote: [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, EventWrite.GAMES_CANCELLED], decided: move.status === MatchStatus.CANCELLED } };
  };
  async function writeFedGameStatuses<Move extends FedGameStatusMove>(sportEventId: string, moves: readonly Move[], facts: unknown): Promise<FedGameStatusOutcome<Move>[]> {
    fed.calls.push([sportEventId, moves, facts]);
    const failure = fed.failures.shift();
    if (failure !== undefined) throw failure;
    const answer = fed.answers.shift() ?? written;
    return moves.map((move) => ({ ...move, ...answer(move) }));
  }
  /** Each status the sync asked the owner for, as `[event, Game, status, facts]`. */
  const fedStatusCalls = () => fed.calls.flatMap(([sportEventId, moves, facts]) => moves.map((move) => [sportEventId, move.gameId, move.status, facts]));
  const findByIds = jest.fn(async (ids: readonly string[]) => ids.map((id) => buildSportEventParticipant({ id, sportEventId: EVENT_ID, participantId: id.replace('sep-', 'p-') })));
  const findByExternalIdsOnEvent = jest.fn(async (_sportEventId: string, _code: ProviderCode, ids: readonly string[]) => ids
    .filter((id) => !unmappedTeams.includes(id))
    .map((externalId) => ({ participantId: externalId.replace('bdl-', 'p-'), externalId })));
  const logger = fakeLogger();
  const applySync = jest.fn<Promise<void>, [SportEventRoundMatchGameSync, (readonly BackgroundJobRequest[])?]>().mockResolvedValue();
  // Every standing override of the event's Games and sides, of the facts asked: the write step's one read, under the event's lock (#3501).
  const standingOverridesToWrite = jest.fn(async (scope: AdminOverrideScope, facts: readonly AdminOverrideFact[]) => standing.filter((override) => override.where.subject !== AdminOverrideSubject.FIELD_ROW && 'sportEventId' in scope && 'sportEventId' in override.where && override.where.sportEventId === scope.sportEventId && facts.includes(override.fact)));
  const raiseIfSettled = jest.fn(async (_sportEventId: string, _seasonSlotIds: Iterable<string>) => undefined);
  const applyStatuses = jest.fn<Promise<void>, [readonly MatchStatusWrite[]]>().mockResolvedValue();
  /** The jobs each status write carried, beside the statuses `applyStatuses` records. */
  const statusJobs: BackgroundJobRequest[][] = [];
  const games = {
    findBySportEvent: jest.fn(async (): Promise<ProviderMappedGame[]> => matches.flatMap((match) => match.games.map((each) => ({ game: each, externalId: each.gameNumber === 1 ? LINKS.get(match.id) ?? null : null })))),
    findGameIdsByProviderExternalIds: jest.fn(async (_sportEventId: string, _code: string, ids: readonly string[]) => matches.flatMap((match) => match.games.flatMap((each) => { const externalId = each.gameNumber === 1 ? LINKS.get(match.id) ?? null : null; return externalId === null || !ids.includes(externalId) ? [] : [{ gameId: each.id, externalId }]; }))),
    findGamesHeldElsewhere: jest.fn(async (_sportEventId: string, _code: string, ids: readonly string[]) => elsewhere.flatMap(({ game: held, externalId }) => (externalId === null || !ids.includes(externalId) ? [] : [{ providerGameId: externalId, sportEventRoundMatchGameId: held.id, sportEventId: held.sportEventId }]))),
    applySync,
  };
  const deps: GameScoreWriterDeps = {
    providerCode: ProviderCode.BALLDONTLIE,
    matches: { findResultsByGameIds: jest.fn(async (gameIds: readonly string[]) => matches.flatMap(({ games: played, ...match }) => played.filter((each) => gameIds.includes(each.id)).map((each) => ({ match, game: each })))), findResultsBySportEvent: jest.fn(async () => matches), applyStatuses: async (statuses: readonly MatchStatusWrite[], jobs: readonly BackgroundJobRequest[] = []) => { statusJobs.push([...jobs]); await applyStatuses(statuses); } },
    games,
    eventParticipants: { findByIds },
    mappings: { findByExternalIdsOnEvent },
    results: { recordResults, writeFedGameStatuses },
    overrides: { standingOverridesToWrite },
    settledSlots: { raiseIfSettled },
    domainEvents: testDomainEvents(),
    now: () => NOW,
    logger,
  };
  return { deps, recordResult, resultsWrote, fed, fedStatusCalls, findByIds, findByExternalIdsOnEvent, applySync, applyStatuses, statusJobs, logger, standingOverridesToWrite, raiseIfSettled };
}

const NOW = new Date('2027-01-10T20:00:00.000Z');
/** The facts a feed final carries to the result writer when no admin override stands on its Game (#3284). */
const FED = { source: { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }, at: NOW, overrideEffects: [] } as const;

/** The feed's score sync job writes a sync's scores (#3414). */
/** The writer over a batch whose every game read, unless the test names the games that did not. */
const writeGameScores = (deps: Parameters<typeof writeScores>[0], event: Parameters<typeof writeScores>[1], games: Parameters<typeof writeScores>[2], unread: Parameters<typeof writeScores>[3] = []) =>
  viaJobHandler(() => writeScores(deps, event, games, unread));

describe('writeGameScores', () => {
  it('records a final game\'s winner and score on the match linked to it through the admin\'s result path, which alone writes a single game\'s Game', async () => {
    const { deps, recordResult, applySync } = writer(bracket());

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)]);

    expect(scoresOf(applySync)).toEqual([]);
    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 }), FED);
    expect(result).toMatchObject({ updatesReturned: 1, updatesPersisted: 1, updatesSkipped: 0 });
    expect(result.writeDiagnostics.summary).toMatchObject({ total: 1, updated: 1 });
    expect(result.writeDiagnostics.rows[0]).toMatchObject({
      entityType: 'SportEventRoundMatch', disposition: 'UPDATED', providerCode: ProviderCode.BALLDONTLIE, externalId: 'g1', internalId: 'm1', name: 'Round 1 match 1',
      // Side 1 is the away team (Buffalo), side 2 the home team (Kansas City).
      before: { winnerSideNumber: null, sides: [{ sideNumber: 1, score: null, shootoutScore: null }, { sideNumber: 2, score: null, shootoutScore: null }] },
      after: { winnerSideNumber: 2, sides: [{ sideNumber: 1, score: 24, shootoutScore: null, homeAway: HomeAway.AWAY }, { sideNumber: 2, score: 27, shootoutScore: null, homeAway: HomeAway.HOME }] },
    });
  });

  it('says neither side played at home in a game at a neutral site', async () => {
    const [first, ...rest] = bracket();
    const { deps } = writer([linked(expectDefined(first), 'g1', { isNeutralSite: true }), ...rest]);

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)]);

    expect(writtenRowsOf(result.writeDiagnostics)[0]?.after).toMatchObject({ sides: [{ sideNumber: 1, homeAway: HomeAway.NONE }, { sideNumber: 2, homeAway: HomeAway.NONE }] });
  });

  it('scores the right sides when the provider lists the match\'s teams the other way round', async () => {
    const { deps, recordResult } = writer(bracket());

    await writeGameScores(deps, EVENT, [game('g1', 'BUF', 'KC', 24, 27)]);

    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 }), FED);
  });

  it('records an away win, and level scores as a tie for the result service to accept or refuse', async () => {
    const { deps, recordResult } = writer(bracket());

    await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 10, 13), game('g2', 'PHI', 'DAL', 20, 20)]);

    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.AWAY, homeScore: 10, awayScore: 13 }), FED);
    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 2 }, homeAwayResult({ winnerSide: null, homeScore: 20, awayScore: 20 }), FED);
  });

  it('writes nothing for games not under way on matches with no live score, and reads nothing while every game is linked', async () => {
    const matches = bracket();
    matches[1] = withHomeAway(matches[1], { status: MatchStatus.POSTPONED });
    const { deps, recordResult, findByIds, findByExternalIdsOnEvent, applySync, applyStatuses } = writer(matches);

    const result = await writeGameScores(deps, EVENT, [
      game('g1', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED),
      game('g2', 'PHI', 'DAL', null, null, ProviderGameState.POSTPONED),
    ]);

    expect(recordResult).not.toHaveBeenCalled();
    expect(findByIds).not.toHaveBeenCalled();
    expect(findByExternalIdsOnEvent).not.toHaveBeenCalled();
    expect(mappedOf(applySync)).toEqual([]);
    expect(applyStatuses).toHaveBeenCalledWith([]);
    expect(result).toMatchObject({ updatesReturned: 2, updatesPersisted: 0, updatesSkipped: 2 });
    expect(result.writeDiagnostics.summary.total).toBe(0);
  });

  it('puts a live game\'s score on its match\'s Game from the match\'s sides, where each played as the provider lists them, deciding nothing, and writes it once', async () => {
    const matches = bracket();
    const { deps, recordResult, applySync, applyStatuses } = writer(matches);

    // The provider lists Buffalo at home; the match has Buffalo on side 1 and Kansas City on side 2, which stay.
    const result = await writeGameScores(deps, EVENT, [game('g1', 'BUF', 'KC', 3, 7, ProviderGameState.IN_PROGRESS)]);
    const [[firstSync]] = applySync.mock.calls;
    matches[0] = { ...withWrittenGame(matches[0], expectDefined(firstSync.scores[0], 'the live score')), status: MatchStatus.IN_PROGRESS };
    const again = await writeGameScores(deps, EVENT, [game('g1', 'BUF', 'KC', 3, 7, ProviderGameState.IN_PROGRESS)]);

    expect(recordResult).not.toHaveBeenCalled();
    expect(scoresOf(applySync)).toEqual([['m1-g1', MatchStatus.IN_PROGRESS, [[3, HomeAway.HOME], [7, HomeAway.AWAY]]]]);
    expect(applyStatuses.mock.calls).toEqual([
      [[{ id: 'm1', status: MatchStatus.IN_PROGRESS }]],
      [[]],
    ]);
    expect(result).toMatchObject({ updatesPersisted: 1, updatesSkipped: 0 });
    expect(result.writeDiagnostics.rows[0]).toMatchObject({
      name: 'Round 1 match 1',
      disposition: 'UPDATED',
      before: { status: MatchStatus.SCHEDULED },
      after: { status: MatchStatus.IN_PROGRESS },
    });
    // The second sync finds the Game and the match as it left them: nothing to write.
    expect(again.writeDiagnostics.rows).toEqual([]);
  });

  it('takes a live score back off a match the provider postpones and marks it postponed, and cancels a single game the provider cancels, match and all, through its status owner (#3748)', async () => {
    const matches = bracket();
    matches[0] = withHomeAway(matches[0], { status: MatchStatus.IN_PROGRESS, homeScore: 7, awayScore: 3 });
    matches[1] = withHomeAway(matches[1], { status: MatchStatus.IN_PROGRESS, homeScore: 0, awayScore: 0 });
    const { deps, applySync, applyStatuses, fedStatusCalls } = writer(matches);

    const result = await writeGameScores(deps, EVENT, [
      game('g1', 'KC', 'BUF', null, null, ProviderGameState.POSTPONED),
      game('g2', 'PHI', 'DAL', null, null, ProviderGameState.CANCELLED),
    ]);

    expect(applyStatuses).toHaveBeenCalledWith([{ id: 'm1', status: MatchStatus.POSTPONED }]);
    expect(fedStatusCalls()).toEqual([[EVENT_ID, 'm2-g1', MatchStatus.CANCELLED, FED]]);
    expect(result.changed.find((each) => each.sportEventId === EVENT_ID)?.wrote).toEqual(expect.arrayContaining([EventWrite.GAMES_CANCELLED, EventWrite.GAMES_POSTPONED_OR_MOVED]));
    // Each Game's score goes with it; where each side plays stays. The cancelled game's Game 1 is
    // its status owner's, written with the match.
    expect(scoresOf(applySync)).toEqual([
      ['m1-g1', MatchStatus.POSTPONED, [[null, HomeAway.AWAY], [null, HomeAway.HOME]]],
    ]);
  });

  it('marks a scheduled game postponed when the provider postpones it, voiding its picks, and scheduled again once the provider reschedules it', async () => {
    const matches = bracket();
    const { deps, applyStatuses, statusJobs } = writer(matches);

    const postponed = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', null, null, ProviderGameState.POSTPONED)]);
    matches[0] = withHomeAway(matches[0], { status: MatchStatus.POSTPONED });
    const rescheduled = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED)]);

    expect(applyStatuses.mock.calls).toEqual([
      [[{ id: 'm1', status: MatchStatus.POSTPONED }]],
      [[{ id: 'm1', status: MatchStatus.SCHEDULED }]],
    ]);
    // The postponement voids the picks on the game (#2016), and the reschedule voids nothing more.
    // Each reports its status move, so the publisher works the event's locks and statuses out
    // again after the batch; the postponement also as a game postponed (#3117).
    expect(statusJobs).toEqual([[voidUnplayedGamePicksJob(EVENT_ID, SYSTEM_START), eventPagesClearJob(SYSTEM_START)], []]);
    expect(postponed.changed).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAMES_POSTPONED_OR_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: EVENT_ID }] }]);
    expect(rescheduled.changed).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: EVENT_ID }] }]);
  });

  it('carries no follow-up job on a sync that moves no match status', async () => {
    const { deps, statusJobs } = writer(bracket());

    await writeGameScores(deps, EVENT, []);

    expect(statusJobs).toEqual([[]]);
  });

  it('puts a postponed game\'s live score on it once the provider says it is being played', async () => {
    const matches = bracket();
    matches[0] = withHomeAway(matches[0], { status: MatchStatus.POSTPONED });
    const { deps, applyStatuses } = writer(matches);

    await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 7, 0, ProviderGameState.IN_PROGRESS)]);

    expect(applyStatuses).toHaveBeenCalledWith([{ id: 'm1', status: MatchStatus.IN_PROGRESS }]);
  });

  it('puts a single game the provider had cancelled back where the provider lists it, through its status owner, and writes its live score in the same sync (#3748)', async () => {
    const matches = bracket();
    matches[0] = withHomeAway(matches[0], { status: MatchStatus.CANCELLED });
    matches[1] = withHomeAway(matches[1], { status: MatchStatus.CANCELLED });
    const { deps, applySync, fedStatusCalls } = writer(matches);

    await writeGameScores(deps, EVENT, [
      game('g1', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED),
      game('g2', 'PHI', 'DAL', 7, 0, ProviderGameState.IN_PROGRESS),
    ]);

    expect(fedStatusCalls()).toEqual([[EVENT_ID, 'm1-g1', MatchStatus.SCHEDULED, FED], [EVENT_ID, 'm2-g1', MatchStatus.IN_PROGRESS, FED]]);
    expect(scoresOf(applySync).find(([gameId]) => gameId === 'm2-g1')).toEqual(['m2-g1', MatchStatus.IN_PROGRESS, [[0, HomeAway.AWAY], [7, HomeAway.HOME]]]);
  });

  it('leaves a match the provider cancelled to the result writer once the provider sends its final, asking no status owner (#3748)', async () => {
    const matches = bracket();
    matches[0] = withHomeAway(matches[0], { status: MatchStatus.CANCELLED });
    const { deps, fedStatusCalls } = writer(matches);

    await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 24, 17, ProviderGameState.FINAL)]);

    expect(fedStatusCalls()).toEqual([]);
  });

  it('leaves a single game the provider cancels as it was, warning, when its status owner refuses the cancel, as it refuses a bracket\'s game (#3748)', async () => {
    const matches = bracket();
    const { deps, applyStatuses, fed, logger } = writer(matches);
    fed.answers.push(() => ({ refused: new CodedError('MATCH_IN_BRACKET', 'A bracket cannot lose a game.') }));

    const result = await writeGameScores(deps, EVENT, [game('g2', 'PHI', 'DAL', null, null, ProviderGameState.CANCELLED)]);

    expect(applyStatuses).toHaveBeenCalledWith([]);
    expect(result.changed.find((each) => each.sportEventId === EVENT_ID)?.wrote).not.toContain(EventWrite.GAMES_CANCELLED);
    expect(logger.warn).toHaveBeenCalledWith({ action: 'liveScore.game.statusRefused', data: { sportEventId: EVENT_ID, roundNumber: 1, matchNumber: 2, providerGameId: 'g2', status: MatchStatus.CANCELLED, code: 'MATCH_IN_BRACKET' } }, expect.any(String));
  });

  it('lets an error from the status owner that is not a refusal fail the sync, and records no decided game for a cancel that wrote nothing (#3748)', async () => {
    const { deps, fed } = writer(bracket());
    fed.answers.push(() => ({ written: { after: [], wrote: [], decided: false } }));
    const quiet = await writeGameScores(deps, EVENT, [game('g2', 'PHI', 'DAL', null, null, ProviderGameState.CANCELLED)]);
    expect(quiet.changed.find((each) => each.sportEventId === EVENT_ID)?.results?.map((each) => each.type)).not.toContain(DomainEventType.GAME_DECIDED);

    fed.failures.push(new Error('connection lost'));
    await expect(writeGameScores(deps, EVENT, [game('g2', 'PHI', 'DAL', null, null, ProviderGameState.CANCELLED)])).rejects.toThrow('connection lost');
  });

  it('asks no status owner to cancel a single game the provider cancels once its match has a result or is already cancelled (#3748)', async () => {
    const matches = bracket();
    matches[0] = withHomeAway(matches[0], { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 });
    matches[1] = withHomeAway(matches[1], { status: MatchStatus.CANCELLED });
    const { deps, fedStatusCalls } = writer(matches);

    await writeGameScores(deps, EVENT, [
      game('g1', 'KC', 'BUF', null, null, ProviderGameState.CANCELLED),
      game('g2', 'PHI', 'DAL', null, null, ProviderGameState.CANCELLED),
    ]);

    expect(fedStatusCalls()).toEqual([]);
  });

  it('puts no live score on a match with a result, from a live game with no score yet, or from one whose teams are not the match\'s', async () => {
    const matches = bracket();
    matches[0] = withHomeAway(matches[0], { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 });
    matches[2] = linked(matches[2], 'g3', { homeSportEventParticipantId: 'sep-KC', awaySportEventParticipantId: 'sep-PHI' });
    const extra = linked(bracketMatches(EVENT_ID, [{ matchNumber: 4, round: 2, home: 'sep-BUF', away: 'sep-DAL' }])[0], 'g4');
    const { deps, applySync, applyStatuses } = writer([...matches, extra]);

    const result = await writeGameScores(deps, EVENT, [
      game('g1', 'KC', 'BUF', 30, 24, ProviderGameState.IN_PROGRESS),
      game('g3', 'KC', 'PHI', null, null, ProviderGameState.IN_PROGRESS),
      game('g4', 'BUF', 'KC', 3, 0, ProviderGameState.IN_PROGRESS),
    ]);

    expect(applyStatuses).toHaveBeenCalledWith([]);
    // A decided or cancelled single game's Game is its result's: no live score goes on it.
    expect(scoresOf(applySync)).toEqual([]);
    expect(result.writeDiagnostics.summary.total).toBe(0);
  });

  it('records the provider\'s final for a game it had cancelled through the result path, which completes it: the feed reversed the cancellation', async () => {
    const matches = bracket();
    matches[1] = withHomeAway(matches[1], { status: MatchStatus.CANCELLED });
    const { deps, recordResult, logger } = writer(matches);

    const result = await writeGameScores(deps, EVENT, [game('g2', 'PHI', 'DAL', 31, 20)]);

    expect(recordResult.mock.calls).toEqual([[EVENT_ID, { roundNumber: 1, matchNumber: 2 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 31, awayScore: 20 }), FED]]);
    expect(result.writeDiagnostics.rows).toEqual([expect.objectContaining({ externalId: 'g2', disposition: 'UPDATED' })]);
    expect(logger.warn).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'liveScore.game.refused' }), expect.any(String));
    // Its Game is out of CANCELLED, which its slot's lock reads: the derivation works its locks out again.
    // The match its final decided is raised with the batch's results (#3113).
    expect(result.changed).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, EventWrite.GAMES_CANCELLED], results: [{ type: DomainEventType.GAME_DECIDED, sportEventId: EVENT_ID, sportEventRoundMatchId: 'm2', decidedAt: NOW }] }]);
  });

  it('reports no cancelled Game for a final on a game that was never cancelled, so its derivation reads no locks', async () => {
    const { deps } = writer(bracket());

    const result = await writeGameScores(deps, EVENT, [game('g2', 'PHI', 'DAL', 31, 20)]);

    expect(result.changed).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED], results: [{ type: DomainEventType.GAME_DECIDED, sportEventId: EVENT_ID, sportEventRoundMatchId: 'm2', decidedAt: NOW }] }]);
  });

  it('reports a later side filled when the results it recorded say so, so the event pages are cleared for it, and none when they fill none (#3913)', async () => {
    const filling = writer(bracket());
    filling.resultsWrote.push(EventWrite.SIDES_CHANGED);
    const plain = writer(bracket());

    const filled = await writeGameScores(filling.deps, EVENT, [game('g2', 'PHI', 'DAL', 31, 20)]);
    const notFilled = await writeGameScores(plain.deps, EVENT, [game('g2', 'PHI', 'DAL', 31, 20)]);

    expect([filled.changed.at(-1)?.wrote, notFilled.changed.at(-1)?.wrote]).toEqual([
      [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED, EventWrite.SIDES_CHANGED],
      [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED],
    ]);
  });

  it('links a game no match is linked to yet to the match its two teams play, in either order, and records its final or live score', async () => {
    const matches = bracket().map((match) => linked(match, null));
    const { deps, recordResult, applySync, applyStatuses, logger } = writer(matches);

    const result = await writeGameScores(deps, EVENT, [
      game('p-1', 'BUF', 'KC', 24, 27),
      game('p-2', 'PHI', 'DAL', 14, 10, ProviderGameState.IN_PROGRESS),
      game('p-3', 'NYJ', 'MIA', 3, 0),
    ]);

    expect(mappedOf(applySync)).toEqual([['m1-g1', 'p-1'], ['m2-g1', 'p-2']]);
    expect(logger.info).toHaveBeenCalledWith({ action: 'liveScore.game.linked', data: { sportEventId: EVENT_ID, roundNumber: 1, matchNumber: 1, gameNumber: 1, providerGameId: 'p-1' } }, expect.any(String));
    expect(recordResult.mock.calls).toEqual([[EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 }), FED]]);
    expect(applyStatuses).toHaveBeenCalledWith([{ id: 'm2', status: MatchStatus.IN_PROGRESS }]);
    expect(result).toMatchObject({ updatesPersisted: 2, updatesSkipped: 1 });
  });

  it('moves a re-issued id onto the Game its teams and game number place it at, the Game\'s old id gone from the batch, with a GAME_ID_REISSUED finding', async () => {
    const { deps, applySync } = writer(bracket());

    const result = await writeGameScores(deps, EVENT, [game('g1-new', 'KC', 'BUF', 27, 24)]);

    expect(mappedOf(applySync)).toEqual([['m1-g1', 'g1-new']]);
    expect(applySync.mock.calls[0]?.[0].moved).toEqual([]);
    expect(result.gameFindings).toEqual([{ kind: 'GAME_ID_REISSUED', providerValue: 'g1-new' }]);
  });

  it('marks a game mapped to another event\'s Game moved to the Game it is placed at here, with a GAME_MOVED finding, and keeps the old Game', async () => {
    const matches = bracket().map((match) => linked(match, null));
    const oldGame = { ...expectDefined(matches[0]?.games[0], 'Game 1'), id: 'week-11-g1', sportEventId: 'week-11' };
    const { deps, applySync } = writer(matches, [], [{ game: oldGame, externalId: 'p-1' }]);

    const result = await writeGameScores(deps, EVENT, [game('p-1', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED)]);

    expect(mappedOf(applySync)).toEqual([['m1-g1', 'p-1']]);
    expect(applySync.mock.calls[0]?.[0].moved).toEqual([{ id: 'week-11-g1', movedToGameId: 'm1-g1' }]);
    expect(result.gameFindings).toEqual([{ kind: 'GAME_MOVED', providerValue: 'p-1' }]);
    // Looked up only among the ids of this event's league's mapping (#2678).
    expect(deps.games.findGamesHeldElsewhere).toHaveBeenCalledWith(EVENT_ID, 'BALLDONTLIE', ['p-1']);
  });

  it('reports the event a game moved out of as games changed and moved, with the job voiding the picks on it there written with the move, and nothing for a sync that moves nothing', async () => {
    const matches = bracket().map((match) => linked(match, null));
    const oldGame = { ...expectDefined(matches[0]?.games[0], 'Game 1'), id: 'week-11-g1', sportEventId: 'week-11' };
    const moving = writer(matches, [], [{ game: oldGame, externalId: 'p-1' }]);
    const still = writer(bracket());

    const moved = await writeGameScores(moving.deps, EVENT, [game('p-1', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED)]);
    const live = await writeGameScores(still.deps, EVENT, [game('g1', 'KC', 'BUF', 7, 3, ProviderGameState.IN_PROGRESS)]);

    expect(moving.applySync.mock.calls[0]?.[1]?.map((job) => [job.type, job.payload])).toEqual([
      [BackgroundJobType.RECHECK_REMINDERS, { of: 'EVENT', sportEventId: 'week-11' }],
      [BackgroundJobType.CLEAR_EVENT_PAGES, { round: 'FIRST' }],
      [BackgroundJobType.VOID_UNPLAYED_GAME_PICKS, { sportEventId: 'week-11' }],
      [BackgroundJobType.CLEAR_EVENT_PAGES, { round: 'FIRST' }],
    ]);
    // The event it left has its dates, locks, tiebreakers and statuses worked out again (#3117).
    expect(moved.changed).toEqual([
      { sportEventId: 'week-11', wrote: [EventWrite.GAMES_CHANGED] },
      { sportEventId: 'week-11', wrote: [EventWrite.GAMES_POSTPONED_OR_MOVED] },
      { sportEventId: EVENT_ID, wrote: [], results: [] },
    ]);
    expect(still.applySync.mock.calls.flatMap(([, jobs]) => jobs ?? [])).toEqual([]);
    // A live score moves the match's status and nothing else (#3117).
    expect(live.changed).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: EVENT_ID }] }]);
  });

  it('maps nothing, and logs it, when a game\'s place is a Game whose own id is still in the batch: two provider games for one Game', async () => {
    const { deps, applySync, logger } = writer(bracket());

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED), game('g1-twin', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED)]);

    expect(mappedOf(applySync)).toEqual([]);
    expect(result.gameFindings).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'liveScore.game.ambiguous', data: { sportEventId: EVENT_ID, providerGameId: 'g1-twin' } }), expect.any(String));
  });

  it('fails the sync rather than create a Game with no slot when a match was loaded without its Game 1', async () => {
    const matches = bracket().map((match) => linked(match, null));
    const { deps } = writer(matches);
    (deps.games.findBySportEvent as jest.Mock).mockResolvedValue([]);

    await expect(writeGameScores(deps, EVENT, [game('p-1', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED)])).rejects.toThrow('Match m1 has no Game');
  });

  it('links nothing it would have to guess: two games for one match, a match with a side to come, a team not mapped, or a side with no field row', async () => {
    const twoGames = writer(bracket().map((match) => linked(match, null)));
    await writeGameScores(twoGames.deps, EVENT, [game('p-1', 'KC', 'BUF', 1, 0), game('p-1b', 'BUF', 'KC', 0, 1)]);
    expect(mappedOf(twoGames.applySync)).toEqual([]);

    const sideToCome = bracket().map((match) => linked(match, null));
    sideToCome[2] = withHomeAway(sideToCome[2], { homeSportEventParticipantId: 'sep-KC' });
    const undecided = writer(sideToCome);
    await writeGameScores(undecided.deps, EVENT, [game('p-3', 'KC', 'PHI', 1, 0)]);
    expect(mappedOf(undecided.applySync)).toEqual([]);

    const unmapped = writer(bracket().map((match) => linked(match, null)), ['bdl-BUF']);
    await writeGameScores(unmapped.deps, EVENT, [game('p-1', 'KC', 'BUF', 1, 0)]);
    expect(mappedOf(unmapped.applySync)).toEqual([]);
    expect(unmapped.recordResult).not.toHaveBeenCalled();

    const noFieldRow = writer(bracket().map((match) => linked(match, null)));
    noFieldRow.findByIds.mockResolvedValue([]);
    await writeGameScores(noFieldRow.deps, EVENT, [game('p-1', 'KC', 'BUF', 1, 0)]);
    expect(mappedOf(noFieldRow.applySync)).toEqual([]);
  });

  describe('a competition whose field comes from its seats, whose feed marks no game as its own', () => {
    const SEATS_EVENT = { id: EVENT_ID, fieldSource: CompetitionFieldSource.SEATS };
    const SEATED_AT = new Date('2026-12-06T17:00:00Z');
    const seated = (match: SportEventRoundMatchResults, at: Date | null = SEATED_AT): SportEventRoundMatchResults => ({ ...linked(match, null), sides: match.sides.map((side) => ({ ...side, teamSetAt: at })) });
    const kickingOff = (each: GameScoreUpdate, at: string): GameScoreUpdate => ({ ...each, scheduledAt: at });

    it('links the game that kicks off after both sides were set, never the same two teams\' earlier meeting', async () => {
      const { deps, applySync } = writer(bracket().map((match) => seated(match)));

      const result = await writeGameScores(deps, SEATS_EVENT, [
        kickingOff(game('regular', 'KC', 'BUF', 20, 17), '2026-10-04T17:00:00Z'),
        kickingOff(game('playoff', 'KC', 'BUF', 27, 24), '2026-12-19T17:00:00Z'),
      ]);

      expect(mappedOf(applySync)).toEqual([['m1-g1', 'playoff']]);
      expect(result.gameFindings ?? []).toEqual([]);
    });

    it('links neither of two games kicking off after the sides were set, and raises a GAME_MATCH_AMBIGUOUS warning for each, never choosing one by order', async () => {
      const { deps, applySync, recordResult } = writer(bracket().map((match) => seated(match)));

      const result = await writeGameScores(deps, SEATS_EVENT, [
        kickingOff(game('first', 'KC', 'BUF', 20, 17), '2026-12-19T17:00:00Z'),
        kickingOff(game('listed-again', 'KC', 'BUF', 20, 17), '2026-12-20T17:00:00Z'),
      ]);

      expect(mappedOf(applySync)).toEqual([]);
      expect(recordResult).not.toHaveBeenCalled();
      expect(result.gameFindings).toEqual([
        { kind: ProviderSyncFindingKind.GAME_MATCH_AMBIGUOUS, providerValue: 'first' },
        { kind: ProviderSyncFindingKind.GAME_MATCH_AMBIGUOUS, providerValue: 'listed-again' },
      ]);
    });

    it('links no game whose kickoff the feed does not give', async () => {
      const { deps, applySync } = writer(bracket().map((match) => seated(match)));

      await writeGameScores(deps, SEATS_EVENT, [game('no-kickoff', 'KC', 'BUF', 27, 24)]);

      expect(mappedOf(applySync)).toEqual([]);
    });

    it('takes any game of the two teams for a match whose sides\' times are not known, as a fed competition does', async () => {
      const { deps, applySync } = writer(bracket().map((match) => seated(match, null)));

      await writeGameScores(deps, SEATS_EVENT, [kickingOff(game('playoff', 'KC', 'BUF', 27, 24), '2026-10-04T17:00:00Z')]);

      expect(mappedOf(applySync)).toEqual([['m1-g1', 'playoff']]);
    });
  });

  it('reads no kickoff for a fed competition: its feed lists only its own games, so a game earlier than its sides still links', async () => {
    const matches = bracket().map((match) => ({ ...linked(match, null), sides: match.sides.map((side) => ({ ...side, teamSetAt: new Date('2026-12-06T17:00:00Z') })) }));
    const { deps, applySync } = writer(matches);

    await writeGameScores(deps, EVENT, [{ ...game('playoff', 'KC', 'BUF', 27, 24), scheduledAt: '2026-10-04T17:00:00Z' }]);

    expect(mappedOf(applySync)).toEqual([['m1-g1', 'playoff']]);
  });

  it('links nothing when a game\'s two teams play two of the event\'s open matches', async () => {
    const rematch = bracket().map((match) => linked(match, null));
    rematch[2] = withHomeAway(rematch[2], { homeSportEventParticipantId: 'sep-BUF', awaySportEventParticipantId: 'sep-KC' });
    const { deps, applySync } = writer(rematch);

    await writeGameScores(deps, EVENT, [game('p-1', 'KC', 'BUF', 1, 0)]);

    expect(mappedOf(applySync)).toEqual([]);
  });

  it('records a level bracket game settled by a shoot-out as the shoot-out\'s winner, keeping the shoot-out apart from the score', async () => {
    const { deps, recordResult } = writer(bracket());

    await writeGameScores(deps, EVENT, [
      { ...game('g1', 'KC', 'BUF', 1, 1), homeShootoutScore: 2, awayShootoutScore: 4 },
      { ...game('g2', 'DAL', 'PHI', 0, 0), homeShootoutScore: 3, awayShootoutScore: 5 },
    ]);

    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 2, awayShootoutScore: 4 }), FED);
    // The provider lists match 2's teams the other way round: its shoot-out turns with its score.
    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 2 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 0, awayScore: 0, homeShootoutScore: 5, awayShootoutScore: 3 }), FED);
  });

  it('reads a shoot-out only for a level game with both of its scores, leaving a level game without one a tie', async () => {
    const { deps, recordResult } = writer(bracket());

    await writeGameScores(deps, EVENT, [
      { ...game('g1', 'KC', 'BUF', 2, 1), homeShootoutScore: 3, awayShootoutScore: 4 },
      { ...game('g2', 'PHI', 'DAL', 1, 1), homeShootoutScore: 4, awayShootoutScore: null },
    ]);

    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 2, awayScore: 1 }), FED);
    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 2 }, homeAwayResult({ winnerSide: null, homeScore: 1, awayScore: 1 }), FED);
  });

  it('writes nothing for a match that already holds a shoot-out result, and corrects one whose shoot-out score changed', async () => {
    const matches = bracket();
    const settled = { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 2, awayShootoutScore: 4 };
    matches[0] = linked(matches[0], 'g1', settled);
    matches[1] = linked(matches[1], 'g2', { ...settled, homeShootoutScore: 3, awayShootoutScore: 4 });
    const { deps, recordResult } = writer(matches);

    await writeGameScores(deps, EVENT, [
      { ...game('g1', 'KC', 'BUF', 1, 1), homeShootoutScore: 2, awayShootoutScore: 4 },
      { ...game('g2', 'PHI', 'DAL', 1, 1), homeShootoutScore: 2, awayShootoutScore: 4 },
    ]);

    expect(recordResult).toHaveBeenCalledTimes(1);
    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 2 }, homeAwayResult({ winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 2, awayShootoutScore: 4 }), FED);
  });

  it('writes nothing, and says so, for a match that already holds the final result', async () => {
    const matches = bracket();
    matches[0] = linked(matches[0], 'g1', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 });
    const { deps, recordResult } = writer(matches);

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)]);

    expect(recordResult).not.toHaveBeenCalled();
    expect(result.writeDiagnostics.rows[0]).toMatchObject({ disposition: 'UNCHANGED' });
    expect(result).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
  });

  it('corrects a completed match whose score the provider set and has since changed', async () => {
    const matches = bracket();
    matches[0] = linked(matches[0], 'g1', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 21 });
    const { deps, recordResult } = writer(matches);

    await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)]);

    expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 }), FED);
  });

  it('overwrites a recorded result with the provider\'s final when the two disagree, since the feed is the only writer', async () => {
    const matches = bracket();
    matches[0] = linked(matches[0], 'g1', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 20, awayScore: 24 });
    const { deps, recordResult } = writer(matches);

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24), game('g2', 'PHI', 'DAL', 31, 17)]);

    expect(recordResult.mock.calls).toEqual([
      [EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 }), FED],
      [EVENT_ID, { roundNumber: 1, matchNumber: 2 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 31, awayScore: 17 }), FED],
    ]);
    expect(result.writeDiagnostics.rows.map((row) => [row.name, row.disposition])).toEqual([['Round 1 match 1', 'UPDATED'], ['Round 1 match 2', 'UPDATED']]);
  });

  it('skips with a warning a final whose teams are not the match\'s, or are not mapped, or that has no score', async () => {
    const matches = bracket();
    matches[2] = linked(matches[2], 'g3', { homeSportEventParticipantId: 'sep-KC', awaySportEventParticipantId: null });
    const { deps, recordResult, logger } = writer(matches, ['bdl-DAL']);

    const result = await writeGameScores(deps, EVENT, [
      game('g1', 'KC', 'NYJ', 27, 24),
      game('g2', 'PHI', 'DAL', 30, 10),
      game('g3', 'KC', 'PHI', 20, 17),
      { ...game('g1', 'KC', 'BUF', null, null) },
    ]);

    expect(recordResult).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(4);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'liveScore.game.teamsDoNotFit' }), expect.any(String));
    expect(result).toMatchObject({ updatesPersisted: 0, updatesSkipped: 4 });
  });

  it('skips with a warning a final the match refuses, such as one locked by the next round\'s result, names it refused on its match with why, and writes the rest as applied', async () => {
    const matches = bracket();
    const { deps, recordResult, logger } = writer(matches);
    recordResult.mockRejectedValueOnce(new CodedError('SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED', 'locked'));

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24), game('g2', 'PHI', 'DAL', 30, 10)]);

    expect(recordResult).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'liveScore.game.refused', data: { sportEventId: EVENT_ID, roundNumber: 1, matchNumber: 1, providerGameId: 'g1', code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED' } },
      expect.any(String),
    );
    expect(result).toMatchObject({
      updatesPersisted: 1, updatesSkipped: 1,
      refusedFinals: [{ sportEventRoundMatchId: matches[0].id, reason: ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH }],
      appliedFinalMatchIds: [matches[1].id],
    });
  });

  it('names no final refused for a refusal that is not a fed result standing against a stored one: no match at its place, or an event that takes no scores now (#3833)', async () => {
    const { deps, recordResult } = writer(bracket());
    recordResult
      .mockRejectedValueOnce(new CodedError('BRACKET_MATCH_NOT_FOUND', 'no match'))
      .mockRejectedValueOnce(new CodedError('SPORT_EVENT_TAKES_NO_SCORES', 'past the window'));

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24), game('g2', 'PHI', 'DAL', 30, 10)]);

    expect(result).toMatchObject({ refusedFinals: [], appliedFinalMatchIds: [] });
  });

  it('records a semifinal and the final it feeds when both are final in one sync, the semifinal first', async () => {
    const matches = bracket();
    // The other semifinal was decided in an earlier sync, so the final already has its away side.
    matches[2] = linked(matches[2], 'g3', { awaySportEventParticipantId: 'sep-PHI' });
    const { deps, recordResult, logger } = writer(matches);
    recordResult.mockImplementation(async (_event, place) => {
      await Promise.resolve();
      return place.roundNumber === 1 && place.matchNumber === 1 ? [withHomeAway(matches[2], { homeSportEventParticipantId: 'sep-KC' })] : [];
    });

    const result = await writeGameScores(deps, EVENT, [game('g3', 'KC', 'PHI', 31, 28), game('g1', 'KC', 'BUF', 27, 24)]);

    expect(recordResult.mock.calls).toEqual([
      [EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 }), FED],
      [EVENT_ID, { roundNumber: 2, matchNumber: 3 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 31, awayScore: 28 }), FED],
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(result).toMatchObject({ updatesPersisted: 2, updatesSkipped: 0 });
  });

  it('places, in the same sync, a final whose side a semifinal of the batch fills, so a feed stating the round\'s last result and the next round\'s game at once records both', async () => {
    const matches = bracket();
    // The other semifinal was decided earlier, so the final holds its away side; no game is mapped to it yet.
    matches[2] = linked(matches[2], null, { awaySportEventParticipantId: 'sep-PHI' });
    const { deps, recordResult, applySync, logger } = writer(matches);
    recordResult.mockImplementation(async (_event, place) => {
      await Promise.resolve();
      if (place.roundNumber !== 1 || place.matchNumber !== 1) return [];
      matches[2] = withHomeAway(matches[2], { homeSportEventParticipantId: 'sep-KC', awaySportEventParticipantId: 'sep-PHI' });
      return [matches[2]];
    });

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24), game('g3', 'KC', 'PHI', 31, 28)]);

    expect(recordResult.mock.calls).toEqual([
      [EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 24 }), FED],
      [EVENT_ID, { roundNumber: 2, matchNumber: 3 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 31, awayScore: 28 }), FED],
    ]);
    expect(mappedOf(applySync)).toEqual([[`${matches[2].id}-g1`, 'g3']]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(result).toMatchObject({ updatesReturned: 2, updatesPersisted: 2, updatesSkipped: 0 });
  });

  it('lets any other failure fail the sync rather than report it as a skipped game', async () => {
    const { deps, recordResult } = writer(bracket());
    recordResult.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)])).rejects.toThrow('database unavailable');
  });

  describe('a tie over two legs (one match whose score is goals over its legs, #3839)', () => {
    /** A one-round knockout of two-legged ties, then a single-game final. */
    function ties(): SportEventRoundMatchResults[] {
      const slots = bracketRoundSlots(2).map((slot, index) => (index === 0 ? { ...slot, seriesGames: 2, seriesFormat: SeriesFormat.AGGREGATE, canEndTied: true } : slot));
      return bracketMatches(EVENT_ID, [
        { matchNumber: 1, round: 1, home: 'sep-KC', away: 'sep-BUF' },
        { matchNumber: 2, round: 1, home: 'sep-PHI', away: 'sep-DAL' },
        { matchNumber: 3, round: 2, home: null, away: null },
      ], (roundNumber) => expectDefined(slots[roundNumber - 1], `round ${roundNumber}'s slot`)).map((match) => linked(match, null));
    }

    it('keeps the shoot-out the feed states after a tie\'s last leg though that leg was not level, and records the tie level on goals for the shoot-out\'s winner', async () => {
      const { deps, recordResult, applySync } = writer(ties());

      await writeGameScores(deps, EVENT, [
        nth(1, game('t1', 'KC', 'BUF', 1, 0)),
        nth(2, { ...game('t2', 'BUF', 'KC', 1, 0), homeShootoutScore: 4, awayShootoutScore: 3 }),
      ]);

      // Buffalo is side 1 and Kansas City side 2: 1-1 on goals, Buffalo 4-3 on kicks.
      expect(scoresOf(applySync).map(([, status, sides]) => [status, sides])).toEqual([
        [MatchStatus.COMPLETED, [[0, HomeAway.AWAY], [1, HomeAway.HOME]]],
        [MatchStatus.COMPLETED, [[1, HomeAway.HOME], [0, HomeAway.AWAY]]],
      ]);
      expect(recordResult.mock.calls).toEqual([[EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 3, awayShootoutScore: 4 }), FED]]);
    });

    it('drops a shoot-out the feed states beside a tie\'s first leg, which decides nothing, and records nothing while the tie is still on', async () => {
      const { deps, recordResult, applySync } = writer(ties());

      await writeGameScores(deps, EVENT, [nth(1, { ...game('t1', 'KC', 'BUF', 1, 0), homeShootoutScore: 4, awayShootoutScore: 3 })]);

      expect(applySync.mock.calls[0]?.[0].scores.flatMap((score) => score.sides.map((side) => side.shootoutScore))).toEqual([null, null]);
      expect(recordResult).not.toHaveBeenCalled();
    });
  });

  describe('a single game beside one that could not be read (#4602)', () => {
    const openMatch = () => {
      const [match] = bracket();
      LINKS.set(match.id, null);
      return [match];
    };

    it.each([
      ['another game of its two teams that no Game holds', unreadGameOf('x1', ['bdl-KC', 'bdl-BUF']), false],
      ['a game of other teams', unreadGameOf('x1', ['bdl-PHI', 'bdl-DAL']), true],
      ['a game naming no teams', unreadGameOf('x1'), true],
    ])('links a new game to its teams\' one match beside %s only when the unread one cannot be that match\'s', async (_beside, unread, isLinked) => {
      const { deps, applySync } = writer(openMatch());

      await writeGameScores(deps, EVENT, [game('n1', 'KC', 'BUF', 27, 24)], [unread]);

      expect(mappedOf(applySync).map(([, externalId]) => externalId)).toEqual(isLinked ? ['n1'] : []);
    });

    it('re-issues no stored id while a game that names no id could not be read, since it may be that Game\'s own row', async () => {
      const { deps, applySync } = writer(bracket().slice(0, 1));

      const result = await writeGameScores(deps, EVENT, [game('n1', 'KC', 'BUF', 27, 24)], [unreadGameOf()]);

      expect(mappedOf(applySync)).toEqual([]);
      expect(result.gameFindings).toEqual([]);
    });
  });

  describe('a best-of series (one match whose score is games won)', () => {

    /** A two-round playoff, each round's best-of length its slot's (#2006): both best of seven unless given. */
    function series(lengths: readonly [number, number] = [7, 7]): SportEventRoundMatchResults[] {
      const slots = bracketRoundSlots(2).map((slot, index) => ({ ...slot, seriesGames: lengths[index] ?? 1 }));
      return bracketMatches(EVENT_ID, [
        { matchNumber: 1, round: 1, home: 'sep-KC', away: 'sep-BUF' },
        { matchNumber: 2, round: 1, home: 'sep-PHI', away: 'sep-DAL' },
        { matchNumber: 3, round: 2, home: null, away: null },
      ], (roundNumber) => expectDefined(slots[roundNumber - 1], `round ${roundNumber}'s slot`)).map((match) => linked(match, null));
    }

    it('holds each game of a series at its own Game, reported as games changed and decided so its slots choose their tiebreaker games again, counts each final game as a win from the match\'s sides, and records the series 4-1 once a side has four', async () => {
      const { deps, recordResult, applySync, applyStatuses } = writer(series());

      const result = await writeGameScores(deps, EVENT, [
        nth(1, game('s1', 'KC', 'BUF', 100, 90)),
        nth(2, game('s2', 'KC', 'BUF', 88, 95)),
        nth(3, game('s3', 'BUF', 'KC', 97, 101)),
        nth(4, game('s4', 'BUF', 'KC', 99, 104)),
        nth(5, game('s5', 'KC', 'BUF', 110, 102)),
      ]);

      const [[sync, jobs]] = applySync.mock.calls;
      expect(sync.created.map((each) => [each.sportEventRoundMatchId, each.gameNumber, each.sportEventSlotId])).toEqual([2, 3, 4, 5].map((number) => ['m1', number, 'event-slot-1']));
      // The new Games join the slot's, so their contests' reminders are looked at again with the write,
      // and the batch reports the event's games changed and decided, so the publisher dates, locks,
      // chooses tiebreaker games for and moves its slots again (#3117).
      expect(jobs?.map((job) => [job.type, job.payload])).toEqual([[BackgroundJobType.RECHECK_REMINDERS, { of: 'EVENT', sportEventId: EVENT_ID }], [BackgroundJobType.CLEAR_EVENT_PAGES, { round: 'FIRST' }]]);
      expect(result.changed).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.GAMES_CHANGED] }, { sportEventId: EVENT_ID, wrote: [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAME_DECIDED], results: [{ type: DomainEventType.GAME_DECIDED, sportEventId: EVENT_ID, sportEventRoundMatchId: 'm1', decidedAt: NOW }, { type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: EVENT_ID }] }]);
      expect(mappedOf(applySync)).toEqual([['m1-g1', 's1'], ...sync.created.map((each, index) => [each.id, `s${index + 2}`])]);
      // Buffalo is side 1 and Kansas City side 2 throughout; home court moves with the games the provider lists Buffalo at home.
      expect(scoresOf(applySync).map(([, status, sides]) => [status, sides])).toEqual([
        [MatchStatus.COMPLETED, [[90, HomeAway.AWAY], [100, HomeAway.HOME]]],
        [MatchStatus.COMPLETED, [[95, HomeAway.AWAY], [88, HomeAway.HOME]]],
        [MatchStatus.COMPLETED, [[97, HomeAway.HOME], [101, HomeAway.AWAY]]],
        [MatchStatus.COMPLETED, [[99, HomeAway.HOME], [104, HomeAway.AWAY]]],
        [MatchStatus.COMPLETED, [[102, HomeAway.AWAY], [110, HomeAway.HOME]]],
      ]);
      expect(recordResult.mock.calls).toEqual([[EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 1 }), FED]]);
      expect(applyStatuses).toHaveBeenCalledWith([]);
      expect(result.writeDiagnostics.rows).toEqual([expect.objectContaining({ externalId: 's1,s2,s3,s4,s5', disposition: 'UPDATED' })]);
    });

    it('records the away side as the winner when the series\' away team wins four, and writes nothing again for a series already holding that result', async () => {
      const decided = series();
      decided[1] = withHomeAway(decided[1], { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 0, awayScore: 4 });
      const { deps, recordResult } = writer(decided);
      const sweep = ['d1', 'd2', 'd3', 'd4'].map((id, index) => nth(index + 1, game(id, 'DAL', 'PHI', 5, 2)));

      const result = await writeGameScores(deps, EVENT, sweep);

      expect(recordResult).not.toHaveBeenCalled();
      expect(result.writeDiagnostics.rows).toEqual([expect.objectContaining({ internalId: 'm2', disposition: 'UNCHANGED' })]);
    });

    it('first checks for settled contests on the slot when the last game of a decided series their tiebreakers were measured against is rescored with the same winner, and not when an earlier game is', async () => {
      const decidedSeries = () => {
        const [m1, ...rest] = series();
        const first = expectDefined(m1.games.at(0));
        const scores = [[90, 100], [95, 98], [97, 101], [99, 104]];
        const match: SportEventRoundMatchResults = {
          ...withHomeAway(m1, { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 0 }),
          slot: { ...m1.slot, seriesFormat: SeriesFormat.BEST_OF, tiebreakerMatchId: m1.id },
          games: scores.map((score, index) => ({
            ...first, id: `m1-g${String(index + 1)}`, gameNumber: index + 1, status: MatchStatus.COMPLETED,
            sideResults: score.map((points, side) => ({ sportEventRoundMatchSideId: `m1-s${String(side + 1)}`, sideNumber: side + 1, score: points, position: null, startPosition: null, scoreToPar: null, periodsCompleted: null, status: null, periodScores: [] })),
          })),
        };
        return writer([match, ...rest]);
      };
      // Buffalo is side 1, and Kansas City won all four.
      const sweep = (third: number, fourth: number) => [nth(1, game('s1', 'KC', 'BUF', 100, 90)), nth(2, game('s2', 'KC', 'BUF', 98, 95)), nth(3, game('s3', 'KC', 'BUF', third, 97)), nth(4, game('s4', 'KC', 'BUF', fourth, 99))];
      const last = decidedSeries();
      const earlier = decidedSeries();
      const [{ slot: { seasonSlotId } }] = series();

      await writeGameScores(last.deps, EVENT, sweep(101, 109));
      await writeGameScores(earlier.deps, EVENT, sweep(120, 104));

      expect(last.raiseIfSettled.mock.calls.map(([, slotIds]) => [...slotIds])).toEqual([[seasonSlotId]]);
      expect(earlier.raiseIfSettled.mock.calls.map(([, slotIds]) => [...slotIds])).toEqual([[]]);
      expect(last.recordResult).not.toHaveBeenCalled();
    });

    it('puts the wins so far on the series\' match as its live score while no side has four, a game under way adding none', async () => {
      const { deps, recordResult, applyStatuses } = writer(series());

      await writeGameScores(deps, EVENT, [
        nth(1, game('s1', 'KC', 'BUF', 100, 90)),
        nth(2, game('s2', 'BUF', 'KC', 101, 99)),
        nth(3, game('s3', 'KC', 'BUF', 104, 100)),
        nth(4, game('s4', 'BUF', 'KC', 50, 61, ProviderGameState.IN_PROGRESS)),
        nth(5, game('s5', 'KC', 'BUF', null, null, ProviderGameState.SCHEDULED)),
      ]);

      expect(recordResult).not.toHaveBeenCalled();
      expect(applyStatuses).toHaveBeenCalledWith([{ id: 'm1', status: MatchStatus.IN_PROGRESS }]);
    });

    it('takes a series\' live score back off when none of its games has started, and leaves alone a series not yet under way', async () => {
      const matches = series();
      matches[0] = withHomeAway(matches[0], { status: MatchStatus.IN_PROGRESS, homeScore: 0, awayScore: 0 });
      const { deps, applyStatuses } = writer(matches);

      await writeGameScores(deps, EVENT, [
        nth(1, game('s1', 'KC', 'BUF', null, null, ProviderGameState.POSTPONED)),
        nth(1, game('t1', 'PHI', 'DAL', null, null, ProviderGameState.SCHEDULED)),
      ]);

      expect(applyStatuses).toHaveBeenCalledWith([{ id: 'm1', status: MatchStatus.SCHEDULED }]);
    });

    it('counts no win for a final game with no score, and puts no live score on a series an admin has already decided', async () => {
      const matches = series();
      matches[1] = withHomeAway(matches[1], { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 0 });
      const { deps, applyStatuses } = writer(matches);

      await writeGameScores(deps, EVENT, [
        nth(1, game('s1', 'KC', 'BUF', 100, 90)),
        nth(2, game('s2', 'KC', 'BUF', null, null)),
        nth(1, game('t1', 'PHI', 'DAL', 101, 99)),
      ]);

      expect(applyStatuses).toHaveBeenCalledWith([{ id: 'm1', status: MatchStatus.IN_PROGRESS }]);
    });

    it('puts no live status on a series already decided, though the feed sends one of its games', async () => {
      const matches = series();
      matches[1] = withHomeAway(matches[1], { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME });
      const { deps, applyStatuses, recordResult } = writer(matches);

      await writeGameScores(deps, EVENT, [nth(1, game('t1', 'PHI', 'DAL', 101, 99))]);

      expect(applyStatuses).toHaveBeenCalledWith([]);
      expect(recordResult).not.toHaveBeenCalled();
    });

    it('puts no live status on a cancelled series, though the feed sends one of its games', async () => {
      const matches = series();
      matches[1] = withHomeAway(matches[1], { status: MatchStatus.CANCELLED });
      const { deps, applyStatuses, recordResult } = writer(matches);

      await writeGameScores(deps, EVENT, [nth(1, game('t1', 'PHI', 'DAL', 101, 99, ProviderGameState.IN_PROGRESS))]);

      expect(applyStatuses).toHaveBeenCalledWith([]);
      expect(recordResult).not.toHaveBeenCalled();
    });

    it('counts a level game settled by a shoot-out as the shoot-out winner\'s, so a best-of-three takes its result at two wins', async () => {
      const { deps, recordResult } = writer(series([3, 1]));
      const shootout = { ...nth(2, game('s2', 'BUF', 'KC', 1, 1)), homeShootoutScore: 3, awayShootoutScore: 5 };

      await writeGameScores(deps, EVENT, [nth(1, game('s1', 'KC', 'BUF', 2, 0)), shootout]);

      expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 2, awayScore: 0 }), FED);
    });

    it('leaves alone a series whose feed has more decided games than the series is long, raising SERIES_GAMES_DO_NOT_FIT on its match, and one whose two teams two matches share', async () => {
      const matches = series([3, 3]);
      matches[2] = withHomeAway(matches[2], { homeSportEventParticipantId: 'sep-DAL', awaySportEventParticipantId: 'sep-PHI' });
      const { deps, recordResult, applyStatuses, logger } = writer(matches);

      const result = await writeGameScores(deps, EVENT, [
        nth(1, game('s1', 'KC', 'BUF', 2, 0)),
        nth(2, game('s2', 'BUF', 'KC', 2, 0)),
        nth(3, game('s3', 'KC', 'BUF', 1, 0)),
        nth(4, game('s4', 'BUF', 'KC', 1, 0)),
        nth(1, game('t1', 'PHI', 'DAL', 2, 1)),
      ]);

      expect(recordResult).not.toHaveBeenCalled();
      expect(applyStatuses).toHaveBeenCalledWith([]);
      // Three decided Games and a fourth past the series' length.
      expect(result.seriesFindings).toEqual([{ sportEventRoundMatchId: matches[0].id, decidedGames: 4 }]);
      expect(logger.warn).toHaveBeenCalledWith({ action: 'liveScore.game.ambiguous', data: { sportEventId: EVENT_ID, providerGameId: 't1' } }, expect.any(String));
    });

    it('raises SERIES_GAMES_DO_NOT_FIT on the match of a decided series its games leave with no winner, or of a series they give a side more wins than it takes, and resolves it on a series its games fit (#3656)', async () => {
      const decided = series();
      decided[0] = withHomeAway(decided[0], { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 0 });
      const undone = writer(decided);
      const tooMany = writer(series());
      const fitting = writer(series());

      const undoneResult = await writeGameScores(undone.deps, EVENT, [nth(2, game('s2', 'BUF', 'KC', 3, 1)), nth(1, game('s1', 'KC', 'BUF', 1, 3))]);
      const tooManyResult = await writeGameScores(tooMany.deps, EVENT, ['s1', 's2', 's3', 's4', 's5'].map((id, index) => nth(index + 1, game(id, 'KC', 'BUF', 3, 1))));
      const fittingResult = await writeGameScores(fitting.deps, EVENT, [nth(1, game('s1', 'KC', 'BUF', 3, 1))]);

      const matchId = decided[0].id;
      // Its four Games, the first now the other side's: 3-1, no winner.
      expect([undoneResult.seriesFindings, undoneResult.fitSeriesMatchIds]).toEqual([[{ sportEventRoundMatchId: matchId, decidedGames: 4 }], []]);
      expect(undone.recordResult).not.toHaveBeenCalled();
      expect([tooManyResult.seriesFindings, tooManyResult.fitSeriesMatchIds]).toEqual([[{ sportEventRoundMatchId: matchId, decidedGames: 5 }], []]);
      expect(tooMany.recordResult).not.toHaveBeenCalled();
      expect([fittingResult.seriesFindings, fittingResult.fitSeriesMatchIds]).toEqual([[], [matchId]]);
    });

    it('neither raises nor resolves SERIES_GAMES_DO_NOT_FIT on a series with a game of the batch that could not be read, since whether its games fit is not known (#4494)', async () => {
      // A decided series whose one scored Game leaves it no winner, and one its games fit.
      const decided = series();
      decided[0] = withHomeAway(decided[0], { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: 4, awayScore: 0 });
      const noWinner = writer(decided);
      const fitting = writer(series());
      LINKS.set('m1', 'g1');
      const games = [nth(1, game('g1', 'KC', 'BUF', 3, 1))];
      const unread = [unreadGameOf('s2', ['bdl-BUF', 'bdl-KC'])];

      const noWinnerResult = await writeGameScores(noWinner.deps, EVENT, games, unread);
      const fittingResult = await writeGameScores(fitting.deps, EVENT, games, unread);

      expect([noWinnerResult.seriesFindings, noWinnerResult.fitSeriesMatchIds]).toEqual([[], []]);
      expect([fittingResult.seriesFindings, fittingResult.fitSeriesMatchIds]).toEqual([[], []]);
    });

    it.each([
      ['its two teams named the other way round', unreadGameOf('s2', ['bdl-BUF', 'bdl-KC']), ['t1']],
      ['the id one of its Games holds and no teams', unreadGameOf('g1'), ['t1']],
      ['neither its teams nor a stored id, so any series may be the one', unreadGameOf('s9'), []],
    ])('places no new game of a series an unread game may be of, by %s, answering each as a SERIES_NOT_WHOLE row, and places the other series\' (#4602)', async (_by, unread, placed) => {
      const { deps, applySync } = writer(series());
      LINKS.set('m1', 'g1');

      const result = await writeGameScores(deps, EVENT, [nth(2, game('s3', 'KC', 'BUF', 3, 1)), nth(1, game('t1', 'PHI', 'DAL', 2, 1))], [unread]);

      expect(mappedOf(applySync).map(([, externalId]) => externalId)).toEqual(placed);
      expect(result.writeDiagnostics.rows.filter((row) => row.disposition === 'FAILED').map((row) => [row.externalId, row.failureReason]))
        .toEqual(['s3', 't1'].filter((id) => !placed.includes(id)).map((id) => [id, SyncRowFailureReason.SERIES_NOT_WHOLE]));
    });

    it('scores a Game already stored by its provider id while its series waits on an unread game, though the list now numbers it lower (#4602)', async () => {
      const { deps, applySync } = writer(series());
      LINKS.set('m1', 'g1');

      const result = await writeGameScores(deps, EVENT, [nth(1, game('g1', 'KC', 'BUF', 3, 1))], [unreadGameOf('s2', ['bdl-KC', 'bdl-BUF'])]);

      expect(applySync.mock.calls.flatMap(([sync]) => sync.scores.map((score) => score.id))).toEqual(['m1-g1']);
      expect(result.writeDiagnostics.rows.some((row) => row.disposition === 'FAILED')).toBe(false);
    });

    it('plays single games in a round whose slot is played in single games, and a series in the final\'s best-of-seven slot', async () => {
      const matches = series([1, 7]);
      matches[2] = withHomeAway(matches[2], { homeSportEventParticipantId: 'sep-KC', awaySportEventParticipantId: 'sep-PHI' });
      const { deps, recordResult, applySync } = writer(matches);

      await writeGameScores(deps, EVENT, [
        game('r1', 'KC', 'BUF', 20, 17),
        ...['f1', 'f2', 'f3', 'f4'].map((id, index) => nth(index + 1, game(id, 'PHI', 'KC', 3, 1))),
      ]);

      expect(mappedOf(applySync)).toEqual(expect.arrayContaining([['m1-g1', 'r1'], ['m3-g1', 'f1']]));
      expect(recordResult.mock.calls).toEqual([
        [EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.HOME, homeScore: 20, awayScore: 17 }), FED],
        [EVENT_ID, { roundNumber: 2, matchNumber: 3 }, homeAwayResult({ winnerSide: MatchSide.AWAY, homeScore: 0, awayScore: 4 }), FED],
      ]);
    });
  });

  it('reads the sides and the team mappings once for the whole batch, however many games it holds', async () => {
    const { deps, findByIds, findByExternalIdsOnEvent } = writer(bracket());

    await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24), game('g2', 'PHI', 'DAL', 30, 10)]);

    expect(findByIds).toHaveBeenCalledTimes(1);
    // Each match's sides in side order: the away team's side 1, then the home team's side 2.
    expect(findByIds).toHaveBeenCalledWith(['sep-BUF', 'sep-KC', 'sep-DAL', 'sep-PHI']);
    expect(findByExternalIdsOnEvent).toHaveBeenCalledTimes(1);
    expect(findByExternalIdsOnEvent).toHaveBeenCalledWith('event-1', ProviderCode.BALLDONTLIE, ['bdl-KC', 'bdl-BUF', 'bdl-PHI', 'bdl-DAL']);
  });
});

describe('writeGameScores: a game\'s periods from the feed (#2476)', () => {
  /** Quarters, as a league of four periods plays them. */
  const QUARTERS = { unit: 'QUARTER', count: 4 } as const;
  /** The bracket, every slot played in four quarters. */
  const quartered = () => bracket().map((match) => ({ ...match, slot: { ...match.slot, periods: QUARTERS } }));
  /** KC (home) 24 - BUF (away) 20, by quarter. */
  const QUARTER_POINTS: GamePeriodScoreUpdate[] = [
    { kind: 'REGULAR', periodNumber: 1, home: 7, away: 3 },
    { kind: 'REGULAR', periodNumber: 2, home: 7, away: 7 },
    { kind: 'REGULAR', periodNumber: 3, home: 3, away: 7 },
    { kind: 'REGULAR', periodNumber: 4, home: 7, away: 3 },
  ];
  const final = (periodScores: GamePeriodScoreUpdate[]) => ({ ...game('g1', 'KC', 'BUF', 24, 20), periodScores });
  const periodsOf = (applySync: ReturnType<typeof writer>['applySync']) => applySync.mock.calls.flatMap(([sync]) => sync.periods.map((each) => [each.gameId, each.sides.map((side) => [side.sideNumber, side.periodScores.map((period) => period.score)])]));
  /** The match's sides: the bracket puts the away team on side 1 and the home team on side 2. */
  const [AWAY_SIDE, HOME_SIDE] = [1, 2];
  /** The bracket with the first match's Game holding these periods, as a live sync wrote them. */
  const holding = (periods: readonly GamePeriodScoreUpdate[]) => {
    const [m1, ...rest] = quartered();
    const held = { ...m1, games: m1.games.map((stored) => ({ ...stored, sideResults: stored.sideResults.map((side) => ({
      ...side,
      periodScores: periods.map(({ kind, periodNumber, home, away }) => ({ kind, periodNumber, score: side.sideNumber === HOME_SIDE ? home : away })),
    })) })) };
    return [held, ...rest];
  };

  it('writes a final game\'s quarters with its Game on each team\'s side, before its result, and resolves any finding that they did not fit', async () => {
    const { deps, applySync, recordResult, standingOverridesToWrite } = writer(quartered());

    const result = await writeGameScores(deps, EVENT, [final(QUARTER_POINTS)]);

    expect(periodsOf(applySync)).toEqual([['m1-g1', [[HOME_SIDE, [7, 7, 3, 7]], [AWAY_SIDE, [3, 7, 7, 3]]]]]);
    expect(applySync.mock.invocationCallOrder[0]).toBeLessThan(recordResult.mock.invocationCallOrder[0]);
    expect(result.resolvedGameFindings).toEqual([{ kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, providerValue: 'g1' }]);
    expect(result.gameFindings).toEqual([]);
    // One read of the standing overrides, of both a side's facts and the Game's status (#3284), for the whole event under its lock (#3501), before the write.
    expect(standingOverridesToWrite).toHaveBeenCalledTimes(1);
    expect(standingOverridesToWrite).toHaveBeenCalledWith({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: EVENT.id }, [AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE, AdminOverrideFact.GAME_STATUS]);
    expect(standingOverridesToWrite.mock.invocationCallOrder[0]).toBeLessThan(applySync.mock.invocationCallOrder[0]);
  });

  it('clears the periods a final game\'s Game held from while it was played, and raises a finding, when the final periods do not add up to its score, so a squares contest on it waits', async () => {
    const { deps, applySync } = writer(holding(QUARTER_POINTS.slice(0, 3)));

    const result = await writeGameScores(deps, EVENT, [final(QUARTER_POINTS.map((period) => (period.periodNumber === 4 ? { ...period, home: 6 } : period)))]);

    expect(periodsOf(applySync)).toEqual([['m1-g1', [[HOME_SIDE, []], [AWAY_SIDE, []]]]]);
    expect(result.gameFindings).toEqual([{ kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, providerValue: 'g1' }]);
    expect(result.resolvedGameFindings).toEqual([]);
  });

  it('counts a final game with more periods of play than its slot has as not fitting', async () => {
    const { deps, applySync } = writer(holding(QUARTER_POINTS.slice(0, 3)));

    const result = await writeGameScores(deps, EVENT, [final([...QUARTER_POINTS.slice(0, 3), { kind: 'REGULAR', periodNumber: 4, home: 4, away: 3 }, { kind: 'REGULAR', periodNumber: 5, home: 3, away: 0 }])]);

    expect(periodsOf(applySync)).toEqual([['m1-g1', [[HOME_SIDE, []], [AWAY_SIDE, []]]]]);
    expect(result.gameFindings).toEqual([{ kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, providerValue: 'g1' }]);
  });

  describe('a refused batch\'s count of results that differ (#3798)', () => {
    /** The bracket with the first match's Game final, KC 24 - BUF 20, holding its quarters. */
    const decided = () => {
      const [m1, ...rest] = holding(QUARTER_POINTS);
      return [{ ...m1, games: m1.games.map((stored) => ({ ...stored, sideResults: stored.sideResults.map((side) => ({ ...side, score: side.sideNumber === HOME_SIDE ? 24 : 20 })) })) }, ...rest];
    };

    it('counts no result for a final the feed repeats, a game it maps to no Game of the event, one not final, one whose teams are not its match\'s, and an empty batch', async () => {
      const { deps, applySync, recordResult } = writer(decided());

      await expect(countGameResultsDiffering(deps, EVENT, [final(QUARTER_POINTS)])).resolves.toBe(0);
      await expect(countGameResultsDiffering(deps, EVENT, [game('g1', 'KC', 'BUF', 24, 20)])).resolves.toBe(0);
      await expect(countGameResultsDiffering(deps, EVENT, [game('g9', 'KC', 'BUF', 30, 3)])).resolves.toBe(0);
      await expect(countGameResultsDiffering(deps, EVENT, [game('g1', 'KC', 'BUF', 30, 3, ProviderGameState.IN_PROGRESS)])).resolves.toBe(0);
      await expect(countGameResultsDiffering(deps, EVENT, [game('g1', 'PHI', 'DAL', 30, 3)])).resolves.toBe(0);
      await expect(countGameResultsDiffering(deps, EVENT, [])).resolves.toBe(0);
      expect([applySync.mock.calls, recordResult.mock.calls]).toEqual([[], []]);
    });

    it('counts each side whose final score differs and each side whose periods of play differ', async () => {
      const { deps } = writer(decided());
      const homeFourth = QUARTER_POINTS.map((period) => (period.periodNumber === 4 ? { ...period, home: 8 } : period));

      await expect(countGameResultsDiffering(deps, EVENT, [{ ...final(homeFourth), homeScore: 25 }])).resolves.toBe(2);
      await expect(countGameResultsDiffering(deps, EVENT, [{ ...final(QUARTER_POINTS), homeScore: 23, awayScore: 21 }])).resolves.toBe(2);
    });

    it('counts no periods of play for a slot that keeps none, and a score the Game does not hold yet as one that differs', async () => {
      const { deps } = writer(bracket());

      await expect(countGameResultsDiffering(deps, EVENT, [final(QUARTER_POINTS)])).resolves.toBe(2);
    });

  });

  describe('a game a root admin cancelled (#3284)', () => {
    /** A root admin's correction of the first match's Game 1 status to cancelled. */
    const cancellation = standingOverrideOn('m1-g1', { id: 'status-1', fact: AdminOverrideFact.GAME_STATUS, kind: AdminOverrideKind.CORRECTION, subjectId: 'm1-g1', where: { subject: AdminOverrideSubject.GAME, sportEventId: OVERRIDE_EVENT_ID, gameId: 'm1-g1' } });
    const effectsOf = (applySync: ReturnType<typeof writer>['applySync']) => applySync.mock.calls.flatMap(([sync]) => sync.enterableFacts?.overrideEffects ?? []);

    it('holds a cancelled game against the feed\'s final: no result or score is written for it, the feed\'s status is held out and flagged, and its row says held', async () => {
      const matches = bracket();
      matches[0] = linked(matches[0], 'g1', { status: MatchStatus.CANCELLED });
      const { deps, recordResult, applySync } = writer(matches, [], [], [cancellation]);

      const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)]);

      expect(recordResult).not.toHaveBeenCalled();
      expect(effectsOf(applySync)).toEqual([{ overrideId: 'status-1', effect: 'HOLD', heldFeedValue: MatchStatus.COMPLETED, reopens: false }]);
      expect(result.overrideFlags).toEqual([{ overrideId: 'status-1', flag: AutoWriteFlag.FEED_DISAGREES }]);
      expect(result.writeDiagnostics.rows.filter((row) => row.entityType === SyncWriteSubject.ADMIN_OVERRIDE)).toEqual([expect.objectContaining({ disposition: 'HELD', before: { status: MatchStatus.CANCELLED }, after: { status: MatchStatus.COMPLETED } })]);
    });

    it('closes the cancellation as agreed, raising nothing, once the feed cancels the game too', async () => {
      const matches = bracket();
      matches[0] = linked(matches[0], 'g1', { status: MatchStatus.CANCELLED });
      const { deps, applySync } = writer(matches, [], [], [cancellation]);

      const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', null, null, ProviderGameState.CANCELLED)]);

      expect(effectsOf(applySync)).toEqual([{ overrideId: 'status-1', effect: 'CLOSE', reason: 'FEED_AGREED', closedValue: null }]);
      expect([result.overrideFlags, result.closedOverrideIds]).toEqual([[], ['status-1']]);
    });
  });

  describe('a side whose final score a root admin entered (#3284)', () => {
    /** A root admin's correction of one side's final in the first match's Game. */
    const correctionOf = (sideNumber: number) => standingOverrideOn('m1-g1', {
      id: `final-side-${String(sideNumber)}`, fact: AdminOverrideFact.GAME_SIDE_SCORE, kind: AdminOverrideKind.CORRECTION, subjectId: `side-result-${String(sideNumber)}`, where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: OVERRIDE_EVENT_ID, gameId: 'm1-g1', sideNumber },
    });
    const effectsOf = (applySync: ReturnType<typeof writer>['applySync']) => applySync.mock.calls.flatMap(([sync]) => sync.enterableFacts?.overrideEffects ?? []);
    const heldScore = (score: number) => ({ overrideId: `final-side-${String(HOME_SIDE)}`, effect: 'HOLD', heldFeedValue: { score, shootoutScore: null }, reopens: false });

    it('keeps the admin\'s score of a side in a game in play while the feed\'s differs, writes the other side\'s, holds the feed\'s out and flags it', async () => {
      const matches = bracket();
      matches[0] = linked(matches[0], 'g1', { status: MatchStatus.IN_PROGRESS, homeScore: 20, awayScore: 3 });
      const { deps, applySync } = writer(matches, [], [], [correctionOf(HOME_SIDE)]);

      const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 14, 10, ProviderGameState.IN_PROGRESS)]);

      expect(scoresOf(applySync).map(([, , sides]) => sides)).toEqual([[[10, expect.anything()], [20, expect.anything()]]]);
      expect(effectsOf(applySync)).toEqual([heldScore(14)]);
      expect(result.overrideFlags).toEqual([{ overrideId: `final-side-${String(HOME_SIDE)}`, flag: AutoWriteFlag.FEED_DISAGREES }]);
      expect(result.writeDiagnostics.rows.filter((row) => row.entityType === SyncWriteSubject.ADMIN_OVERRIDE)).toEqual([expect.objectContaining({ disposition: 'HELD', before: { sideScore: { score: 20, shootoutScore: null } }, after: { sideScore: { score: 14, shootoutScore: null } } })]);
    });

    it('replaces a fill of a side\'s score with the feed\'s differing one in a game in play, closing it with the score it held and flagging the replaced fill', async () => {
      const matches = bracket();
      matches[0] = linked(matches[0], 'g1', { status: MatchStatus.IN_PROGRESS, homeScore: 20, awayScore: 3 });
      const fill = standingOverrideOn('m1-g1', { id: 'final-fill', fact: AdminOverrideFact.GAME_SIDE_SCORE, kind: AdminOverrideKind.FILL, subjectId: 'side-result-2', where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: OVERRIDE_EVENT_ID, gameId: 'm1-g1', sideNumber: HOME_SIDE } });
      const { deps, applySync } = writer(matches, [], [], [fill]);

      const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 14, 10, ProviderGameState.IN_PROGRESS)]);

      expect(scoresOf(applySync).map(([, , sides]) => sides)).toEqual([[[10, expect.anything()], [14, expect.anything()]]]);
      expect(effectsOf(applySync)).toEqual([{ overrideId: 'final-fill', effect: 'CLOSE', reason: 'FEED_STATED', closedValue: { score: 20, shootoutScore: null } }]);
      expect(result.overrideFlags).toEqual([{ overrideId: 'final-fill', flag: AutoWriteFlag.FILL_REPLACED }]);
    });

    it('closes a corrected score as agreed, raising nothing, once the feed sends the admin\'s score; and records nothing again for a held feed score the run repeats', async () => {
      const agreeing = bracket();
      agreeing[0] = linked(agreeing[0], 'g1', { status: MatchStatus.IN_PROGRESS, homeScore: 14, awayScore: 10 });
      const agreed = writer(agreeing, [], [], [correctionOf(HOME_SIDE)]);
      const repeating = bracket();
      repeating[0] = linked(repeating[0], 'g1', { status: MatchStatus.IN_PROGRESS, homeScore: 20, awayScore: 10 });
      const held = standingOverrideOn('m1-g1', { id: `final-side-${String(HOME_SIDE)}`, fact: AdminOverrideFact.GAME_SIDE_SCORE, kind: AdminOverrideKind.CORRECTION, subjectId: 'side-result-2', where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: OVERRIDE_EVENT_ID, gameId: 'm1-g1', sideNumber: HOME_SIDE }, heldFeedValue: { score: 14, shootoutScore: null }, heldFeedValueAt: NOW });
      const repeated = writer(repeating, [], [], [held]);

      const [agreedResult, repeatedResult] = [await writeGameScores(agreed.deps, EVENT, [game('g1', 'KC', 'BUF', 14, 10, ProviderGameState.IN_PROGRESS)]), await writeGameScores(repeated.deps, EVENT, [game('g1', 'KC', 'BUF', 14, 10, ProviderGameState.IN_PROGRESS)])];

      expect(effectsOf(agreed.applySync)).toEqual([{ overrideId: `final-side-${String(HOME_SIDE)}`, effect: 'CLOSE', reason: 'FEED_AGREED', closedValue: null }]);
      expect([agreedResult.overrideFlags, agreedResult.closedOverrideIds]).toEqual([[], [`final-side-${String(HOME_SIDE)}`]]);
      expect(effectsOf(repeated.applySync)).toEqual([]);
      expect(repeatedResult.overrideFlags).toEqual([{ overrideId: `final-side-${String(HOME_SIDE)}`, flag: AutoWriteFlag.FEED_DISAGREES }]);
    });

    it('decides a final on the admin\'s score that stands, and carries the held feed score to the result writer with the result', async () => {
      const matches = bracket();
      matches[0] = linked(matches[0], 'g1', { status: MatchStatus.IN_PROGRESS, homeScore: 20, awayScore: 24 });
      const { deps, recordResult } = writer(matches, [], [], [correctionOf(HOME_SIDE)]);

      await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)]);

      expect(recordResult).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, homeAwayResult({ winnerSide: MatchSide.AWAY, homeScore: 20, awayScore: 24 }), { ...FED, overrideEffects: [heldScore(27)] });
    });

    it('writes no result for a final whose standing scores the match already holds, but still holds the feed\'s score out on the override', async () => {
      const matches = bracket();
      matches[0] = linked(matches[0], 'g1', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY, homeScore: 20, awayScore: 24 });
      const { deps, recordResult, applySync } = writer(matches, [], [], [correctionOf(HOME_SIDE)]);

      const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)]);

      expect(recordResult).not.toHaveBeenCalled();
      expect(effectsOf(applySync)).toEqual([heldScore(27)]);
      expect(result.overrideFlags).toEqual([{ overrideId: `final-side-${String(HOME_SIDE)}`, flag: AutoWriteFlag.FEED_DISAGREES }]);
    });

    it('still holds the feed\'s score out on the override and flags it when the match refuses the feed\'s final, so the feed never stalls silently', async () => {
      const matches = bracket();
      matches[0] = linked(matches[0], 'g1', { status: MatchStatus.IN_PROGRESS, homeScore: 24, awayScore: 24 });
      const { deps, recordResult, applySync } = writer(matches, [], [], [correctionOf(HOME_SIDE)]);
      // The admin's level score leaves the single game with no winner, which the match refuses.
      recordResult.mockRejectedValueOnce(new CodedError('MATCH_RESULT_INVALID', 'A single game needs a winner.'));

      const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 27, 24)]);

      expect(recordResult).toHaveBeenCalledTimes(1);
      expect(effectsOf(applySync)).toEqual([heldScore(27)]);
      expect(result.overrideFlags).toEqual([{ overrideId: `final-side-${String(HOME_SIDE)}`, flag: AutoWriteFlag.FEED_DISAGREES }]);
    });
  });

  describe('a side whose periods a root admin entered (#3281)', () => {
    /** A root admin's override of one side's periods of the first match's Game. */
    const overrideOf = (sideNumber: number, kind: AdminOverrideKind, overrides: Partial<Omit<StandingAdminOverride, 'fact' | 'where'>> = {}) => standingOverrideOn('m1-g1', {
      id: `override-side-${String(sideNumber)}`, fact: AdminOverrideFact.GAME_PERIOD_SCORES, kind, subjectId: `side-result-${String(sideNumber)}`, where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: OVERRIDE_EVENT_ID, gameId: 'm1-g1', sideNumber }, ...overrides,
    });
    const effectsOf = (applySync: ReturnType<typeof writer>['applySync']) => applySync.mock.calls.flatMap(([sync]) => sync.enterableFacts?.overrideEffects ?? []);
    const storedPeriods = (points: readonly number[]) => points.map((score, index) => ({ kind: 'REGULAR', periodNumber: index + 1, score }));
    const live = { ...game('g1', 'KC', 'BUF', 14, 10, ProviderGameState.IN_PROGRESS), periodScores: QUARTER_POINTS.slice(0, 2) };
    /** The admin's periods on the home side: the feed's, but for the first quarter. */
    const adminHome = QUARTER_POINTS.slice(0, 2).map((period) => (period.periodNumber === 1 ? { ...period, home: 6 } : period));

    it('keeps a correction while the feed\'s set for the side differs: only the other side is written, the feed\'s set is held on the override, and it is flagged', async () => {
      const { deps, applySync } = writer(holding(adminHome), [], [], [overrideOf(HOME_SIDE, AdminOverrideKind.CORRECTION)]);

      const result = await writeGameScores(deps, EVENT, [live]);

      // The away side agrees with what is stored, so nothing is left to write.
      expect(periodsOf(applySync)).toEqual([]);
      expect(effectsOf(applySync)).toEqual([{ overrideId: 'override-side-2', effect: 'HOLD', heldFeedValue: storedPeriods([7, 7]), reopens: false }]);
      expect(result.overrideFlags).toEqual([{ overrideId: 'override-side-2', flag: AutoWriteFlag.FEED_DISAGREES }]);
      expect(result.closedOverrideIds).toEqual([]);
    });

    it('writes the side with no override while the other side\'s correction stands', async () => {
      const { deps, applySync } = writer(holding(adminHome.slice(0, 1)), [], [], [overrideOf(HOME_SIDE, AdminOverrideKind.CORRECTION)]);

      await writeGameScores(deps, EVENT, [live]);

      expect(periodsOf(applySync)).toEqual([['m1-g1', [[AWAY_SIDE, [3, 7]]]]]);
    });

    it('closes a correction as agreed, writing no period, once the feed\'s whole set for the side is the admin\'s', async () => {
      const { deps, applySync } = writer(holding(QUARTER_POINTS.slice(0, 2)), [], [], [overrideOf(HOME_SIDE, AdminOverrideKind.CORRECTION)]);

      const result = await writeGameScores(deps, EVENT, [live]);

      expect(periodsOf(applySync)).toEqual([]);
      expect(effectsOf(applySync)).toEqual([{ overrideId: 'override-side-2', effect: 'CLOSE', reason: 'FEED_AGREED', closedValue: null }]);
      expect([result.overrideFlags, result.closedOverrideIds]).toEqual([[], ['override-side-2']]);
    });

    it('records nothing again on a correction whose held feed set the run repeats, and still flags it', async () => {
      const held = overrideOf(HOME_SIDE, AdminOverrideKind.CORRECTION, { heldFeedValue: storedPeriods([7, 7]), heldFeedValueAt: NOW });
      const { deps, applySync } = writer(holding(adminHome), [], [], [held]);

      const result = await writeGameScores(deps, EVENT, [live]);

      expect(effectsOf(applySync)).toEqual([]);
      expect(result.overrideFlags).toEqual([{ overrideId: 'override-side-2', flag: AutoWriteFlag.FEED_DISAGREES }]);
    });

    it('replaces a fill with the feed\'s differing set, closing it with the periods it held and flagging the replaced fill', async () => {
      const { deps, applySync } = writer(holding(adminHome), [], [], [overrideOf(HOME_SIDE, AdminOverrideKind.FILL)]);

      const result = await writeGameScores(deps, EVENT, [live]);

      expect(periodsOf(applySync)).toEqual([['m1-g1', [[HOME_SIDE, [7, 7]], [AWAY_SIDE, [3, 7]]]]]);
      expect(effectsOf(applySync)).toEqual([{ overrideId: 'override-side-2', effect: 'CLOSE', reason: 'FEED_STATED', closedValue: storedPeriods([6, 7]) }]);
      expect([result.overrideFlags, result.closedOverrideIds]).toEqual([[{ overrideId: 'override-side-2', flag: AutoWriteFlag.FILL_REPLACED }], ['override-side-2']]);
    });

    it('leaves a fill, and clears only the other side, when the final\'s periods do not fit the Game, and still raises the feed-fit finding', async () => {
      const { deps, applySync } = writer(holding(adminHome), [], [], [overrideOf(HOME_SIDE, AdminOverrideKind.FILL)]);

      const result = await writeGameScores(deps, EVENT, [final(QUARTER_POINTS.slice(0, 3))]);

      expect(periodsOf(applySync)).toEqual([['m1-g1', [[AWAY_SIDE, []]]]]);
      expect(effectsOf(applySync)).toEqual([]);
      expect(result.gameFindings).toEqual([{ kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, providerValue: 'g1' }]);
      expect(result.overrideFlags).toEqual([]);
    });

    it('keeps a correction against a final whose periods do not fit the Game: the admin\'s periods are not cleared, the unfit set is held on the override, and the feed-fit finding is raised', async () => {
      const { deps, applySync } = writer(holding(adminHome), [], [], [overrideOf(HOME_SIDE, AdminOverrideKind.CORRECTION), overrideOf(AWAY_SIDE, AdminOverrideKind.CORRECTION)]);

      const result = await writeGameScores(deps, EVENT, [final(QUARTER_POINTS.slice(0, 3))]);

      expect(periodsOf(applySync)).toEqual([]);
      expect(effectsOf(applySync)).toEqual([
        { overrideId: 'override-side-2', effect: 'HOLD', heldFeedValue: storedPeriods([7, 7, 3]), reopens: false },
        { overrideId: 'override-side-1', effect: 'HOLD', heldFeedValue: storedPeriods([3, 7, 7]), reopens: false },
      ]);
      expect(result.gameFindings).toEqual([{ kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, providerValue: 'g1' }]);
    });

    it('lists each override it met in the run\'s change rows with what it did: held, or the entry released', async () => {
      const { deps } = writer(holding(adminHome), [], [], [overrideOf(HOME_SIDE, AdminOverrideKind.CORRECTION)]);

      const result = await writeGameScores(deps, EVENT, [live]);

      expect(result.writeDiagnostics.rows.filter((row) => row.entityType === 'AdminOverride').map((row) => ['adminOverrideId' in row ? row.adminOverrideId : null, row.disposition, row.before, row.after])).toEqual([
        ['override-side-2', 'HELD', { periodScores: storedPeriods([6, 7]) }, { periodScores: storedPeriods([7, 7]) }],
      ]);
    });
  });

  it('writes a game in play\'s periods over so far, unchecked, and writes nothing when its Game already holds them', async () => {
    const live = { ...game('g1', 'KC', 'BUF', 14, 10, ProviderGameState.IN_PROGRESS), periodScores: QUARTER_POINTS.slice(0, 2) };
    const first = writer(quartered());
    await writeGameScores(first.deps, EVENT, [live]);
    expect(periodsOf(first.applySync)).toEqual([['m1-g1', [[HOME_SIDE, [7, 7]], [AWAY_SIDE, [3, 7]]]]]);

    const second = writer(holding(QUARTER_POINTS.slice(0, 2)));
    await writeGameScores(second.deps, EVENT, [live]);
    expect(periodsOf(second.applySync)).toEqual([]);
  });

  it('writes no periods of a game not yet started, or of a game in play whose Game is already decided', async () => {
    const scheduled = { ...game('g1', 'KC', 'BUF', 0, 0, ProviderGameState.SCHEDULED), periodScores: QUARTER_POINTS.slice(0, 1) };
    const upcoming = writer(quartered());
    await writeGameScores(upcoming.deps, EVENT, [scheduled]);
    expect(periodsOf(upcoming.applySync)).toEqual([]);

    const [m1, ...rest] = quartered();
    const decided = { ...m1, games: m1.games.map((stored) => ({ ...stored, status: MatchStatus.COMPLETED })) };
    const live = { ...game('g1', 'KC', 'BUF', 14, 10, ProviderGameState.IN_PROGRESS), periodScores: QUARTER_POINTS.slice(0, 2) };
    const late = writer([decided, ...rest]);
    await writeGameScores(late.deps, EVENT, [live]);
    expect(periodsOf(late.applySync)).toEqual([]);
  });

  it('clears the periods of a final game the feed sends none for on a slot that takes squares, and raises a finding, so a squares contest on it waits rather than settling on nothing', async () => {
    const [m1, ...rest] = holding(QUARTER_POINTS.slice(0, 3));
    const { deps, applySync } = writer([{ ...m1, slot: { ...m1.slot, squaresEligible: true } }, ...rest]);

    const result = await writeGameScores(deps, EVENT, [game('g1', 'KC', 'BUF', 24, 20)]);

    expect(periodsOf(applySync)).toEqual([['m1-g1', [[HOME_SIDE, []], [AWAY_SIDE, []]]]]);
    expect(result.gameFindings).toEqual([{ kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, providerValue: 'g1' }]);
  });

  it('writes nothing, and raises nothing, of a game whose feed sends no periods on a slot that takes no squares, or of a slot kept by no period', async () => {
    const none = writer(quartered().map((match) => ({ ...match, slot: { ...match.slot, squaresEligible: false } })));
    const result = await writeGameScores(none.deps, EVENT, [game('g1', 'KC', 'BUF', 24, 20)]);
    expect(periodsOf(none.applySync)).toEqual([]);
    expect(result.gameFindings).toEqual([]);

    const unperiodized = writer(bracket());
    await writeGameScores(unperiodized.deps, EVENT, [final(QUARTER_POINTS)]);
    expect(periodsOf(unperiodized.applySync)).toEqual([]);
  });

  it('treats periods arriving on a Game already decided as that Game deciding again, settling its squares contests, and first checks for a settled squares contest on the Game', async () => {
    const [m1, ...rest] = quartered();
    const decided = { ...m1, status: MatchStatus.COMPLETED, games: m1.games.map((stored) => ({ ...stored, status: MatchStatus.COMPLETED })) };
    const { deps, applySync, raiseIfSettled } = writer([decided, ...rest]);

    await writeGameScores(deps, EVENT, [final(QUARTER_POINTS)]);

    expect(raiseIfSettled).toHaveBeenCalledWith(EVENT_ID, [], [{ id: 'm1-g1', seasonSlotId: decided.slot.seasonSlotId }]);
    expect(applySync.mock.calls[0][1]).toEqual(expect.arrayContaining([expect.objectContaining({ type: BackgroundJobType.SETTLE_GAME_CONTESTS })]));
  });
});
