/**
 * GameStatusEntry — a root admin's status for one single game (#3284, epic #3280): calling a game
 * off that will not be played. Only a status of `ADMIN_ENTERED_GAME_STATUSES`, declared beside the
 * status moves, is entered; in progress and completed follow from scores. The status is written
 * through its owner (`MatchResultService.enterGameStatus`), the write every other way in uses. On
 * a test event that is all. On a synced event the status is a correctable fact
 * (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): an
 * `AdminOverride` on the Game records whose it is and why, in the same unit of work. The score sync
 * then leaves the game as entered (`decideAutoWrite`), raising FEED_DISAGREES_WITH_OVERRIDE while
 * the feed differs, until the feed says the same or the admin removes the override.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, ContestEntryRoundMatchPredictionRepository, ContestRepository, SportEventRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { ADMIN_ENTERED_GAME_STATUSES, AdminEntryReach, AdminOverrideFact, ContestStatus, gameNumbered, MATCH_INITIAL_STATUS, type MatchStatus, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { AdminEntryConsequences, GameCancelledEntryConsequence } from '../admin-overrides/admin-entry-consequence';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import type { MatchResultService } from '../scoring-families/head-to-head/match-result-service';
import { SportEventError } from './errors';
import { handFactSourceOf } from './test-data-source';

const GAME_STATUS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS];

/** Contests on a game that a cancellation still ends: every status but COMPLETED. */
const UNENDED_CONTEST_STATUSES = [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE] as const;

export interface GameStatusEntryDeps {
  sportEvents: Pick<SportEventRepository, 'findHandEntryState'>;
  results: Pick<MatchResultService, 'enterGameStatus'>;
  /** The bracket as it stands before the entry: what the game's status was. */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  /** The standing picks a cancelled game reaches. */
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'countStandingOnMatch'>;
  /** The squares contests on the game a cancellation ends. */
  contests: Pick<ContestRepository, 'findSquaresOnGames'>;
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
   * on a synced event it is then the admin's (see the file comment), which needs the admin's note.
   * 404 EVENT_NOT_FOUND; 404 BRACKET_MATCH_NOT_FOUND for no such Game; 422 GAME_STATUS_INVALID for
   * a status a root admin does not enter; 422 ADMIN_OVERRIDE_NOTE_REQUIRED on a synced event with
   * no note; 409 ADMIN_OVERRIDE_SAME_AS_FEED for the status the game already holds; 409
   * ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the status a standing correction's removal writes. Returns
   * the bracket, and what the cancellation reached, counted before the write (null on a test event
   * whose game already held the status).
   */
  async enter(sportEventId: string, gameId: string, status: MatchStatus, admin: { userId: string; note: string | null }): Promise<{ matches: SportEventRoundMatch[]; entry: GameCancelledEntryConsequence | null }> {
    if (!ADMIN_ENTERED_GAME_STATUSES.includes(status)) {
      throw new SportEventError(`A root admin enters a game's status only to call it off: ${status} follows from its scores or the feed.`, 'GAME_STATUS_INVALID', 422);
    }
    const source = await handFactSourceOf(this.deps.sportEvents, sportEventId, [AdminOverrideFact.GAME_STATUS], admin, 'A status entered on a synced game needs a note saying why.');
    if (source.kind === 'TEST_DATA') {
      const match = await this.requireMatch(sportEventId, gameId);
      // A test game already in the status reaches nothing again.
      const entry = match.status === status ? null : await this.reachOf(match);
      return { matches: await this.deps.results.enterGameStatus(sportEventId, gameId, status), entry };
    }

    // The event's lock first, before the status is read (#3501): the score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.GAME_STATUS], { sportEventId });
    const match = await this.requireMatch(sportEventId, gameId);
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
    const entry = await this.reachOf(match);
    const matches = await this.deps.results.enterGameStatus(sportEventId, gameId, status);
    const override = await this.deps.entries.record(lock, subject, decision, source, this.deps.now());
    // The admin's entry is their decision on a feed correction the window refused (#3798).
    await this.deps.consequences.resolveFeedCorrection(sportEventId);
    this.deps.logger?.info({ sportEventId, gameId, status, adminOverrideId: override.id }, 'A root admin entered a synced Game\'s status; the feed leaves it to the admin');
    return { matches, entry };
  }

  private async requireMatch(sportEventId: string, gameId: string): Promise<SportEventRoundMatch> {
    const match = (await this.deps.matches.findBySportEvent(sportEventId)).find((each) => each.games.some((game) => game.id === gameId));
    if (match === undefined) throw new SportEventError(`Sport event ${sportEventId} has no Game ${gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    return match;
  }

  /** What cancelling the match reaches: its standing picks and the contests they are in, and the squares contests on its Game 1 not yet ended. Three counts. */
  private async reachOf(match: SportEventRoundMatch): Promise<GameCancelledEntryConsequence> {
    const gameOne = gameNumbered(match, 1);
    const [picks, squares] = await Promise.all([
      this.deps.predictions.countStandingOnMatch(match.id),
      gameOne === null ? Promise.resolve([]) : this.deps.contests.findSquaresOnGames([gameOne.id], UNENDED_CONTEST_STATUSES),
    ]);
    return { reach: AdminEntryReach.GAME_CANCELLED, pickContestCount: picks.contestCount, pickCount: picks.pickCount, squaresContestCount: squares.length };
  }
}
