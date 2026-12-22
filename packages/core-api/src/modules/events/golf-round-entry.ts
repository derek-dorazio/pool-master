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
import type { AdminOverrideRepository, FieldGameRepository, SportEventRepository } from '@poolmaster/shared/db';
import { adminOverrideKeyOf, AdminOverrideFact } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { decideAdminEntry, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES, type StrokePlayRound } from '../admin-overrides/fact-policies';
import type { GolfRoundScorePatch, StrokePlayResultService } from '../scoring-families/stroke-play/stroke-play-result-service';
import { handFactSourceOf } from './test-data-source';
import { SportEventError } from './errors';

const STROKE_PLAY_ROUND = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.STROKE_PLAY_ROUND];

export interface GolfRoundEntryDeps {
  sportEvents: Pick<SportEventRepository, 'isTestEvent'>;
  rounds: Pick<StrokePlayResultService, 'updateRoundScore'>;
  /** The golfer's round as it stands before the entry, and its side result after. */
  fieldGames: Pick<FieldGameRepository, 'findResults'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'record' | 'lockFor'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class GolfRoundEntry {
  constructor(private readonly deps: GolfRoundEntryDeps) {}

  /**
   * Saves the golfer's round as `StrokePlayResultService.updateRoundScore` does, with its refusals;
   * on a synced event the round is then the admin's (see the file comment), which needs the admin's
   * note: 422 ADMIN_OVERRIDE_NOTE_REQUIRED without one, 409 ADMIN_OVERRIDE_SAME_AS_FEED when the
   * round sent is the one the golfer holds. 404 EVENT_NOT_FOUND for no such event.
   */
  async enter(sportEventId: string, roundNumber: number, sportEventParticipantId: string, patch: GolfRoundScorePatch, admin: { userId: string; note: string | null }): Promise<void> {
    const source = await handFactSourceOf(this.deps.sportEvents, sportEventId, admin, 'A round entered on a synced event needs a note saying why.');
    if (source.kind === 'TEST_DATA') return this.deps.rounds.updateRoundScore(sportEventId, roundNumber, sportEventParticipantId, patch, source);

    // The event's lock first, before the round is read (#3501): the score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.STROKE_PLAY_ROUND], { sportEventId });
    const resultOf = async () => (await this.deps.fieldGames.findResults(sportEventId))
      .find((result) => result.sportEventParticipantId === sportEventParticipantId && result.roundNumber === roundNumber);
    const before = await resultOf();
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
    const decision = decideAdminEntry(STROKE_PLAY_ROUND, standing, stored, entered);
    if (decision.refused !== null) throw new SportEventError('The golfer already holds that round: send only a round that changes.', 'ADMIN_OVERRIDE_SAME_AS_FEED', 409);

    await this.deps.rounds.updateRoundScore(sportEventId, roundNumber, sportEventParticipantId, patch, source);
    // The round's side result as the write left it: a free row is deleted and inserted again (only
    // a row an override holds keeps its id), and the write makes one where the golfer had none.
    const sideResultId = (await resultOf())?.sideResultId;
    if (sideResultId === undefined) throw new Error(`Golfer ${sportEventParticipantId} has no round ${String(roundNumber)} on sport event ${sportEventId} after it was saved.`);
    await this.deps.entries.record(lock, adminOverrideKeyOf({ fact: AdminOverrideFact.STROKE_PLAY_ROUND, subjectId: sideResultId }), decision, source, this.deps.now());
    this.deps.logger?.info({ sportEventId, roundNumber, sportEventParticipantId }, 'A root admin entered a golfer\'s round on a synced event; the feed leaves it to the admin');
  }
}
