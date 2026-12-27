/**
 * The one write of a synced Game's kickoff in a root admin's name (#3281): an entry, a removed
 * fill, which clears it. The kickoff's owner is `gameKickoffOf`'s: the Match for Game 1 (the
 * bracket's one match edit writes it), the Game itself for a later game of a series (the Game
 * write the feed uses), each with the follow-ups of any Game write (`SPORT_EVENT_GAMES_CHANGED`) and
 * the facts a Game change moves, its slot's dates, locks and tiebreaker game among them (#3111).
 */
import type { SportEventRoundMatchGameRepository } from '@poolmaster/shared/db';
import type { FactSource, SportEventRoundMatchScheduledGame, StartWithPrecision } from '@poolmaster/shared/domain';
import { combineJobsForWrite } from '../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { EventWrite, type EventDerivations } from './event-derivations';
import type { HeldBracketMatch, SportEventBracketService } from './sport-event-bracket-service';

export interface GameKickoffWriterDeps {
  /** Game 1's kickoff is its Match's: the bracket's one match edit writes it. */
  bracket: Pick<SportEventBracketService, 'updateMatch'>;
  /** A later Game's kickoff is its own: the Game write the feed uses. */
  games: Pick<SportEventRoundMatchGameRepository, 'applySync'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** The facts a Game's new kickoff moves, derived in the write's unit of work (#3111). */
  derivations: Pick<EventDerivations, 'afterWrite'>;
}

/**
 * Sets the Game's kickoff to `kickoff`, or clears it for null, as the admin named in `source`. The
 * match and Game are the caller's, read under the event's lock in this write's unit of work.
 */
export async function writeAdminGameKickoff(
  deps: GameKickoffWriterDeps,
  target: { sportEventId: string; match: HeldBracketMatch; game: Pick<SportEventRoundMatchScheduledGame, 'id' | 'gameNumber'> },
  kickoff: StartWithPrecision | null,
  source: Extract<FactSource, { kind: 'ADMIN' }>,
  at: Date,
): Promise<void> {
  const { sportEventId, match, game } = target;
  if (game.gameNumber === 1) {
    await deps.bracket.updateMatch(match, { kickoff: { scheduled: kickoff, source } });
    return;
  }
  const gamesChanged = combineJobsForWrite(await deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId }));
  await deps.games.applySync({
    sportEventId,
    providerCode: null,
    created: [],
    mapped: [],
    moved: [],
    rescheduled: [kickoff === null ? { id: game.id, scheduledDate: null, scheduledDatePrecision: null } : { id: game.id, scheduledDate: kickoff.at, scheduledDatePrecision: kickoff.precision }],
    scores: [],
    periods: [],
    enterableFacts: { source, at, overrideEffects: [] },
  }, gamesChanged.jobs);
  gamesChanged.queued();
  await deps.derivations.afterWrite([sportEventId], [EventWrite.GAMES_CHANGED]);
}
