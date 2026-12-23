/**
 * A test event's series Games (#2031, slice 27.2b): a root admin's write of one Game of a best-of
 * series or a two-legged tie on a test event, the way test data gives a series its Games. A test
 * event's match gets its Game 1 when its bracket loads, and the match result route completes the
 * whole match, so Games 2 onward had no writer but the feed's. Each Game goes through the feed's
 * own Game write (`SportEventRoundMatchGameRepository.applySync`), with no provider id, and says
 * what a fed Game says: a Game made changes its event's Games, and a decided Game is decided for
 * the boards and contests that wait on it. One writer per Game: a single-game match's Game 1 is
 * the match result route's, so this write refuses it; and the series' result stays that route's,
 * never worked out from the Games. A real event's Games come from its feed alone (domain-model-concepts §4 *Not in the model*): the
 * route checks first that the event is a test event, and writes as its test data
 * (`SportEventService.requireTestDataSource`).
 */
import { randomUUID } from 'node:crypto';
import type { Clock } from '../../core/clock';
import { AdminOverrideLockScope, MatchStatus, StartPrecision, type FactSource } from '@poolmaster/shared/domain';
import type { ScopeLocks, SportEventRoundMatchGameRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import type { TestSeriesGameRequest, TestSeriesGameResponse } from '@poolmaster/shared/dto';
import { combineJobsForWrite } from '../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { SportEventError } from './errors';
import { EventWrite, type EventDerivations } from './event-derivations';

interface TestSeriesGameServiceDeps {
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  games: Pick<SportEventRoundMatchGameRepository, 'applySync'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** The event's lock, taken before the Game's write (#3113). */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** Writes the event's derived facts (slot dates, statuses) in the same unit of work as the Game (#3111). */
  derivations: Pick<EventDerivations, 'afterWrite'>;
  now: Clock;
}

export class TestSeriesGameService {
  constructor(private readonly deps: TestSeriesGameServiceDeps) {}

  /**
   * Creates the series' Game of `gameNumber`, or corrects it, with the time, status and scores
   * sent. 404 BRACKET_MATCH_NOT_FOUND for a match not in the event; 422 TEST_SERIES_GAME_INVALID
   * for a single-game match, a game number past the slot's series length, a Game whose one before
   * it is not there yet, a completion time sent with any status but COMPLETED or missing with it,
   * a side that is not the match's, or a new time for a Game already made.
   */
  async write(input: { sportEventId: string; roundNumber: number; matchNumber: number; gameNumber: number; body: TestSeriesGameRequest }, source: Exclude<FactSource, { kind: 'FEED' }>): Promise<TestSeriesGameResponse> {
    const { sportEventId, roundNumber, matchNumber, gameNumber, body } = input;
    // The event's lock before the match the write is decided on is read (#3113): two writers of
    // one event's results come one after the other, each with its own results version.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const match = (await this.deps.matches.findBySportEvent(sportEventId)).find((each) => each.roundNumber === roundNumber && each.matchNumber === matchNumber);
    if (match === undefined) throw new SportEventError(`Event ${sportEventId} has no match ${String(matchNumber)} in round ${String(roundNumber)}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    const refuse = (why: string) => new SportEventError(`Game ${String(gameNumber)} of round ${String(roundNumber)} match ${String(matchNumber)}: ${why}`, 'TEST_SERIES_GAME_INVALID', 422);
    const { seriesGames } = match.slot;
    if (seriesGames === 1) throw refuse('the match is a single game, whose result route writes its Game 1.');
    if (gameNumber > seriesGames) throw refuse(`the series is at most ${String(seriesGames)} games.`);
    const stored = match.games.find((game) => game.gameNumber === gameNumber);
    const before = match.games.find((game) => game.gameNumber === gameNumber - 1);
    if (stored === undefined && before === undefined) throw refuse(`game ${String(gameNumber - 1)} is not there yet.`);
    const completed = body.status === MatchStatus.COMPLETED;
    if (completed !== (body.completedAt !== null)) throw refuse('a completion time goes with a COMPLETED Game, and only with one.');
    const sideNumbers = new Set(match.sides.map((side) => side.sideNumber));
    if (body.sides.length !== sideNumbers.size || new Set(body.sides.map((side) => side.sideNumber)).size !== body.sides.length || body.sides.some((side) => !sideNumbers.has(side.sideNumber))) {
      throw refuse('each of the match\'s sides goes once.');
    }
    const scheduledDate = new Date(body.scheduledAt);
    if (stored !== undefined && stored.scheduledDate?.getTime() !== scheduledDate.getTime()) throw refuse('its time was set when it was made.');

    // A new Game plays in its match's slot, at its match's site, as the Game before it, as the feed's do.
    const gameId = stored?.id ?? randomUUID();
    const created = stored === undefined && before !== undefined
      ? [{ id: gameId, sportEventId, sportEventRoundMatchId: match.id, sportEventSlotId: before.sportEventSlotId, gameNumber, isNeutralSite: before.isNeutralSite, scheduledDate, scheduledDatePrecision: StartPrecision.DATE_TIME }]
      : [];
    // A Game is decided when it first completes, or when a completed Game's scores change, as a
    // fed one is: sending the same final again (a loader re-run) settles nothing twice.
    const storedScore = (sideNumber: number) => stored?.sideResults.find((side) => side.sideNumber === sideNumber)?.score ?? null;
    const decides = completed && (stored?.status !== MatchStatus.COMPLETED || body.sides.some((side) => side.score !== storedScore(side.sideNumber)));
    // A score or status the write moves on a Game not decided by it is still a result a board reads.
    const moves = stored === undefined || stored.status !== body.status || body.sides.some((side) => side.score !== storedScore(side.sideNumber));
    const decidedAt = this.deps.now();
    const followUps = combineJobsForWrite(...await Promise.all([
      ...(created.length > 0 ? [this.deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId })] : []),
      ...(decides ? [this.deps.domainEvents.collect({ type: DomainEventType.MATCH_GAME_DECIDED, sportEventId, sportEventRoundMatchGameId: gameId, decidedAt })] : []),
    ]));
    await this.deps.games.applySync({
      sportEventId,
      providerCode: null,
      created,
      mapped: [],
      moved: [],
      rescheduled: [],
      scores: [{
        id: gameId,
        sportEventRoundMatchId: match.id,
        status: body.status,
        completedAt: body.completedAt === null ? null : new Date(body.completedAt),
        sides: body.sides.map(({ sideNumber, score, homeAway }) => ({ sideNumber, score, homeAway, shootoutScore: null })),
      }],
      periods: [],
      // A side's score is a fact a feed and an admin both write (#3284): on a test event the root admin's test data.
      enterableFacts: { source, at: decidedAt, overrideEffects: [] },
    }, followUps.jobs);
    followUps.queued();
    await this.deps.derivations.afterWrite([sportEventId], [
      ...(created.length > 0 ? [EventWrite.GAMES_CHANGED] : []),
      ...(decides ? [EventWrite.GAME_DECIDED] : []),
      // A Game set to CANCELLED, or out of it, moves what its slot's lock reads.
      ...((stored?.status === MatchStatus.CANCELLED) !== (body.status === MatchStatus.CANCELLED) ? [EventWrite.GAMES_CANCELLED] : []),
    ], [], decides
      ? [{ type: DomainEventType.GAME_DECIDED, sportEventId, sportEventRoundMatchId: match.id, decidedAt }]
      : moves ? [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }] : []);
    return { sportEventRoundMatchGameId: gameId, created: stored === undefined };
  }
}
