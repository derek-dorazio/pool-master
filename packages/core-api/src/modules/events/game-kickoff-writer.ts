/**
 * The one write of a synced Game's kickoff in a root admin's name (#3281): an entry, a removed
 * fill, which clears it. The kickoff's owner is `gameKickoffOf`'s: the Match for Game 1 (the
 * bracket's one match edit writes it), the Game itself for a later game of a series (the Game
 * write the feed uses), each with the follow-ups of any Game write (its slot dated again,
 * `SPORT_EVENT_GAMES_CHANGED`).
 */
import type { SportEventRoundMatchGameRepository } from '@poolmaster/shared/db';
import { matchPlaceOf, type FactSource, type SportEventRoundMatch, type SportEventRoundMatchGame, type StartWithPrecision } from '@poolmaster/shared/domain';
import { combineJobsForWrite } from '../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { SportEventBracketService } from './sport-event-bracket-service';

export interface GameKickoffWriterDeps {
  /** Game 1's kickoff is its Match's: the bracket's one match edit writes it. */
  bracket: Pick<SportEventBracketService, 'updateMatch'>;
  /** A later Game's kickoff is its own: the Game write the feed uses. */
  games: Pick<SportEventRoundMatchGameRepository, 'applySync'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
}

/** Sets the Game's kickoff to `kickoff`, or clears it for null, as the admin named in `source`. */
export async function writeAdminGameKickoff(
  deps: GameKickoffWriterDeps,
  target: { sportEventId: string; match: SportEventRoundMatch; game: Pick<SportEventRoundMatchGame, 'id' | 'gameNumber'> },
  kickoff: StartWithPrecision | null,
  source: Extract<FactSource, { kind: 'ADMIN' }>,
  at: Date,
): Promise<void> {
  const { sportEventId, match, game } = target;
  if (game.gameNumber === 1) {
    await deps.bracket.updateMatch(sportEventId, matchPlaceOf(match), kickoff === null ? { scheduledDate: null } : { scheduledDate: kickoff.at, scheduledDatePrecision: kickoff.precision });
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
}
