/**
 * GolfRoundEntry — a root admin's round for one golfer (#3284, epic #3280): its strokes, to par,
 * holes thru and status, through the one route for test and synced events alike. On a test event it
 * is the admin's own result path. On a synced event the round is a correctable fact
 * (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): the four
 * values are one fact (STROKE_PLAY_ROUND), with one `AdminOverride` on the round's side result,
 * opened in the same request as the write with the admin's note. A round the golfer already holds
 * is refused, so nothing is written. The score sync then leaves the round as entered until the feed
 * agrees or the admin removes the override (`decideAutoWrite`).
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, FieldGameRepository, SportEventRepository, SportEventRoundRepository } from '@poolmaster/shared/db';
import { adminOverrideKeyOf, AdminOverrideFact } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { AdminEntryConsequences, SettledResultEntryConsequence } from '../admin-overrides/admin-entry-consequence';
import { ADMIN_OVERRIDE_FACT_POLICIES, type StrokePlayRound } from '../admin-overrides/fact-policies';
import type { GolfRoundScorePatch, StrokePlayResultService } from '../scoring-families/stroke-play/stroke-play-result-service';
import { handFactSourceOf } from './test-data-source';
import { SportEventError } from './errors';

const STROKE_PLAY_ROUND = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.STROKE_PLAY_ROUND];

export interface GolfRoundEntryDeps {
  sportEvents: Pick<SportEventRepository, 'findHandEntryState'>;
  rounds: Pick<StrokePlayResultService, 'updateRoundScore' | 'requireGolfScoredEvent'>;
  /** The golfer's round as it stands before the entry: its side result after is the write's answer. */
  fieldGames: Pick<FieldGameRepository, 'findResults'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'record' | 'lockFor'>;
  /** The event's rounds: the Season slot the golfer's round is played in. */
  eventRounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
  /** What the entry's change does to a settled slot: refused in a closed year, else the Re-settle it is followed by. */
  consequences: Pick<AdminEntryConsequences, 'beforeWrite' | 'afterWrite' | 'resolveFeedCorrection'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class GolfRoundEntry {
  constructor(private readonly deps: GolfRoundEntryDeps) {}

  /**
   * Saves the golfer's round as `StrokePlayResultService.updateRoundScore` does, with its refusals;
   * on a synced event the round is then the admin's (see the file comment), which needs the admin's
   * note: 422 ADMIN_OVERRIDE_NOTE_REQUIRED without one, 409 ADMIN_OVERRIDE_SAME_AS_FEED when the
   * round sent is the one the golfer holds; 422 ROUND_VALUE_FEED_ONLY for a cut or a finish time,
   * which are not part of the round's fact and so only the feed writes them on a synced event; 409
   * ADMIN_OVERRIDE_YEAR_CLOSED where the change reaches only contests of a closed championship
   * year (`AdminEntryConsequences`). 404 EVENT_NOT_FOUND for no such event. Answers what the entry
   * did to a settled slot on a synced event; null on a test event, whose round opens no override.
   * 422 EVENT_SCORING_FAMILY_MISMATCH on an event whose scoring family keeps no rounds, before any other refusal of the round.
   */
  async enter(sportEventId: string, roundNumber: number, sportEventParticipantId: string, patch: GolfRoundScorePatch, admin: { userId: string; note: string | null }): Promise<SettledResultEntryConsequence | null> {
    const source = await handFactSourceOf(this.deps.sportEvents, sportEventId, [AdminOverrideFact.STROKE_PLAY_ROUND], admin, 'A round entered on a synced event needs a note saying why.');
    if (source.kind === 'TEST_DATA') {
      await this.deps.rounds.updateRoundScore(sportEventId, roundNumber, sportEventParticipantId, patch, source);
      return null;
    }
    // A round only goes on an event whose scoring family keeps rounds: refused before anything is read for it.
    await this.deps.rounds.requireGolfScoredEvent(sportEventId);
    // A golfer's cut and finish time are not part of STROKE_PLAY_ROUND: no override would hold
    // them, so the next sync would write over them unseen (§17). Only the feed writes them here.
    if (patch.missedCut !== undefined || patch.completedAt !== undefined) {
      throw new SportEventError('On a synced event, a golfer\'s cut and finish time come from the feed: send only strokes, to par, holes thru and status.', 'ROUND_VALUE_FEED_ONLY', 422);
    }

    // The event's lock first, before the round is read (#3501): the score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.STROKE_PLAY_ROUND], { sportEventId });
    const before = (await this.deps.fieldGames.findResults(sportEventId))
      .find((result) => result.sportEventParticipantId === sportEventParticipantId && result.roundNumber === roundNumber);
    const stored: StrokePlayRound | null = before === undefined || before.score === null || before.scoreToPar === null
      ? null
      : { strokes: before.score, scoreToPar: before.scoreToPar, thru: before.periodsCompleted, status: before.status };
    // The round as the patch leaves it; a round the golfer has none of needs its strokes and to par, as the write refuses without them.
    const strokes = patch.strokes ?? stored?.strokes;
    const scoreToPar = patch.scoreToPar ?? stored?.scoreToPar;
    if (strokes === undefined || scoreToPar === undefined) {
      throw new SportEventError(`Golfer ${sportEventParticipantId} has no round ${String(roundNumber)} on sport event ${sportEventId}; entering it needs both strokes and scoreToPar.`, 'ROUND_VALUES_REQUIRED', 422);
    }
    const entered: StrokePlayRound = {
      strokes,
      scoreToPar,
      thru: patch.thru !== undefined ? patch.thru : stored?.thru ?? null,
      status: patch.status !== undefined ? patch.status : stored?.status ?? null,
    };
    const standing = before === undefined ? null : await this.deps.overrides.standingOverride({ fact: AdminOverrideFact.STROKE_PLAY_ROUND, subjectId: before.sideResultId });
    // A golfer's round can be empty: removing an override the feed holds nothing against clears it, so no value is unstated.
    const decision = decideAdminEntry(STROKE_PLAY_ROUND, standing, stored, entered, null);
    if (decision.refused !== null) {
      throw refusalError(decision.refused, {
        [AdminEntryRefusal.SAME_VALUE]: () => new SportEventError('The golfer already holds that round: send only a round that changes.', 'ADMIN_OVERRIDE_SAME_AS_FEED', 409),
        [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new SportEventError('The round entered is the feed\'s the standing correction holds out: remove the correction instead.', 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
        // A golfer's round may always be corrected.
        [AdminEntryRefusal.FEED_STATES_IT]: () => new Error('The golfer\'s round was refused as fed in full, which a correctable fact never is.'),
      });
    }
    // The round's slot, as the round's write raises a settled change by: none for a round the
    // event does not have, which the write refuses (ROUND_BEYOND_SCHEDULE).
    const eventRound = (await this.deps.eventRounds.findBySportEvent(sportEventId)).find((each) => each.roundNumber === roundNumber);
    const prepared = await this.deps.consequences.beforeWrite(eventRound === undefined ? [] : [{ sportEventId, seasonSlotIds: [eventRound.slot.seasonSlotId], changedGames: [] }]);

    // The round and its settled slots, read above under the event's lock, go down to the write, which reads neither again (#3731).
    const { sideResultId } = await this.deps.rounds.updateRoundScore(sportEventId, roundNumber, sportEventParticipantId, patch, source, eventRound === undefined ? undefined : { round: eventRound, settled: prepared.settled });
    // The round's side result as the write left it, which the write answers: a free row is deleted and
    // inserted again (only a row an override holds keeps its id), and the write makes one where the golfer had none.
    if (sideResultId === null) throw new Error(`Golfer ${sportEventParticipantId} has no round ${String(roundNumber)} on sport event ${sportEventId} after it was saved.`);
    await this.deps.entries.record(lock, adminOverrideKeyOf({ fact: AdminOverrideFact.STROKE_PLAY_ROUND, subjectId: sideResultId }), decision, source, this.deps.now());
    this.deps.logger?.info({ sportEventId, roundNumber, sportEventParticipantId }, 'A root admin entered a golfer\'s round on a synced event; the feed leaves it to the admin');
    // The admin's entry is their decision on a feed correction the window refused (#3798).
    await this.deps.consequences.resolveFeedCorrection(sportEventId, null);
    return this.deps.consequences.afterWrite(prepared);
  }
}
