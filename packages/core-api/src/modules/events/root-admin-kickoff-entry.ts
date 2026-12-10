/**
 * RootAdminKickoffEntry — a root admin's kickoff for a synced Game whose feed has not sent one, or
 * has sent its day only (#3066, epic #3063; Derek's option A). The one-off remediation
 * domain-model-concepts §4 *Not in the model* allows: the kickoff is written through its owner
 * (`gameKickoffOf`: the Match for Game 1, the Game itself for a later game of a series), with the
 * follow-ups of any Game write (its slot dated again, `SPORT_EVENT_GAMES_CHANGED`), and the Game's
 * GAME_KICKOFF_MISSING is raised and waived in the admin's name (`holdGameKickoffForRootAdmin`).
 * While that finding stays waived the sync keeps the admin's kickoff where the feed sends none or a
 * day only; the feed's first timed kickoff replaces it and resolves the finding (`fedKickoffWriteOf`).
 * A kickoff the feed sent with its time is the feed's, and a test event's kickoffs are set in its
 * bracket, so both are refused.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { SportEventRepository, SportEventRoundMatchGameRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { gameKickoffWithPrecisionOf, matchPlaceOf, StartPrecision, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import { combineJobsForWrite } from '../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { SportEventBracketService } from './sport-event-bracket-service';
import { SportEventError } from './errors';

export interface RootAdminKickoffEntryDeps {
  sportEvents: Pick<SportEventRepository, 'isTestEvent' | 'findById'>;
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  /** Game 1's kickoff is its Match's: the bracket's one match edit writes it. */
  bracket: Pick<SportEventBracketService, 'updateMatch'>;
  /** A later Game's kickoff is its own: the Game write the feed uses. */
  games: Pick<SportEventRoundMatchGameRepository, 'findProviderIdsOfGame' | 'applySync'>;
  findings: Pick<ProviderSyncFindingService, 'holdGameKickoffForRootAdmin' | 'enteredKickoffsOf'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  logger?: FastifyBaseLogger;
}

export class RootAdminKickoffEntry {
  constructor(private readonly deps: RootAdminKickoffEntryDeps) {}

  /**
   * Sets the Game's kickoff to `kickoff`, a time of day (DATE_TIME), and holds it for the admin (see
   * the file comment). Entering it again corrects it. 404 EVENT_NOT_FOUND for no such event, 404
   * GAME_KICKOFF_GAME_NOT_FOUND for a Game not in it; 409 GAME_KICKOFF_TEST_EVENT for a test event;
   * 409 GAME_KICKOFF_FED when the feed sent the Game's kickoff with its time. Returns the bracket.
   */
  async enter(sportEventId: string, gameId: string, kickoff: Date, userId: string): Promise<SportEventRoundMatch[]> {
    const isTest = await this.deps.sportEvents.isTestEvent(sportEventId);
    if (isTest === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    if (isTest) throw new SportEventError(`Sport event ${sportEventId} is a test event: set its kickoffs in its bracket.`, 'GAME_KICKOFF_TEST_EVENT', 409);
    const matches = await this.deps.matches.findBySportEvent(sportEventId);
    const match = matches.find((each) => each.games.some((game) => game.id === gameId));
    const game = match?.games.find((each) => each.id === gameId);
    if (match === undefined || game === undefined) throw new SportEventError(`Sport event ${sportEventId} has no Game ${gameId}.`, 'GAME_KICKOFF_GAME_NOT_FOUND', 404);
    const [event, mappings] = await Promise.all([this.deps.sportEvents.findById(sportEventId), this.deps.games.findProviderIdsOfGame(gameId)]);
    const stored = gameKickoffWithPrecisionOf(game, match);
    if (stored?.precision === StartPrecision.DATE_TIME && !(await this.deps.findings.enteredKickoffsOf([{ id: gameId, sportEventId, mappings }])).has(gameId)) {
      throw new SportEventError(`Game ${gameId}'s kickoff came from its feed with its time.`, 'GAME_KICKOFF_FED', 409);
    }

    if (game.gameNumber === 1) {
      await this.deps.bracket.updateMatch(sportEventId, matchPlaceOf(match), { scheduledDate: kickoff, scheduledDatePrecision: StartPrecision.DATE_TIME });
    } else {
      const gamesChanged = combineJobsForWrite(await this.deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId }));
      await this.deps.games.applySync({
        sportEventId,
        providerCode: null,
        created: [],
        mapped: [],
        moved: [],
        rescheduled: [{ id: gameId, scheduledDate: kickoff, scheduledDatePrecision: StartPrecision.DATE_TIME }],
        scores: [],
        periods: [],
      }, gamesChanged.jobs);
      gamesChanged.queued();
    }
    if (event === null || mappings.length === 0) {
      // The feed has not linked the Game yet: nothing of the feed's reaches it until it does.
      this.deps.logger?.warn({ sportEventId, gameId }, 'A root admin entered a kickoff on a synced Game the feed has not linked yet; the feed\'s kickoff replaces it once it sends one');
    } else {
      await this.deps.findings.holdGameKickoffForRootAdmin({ sportLeagueId: event.sportLeagueId, sportEventId, mappings, userId });
      this.deps.logger?.info({ sportEventId, gameId }, 'A root admin entered a synced Game\'s kickoff; the sync keeps it until the feed sends a timed one');
    }
    return this.deps.matches.findBySportEvent(sportEventId);
  }
}
