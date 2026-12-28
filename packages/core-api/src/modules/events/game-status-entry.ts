/**
 * GameStatusEntry — a root admin's status for one single game (#3284, epic #3280): calling a game
 * off that will not be played. Only a status of `ADMIN_ENTERED_GAME_STATUSES`, declared beside the
 * status moves, is entered; in progress and completed follow from scores. The status is written
 * through its owner (`MatchResultService.enterGameStatus`), the write every other way in uses. On
 * every event, a test event no provider feeds included (#3870), the status is a correctable fact
 * (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): an
 * `AdminOverride` on the Game records whose it is and why, in the same unit of work. The score sync
 * then leaves the game as entered (`decideAutoWrite`), raising FEED_DISAGREES_WITH_OVERRIDE while
 * the feed differs, until the feed says the same or the admin removes the override.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, ContestRepository, SportEventRepository } from '@poolmaster/shared/db';
import { ADMIN_ENTERED_GAME_STATUSES, AdminEntryReach, AdminOverrideFact, atMostOne, ContestStatus, MATCH_INITIAL_STATUS, type MatchStatus, type NamedScheduledGame, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { AdminEntryConsequences, GameCancelledEntryConsequence } from '../admin-overrides/admin-entry-consequence';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import type { MatchResultService } from '../scoring-families/head-to-head/match-result-service';
import { SportEventError } from './errors';
import { handFactSourceOf } from './admin-entry-source';
import type { EventGamesReads } from './event-games-reader';
import type { GameResultsReads } from './game-results-reader';

const GAME_STATUS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS];

/** Contests on a game that a cancellation still ends: every status but COMPLETED. */
const UNENDED_CONTEST_STATUSES = [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE] as const;

export interface GameStatusEntryDeps {
  sportEvents: Pick<SportEventRepository, 'findHandEntryState'>;
  results: Pick<MatchResultService, 'enterGameStatus'>;
  /** The Game as it stands before the entry: what its status was. */
  eventGames: Pick<EventGamesReads, 'scheduledGames'>;
  /** The match the entry changed, which it answers. */
  gameResults: Pick<GameResultsReads, 'matchResults'>;
  /** The standing picks a cancelled game reaches, and the squares contests on it the cancellation ends. */
  contests: Pick<ContestRepository, 'countCancellationReach'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'record' | 'lockFor'>;
  /** Where the entry, a root admin's decision on the event's results, resolves a feed correction the window refused (#3798). */
  consequences: Pick<AdminEntryConsequences, 'resolveFeedCorrection'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class GameStatusEntry {
  constructor(private readonly deps: GameStatusEntryDeps) {}

  /**
   * Enters the Game's status as `MatchResultService.enterGameStatus` writes it, with its refusals;
   * on every event it is then the admin's (see the file comment), which needs the admin's note.
   * 404 EVENT_NOT_FOUND; 404 BRACKET_MATCH_NOT_FOUND for no such Game; 422 GAME_STATUS_INVALID for
   * a status a root admin does not enter; 422 ADMIN_OVERRIDE_NOTE_REQUIRED with
   * no note; 409 ADMIN_OVERRIDE_SAME_AS_FEED for the status the game already holds; 409
   * ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the status a standing correction's removal writes. Returns
   * the match the entry changed, and what the cancellation reached, counted before the write.
   */
  async enter(sportEventId: string, gameId: string, status: MatchStatus, admin: { userId: string; note: string | null }): Promise<{ match: SportEventRoundMatchResults; entry: GameCancelledEntryConsequence }> {
    if (!ADMIN_ENTERED_GAME_STATUSES.includes(status)) {
      throw new SportEventError(`A root admin enters a game's status only to call it off: ${status} follows from its scores or the feed.`, 'GAME_STATUS_INVALID', 422);
    }
    const source = await handFactSourceOf(this.deps.sportEvents, sportEventId, admin, 'A status a root admin enters needs a note saying why.');
    // The event's lock first, before the status is read (#3501): the score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.GAME_STATUS], { sportEventId });
    const named = await this.requireGame(sportEventId, gameId);
    const { match } = named;
    const subject = { fact: AdminOverrideFact.GAME_STATUS, subjectId: gameId } as const;
    const decision = decideAdminEntry(GAME_STATUS, await this.deps.overrides.standingOverride(subject), match.status, status, MATCH_INITIAL_STATUS);
    if (decision.refused !== null) {
      throw refusalError(decision.refused, {
        [AdminEntryRefusal.SAME_VALUE]: () => new SportEventError(`Game ${gameId} is already ${status}.`, 'ADMIN_OVERRIDE_SAME_AS_FEED', 409),
        [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new SportEventError(`Game ${gameId}'s status entered is the one removing its standing correction writes: remove the correction instead.`, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
        // A Game's status may always be corrected.
        [AdminEntryRefusal.FEED_STATES_IT]: () => new Error(`Game ${gameId}'s status was refused as fed in full, which a correctable fact never is.`),
      });
    }
    // What calling the game off reaches, counted before the write.
    const entry = await this.reachOf(named);
    // The admin's entry is their decision on a feed correction the window refused (#3798), in the
    // same unit as the write. Resolved before it, while the event the entry read is still the
    // request's remembered one: after the write moves the event's status it would be read again.
    await this.deps.consequences.resolveFeedCorrection(sportEventId, match.id);
    await this.deps.results.enterGameStatus(sportEventId, gameId, status);
    const override = await this.deps.entries.record(lock, subject, decision, source, this.deps.now());
    this.deps.logger?.info({ sportEventId, gameId, status, adminOverrideId: override.id }, 'A root admin entered a Game\'s status; the feed leaves it to the admin');
    return { match: await this.deps.gameResults.matchResults(match.id), entry };
  }

  /** The Game named, read under its event's lock, with its match (404 BRACKET_MATCH_NOT_FOUND for one that is not the event's). */
  private async requireGame(sportEventId: string, gameId: string): Promise<NamedScheduledGame> {
    const found = atMostOne(await this.deps.eventGames.scheduledGames([gameId]), `Game ${gameId}`);
    if (found === undefined || found.match.sportEventId !== sportEventId) throw new SportEventError(`Sport event ${sportEventId} has no Game ${gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    return found;
  }

  /** What cancelling the match reaches: its standing picks and the contests they are in, and the squares contests on it not yet ended, where it is the match's Game 1. Three counts, one read. */
  private async reachOf({ match, game }: NamedScheduledGame): Promise<GameCancelledEntryConsequence> {
    const reach = await this.deps.contests.countCancellationReach({ sportEventRoundMatchId: match.id, gameOneId: game.gameNumber === 1 ? game.id : null, squaresStatuses: UNENDED_CONTEST_STATUSES });
    return { reach: AdminEntryReach.GAME_CANCELLED, ...reach };
  }
}
