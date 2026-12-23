/**
 * RaceResultEntry — a root admin's result for one runner in one session of a race (#3284, epic
 * #3280): how its race ended and its place, through the one route for test and synced events
 * alike. On a test event it is the admin's own result path. On a synced event the result is a
 * correctable fact (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's
 * override*): the two values are one fact (RACE_RESULT), with one `AdminOverride` on the runner's
 * side result, opened in the same request as the write with the admin's note. A result the runner
 * already holds is refused, so nothing is written. The score sync then leaves the result as entered
 * until the feed agrees or the admin removes the override (`decideAutoWrite`).
 *
 * One runner at a time: a whole finishing order on a real event is not entered by hand (#3284's
 * ruling; the bulk finishing order is the test event's, and goes with #3290). So no entry checks
 * the order of the whole race: a stewards' swap of two places is two entries, the first of which
 * leaves a place shared until the second.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, FieldGameRepository, FieldSideResult, SportEventRepository } from '@poolmaster/shared/db';
import { adminOverrideKeyOf, AdminOverrideFact, GameSideStatus } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { AdminEntryConsequences, SettledResultEntryConsequence } from '../admin-overrides/admin-entry-consequence';
import { ADMIN_OVERRIDE_FACT_POLICIES, type RaceResult } from '../admin-overrides/fact-policies';
import { raceResultOfSide, RaceResultError, type RaceResultService } from '../scoring-families/finish-position/race-result-service';
import { handFactSourceOf } from './test-data-source';

const RACE_RESULT = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.RACE_RESULT];

export interface RaceResultEntryDeps {
  sportEvents: Pick<SportEventRepository, 'findHandEntryState'>;
  results: Pick<RaceResultService, 'correctResult' | 'requireRaceScoredEvent'>;
  /** The runner's result as it stands before the entry: its side of the session's FIELD Game. */
  fieldGames: Pick<FieldGameRepository, 'findResults' | 'findResultsOfGames'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'record' | 'lockFor'>;
  /** What the entry's change does to a settled slot: refused in a closed year, else the Re-settle it is followed by. */
  consequences: Pick<AdminEntryConsequences, 'beforeWrite' | 'afterWrite'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class RaceResultEntry {
  constructor(private readonly deps: RaceResultEntryDeps) {}

  /**
   * Saves the runner's result in the session played as the event's round `roundNumber`. On a
   * synced event the result is then the admin's (see the file comment), which needs the admin's
   * note: 422 ADMIN_OVERRIDE_NOTE_REQUIRED without one, 409 ADMIN_OVERRIDE_SAME_AS_FEED when the
   * result sent is the one the runner holds, 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed's
   * result a standing correction holds out; 409 ADMIN_OVERRIDE_YEAR_CLOSED where the change reaches
   * only contests of a closed championship year (`AdminEntryConsequences`). 422
   * EVENT_SCORING_FAMILY_MISMATCH on an event whose scoring family keeps no race results, before any
   * other refusal; 422 RACE_RESULT_ROWS_INVALID for a place on a runner that did not finish; 404
   * EVENT_PARTICIPANT_NOT_FOUND for a runner with no side in that session. 404 EVENT_NOT_FOUND for
   * no such event. Answers what the entry did to a settled slot on a synced event; null on a test
   * event, whose result opens no override.
   */
  async enter(sportEventId: string, roundNumber: number, sportEventParticipantId: string, entered: RaceResult, admin: { userId: string; note: string | null }): Promise<SettledResultEntryConsequence | null> {
    const source = await handFactSourceOf(this.deps.sportEvents, sportEventId, [AdminOverrideFact.RACE_RESULT], admin, 'A race result entered on a synced event needs a note saying why.');
    // A result only goes on an event whose scoring family keeps race results: refused before anything is read for it.
    await this.deps.results.requireRaceScoredEvent(sportEventId);
    if (entered.status !== GameSideStatus.FINISHED && entered.position !== null) {
      throw new RaceResultError('Only a runner that finished has a place: send a null position for any other status.', 'RACE_RESULT_ROWS_INVALID', 422);
    }
    if (source.kind === 'TEST_DATA') {
      await this.deps.results.correctResult(sportEventId, await this.requireSide(sportEventId, roundNumber, sportEventParticipantId), entered, source, this.deps.now());
      return null;
    }

    // The event's lock first, before the result is read (#3501): the score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.RACE_RESULT], { sportEventId });
    const side = await this.requireSide(sportEventId, roundNumber, sportEventParticipantId);
    const standing = await this.deps.overrides.standingOverride({ fact: AdminOverrideFact.RACE_RESULT, subjectId: side.sideResultId });
    // A runner's result can be empty: removing an override the feed holds nothing against clears it, so no value is unstated.
    const decision = decideAdminEntry(RACE_RESULT, standing, raceResultOfSide(side), entered, null);
    if (decision.refused !== null) {
      throw refusalError(decision.refused, {
        [AdminEntryRefusal.SAME_VALUE]: () => new RaceResultError('The runner already holds that result: send only a result that changes.', 'ADMIN_OVERRIDE_SAME_AS_FEED', 409),
        [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new RaceResultError('The result entered is the feed\'s the standing correction holds out: remove the correction instead.', 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
        // A runner's result may always be corrected.
        [AdminEntryRefusal.FEED_STATES_IT]: () => new Error('The runner\'s result was refused as fed in full, which a correctable fact never is.'),
      });
    }
    const prepared = await this.deps.consequences.beforeWrite([{ sportEventId, seasonSlotIds: [side.seasonSlotId], changedGames: [] }]);
    const at = this.deps.now();
    await this.deps.results.correctResult(sportEventId, side, entered, source, at);
    // The override goes on the side result as written: a side no override holds is written anew, with a new id. Only its own Game's sides are read again.
    const written = (await this.deps.fieldGames.findResultsOfGames([side.gameId])).find((each) => each.sportEventParticipantId === sportEventParticipantId);
    if (written === undefined) throw new Error(`Runner ${sportEventParticipantId}'s result in Game ${side.gameId} was not found after it was written.`);
    await this.deps.entries.record(lock, adminOverrideKeyOf({ fact: AdminOverrideFact.RACE_RESULT, subjectId: written.sideResultId }), decision, source, at);
    this.deps.logger?.info({ sportEventId, roundNumber, sportEventParticipantId }, 'A root admin entered a runner\'s race result on a synced event; the feed leaves it to the admin');
    return this.deps.consequences.afterWrite(prepared);
  }

  /** The runner's side in the session played as the round: every runner the session lists has one. */
  private async requireSide(sportEventId: string, roundNumber: number, sportEventParticipantId: string): Promise<FieldSideResult> {
    const side = (await this.deps.fieldGames.findResults(sportEventId)).find((each) => each.roundNumber === roundNumber && each.sportEventParticipantId === sportEventParticipantId);
    if (side === undefined) {
      throw new RaceResultError(`Runner ${sportEventParticipantId} has no result in round ${String(roundNumber)} of sport event ${sportEventId}: the feed lists every runner of a session it sends.`, 'EVENT_PARTICIPANT_NOT_FOUND', 404);
    }
    return side;
  }
}
