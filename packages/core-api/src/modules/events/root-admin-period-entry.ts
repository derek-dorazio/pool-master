/**
 * RootAdminPeriodEntry — a root admin's score at the end of a period (#772, #2476, #3281). On a
 * test event it is the admin's own result path, as it always was. On a synced event a side's
 * period scores are a correctable fact (rules/domain-model-conventions-rules.md §17 *A fed value
 * and an admin's override*): the score is written as on a test event, and each side whose periods
 * the entry changed takes an `AdminOverride` on its Game side result, in the same unit of work: a
 * fill where the side had no periods, a correction where it had. The scores sync then leaves that
 * side's periods as entered until the feed's whole set for it agrees or the admin removes the
 * override (`decideAutoWrite`). The final score is still the feed's.
 */
import { testDataSourceOf } from './test-data-source';
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, SportEventRepository, SportEventRoundMatchGameRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { AdminOverrideFact, gameNumbered, isAtPlace, PeriodKind, type FactSource, type MatchPlace, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { decideAdminEntry, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES, type SidePeriodScore } from '../admin-overrides/fact-policies';
import type { MatchResultService, PeriodScoreInput } from '../scoring-families/head-to-head/match-result-service';
import { SportEventError } from './errors';

const PERIOD_SCORES = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];

export interface RootAdminPeriodEntryDeps {
  sportEvents: Pick<SportEventRepository, 'isTestEvent'>;
  results: Pick<MatchResultService, 'recordPeriodScore'>;
  /** The bracket as it stands before the entry: what each side's periods were. */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  games: Pick<SportEventRoundMatchGameRepository, 'findSideResultIds'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'record'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** A side's periods of play in Game 1 of the match at the place; none for no such Game or side. */
function periodsOfSides(matches: readonly SportEventRoundMatch[], place: MatchPlace): { gameId: string | null; ofSide: (sideNumber: number) => SidePeriodScore[] } {
  const match = matches.find((candidate) => isAtPlace(candidate, place));
  const game = match === undefined ? null : gameNumbered(match, 1);
  return {
    gameId: game?.id ?? null,
    ofSide: (sideNumber) => (game?.sideResults.find((result) => result.sideNumber === sideNumber)?.periodScores ?? []).filter((period) => period.kind !== PeriodKind.SHOOTOUT),
  };
}

export class RootAdminPeriodEntry {
  constructor(private readonly deps: RootAdminPeriodEntryDeps) {}

  /**
   * Saves the score at the end of one period as `recordPeriodScore` does, with its refusals; on a
   * synced event each side whose periods changed is then the admin's (see the file comment), which
   * needs the admin's note: 422 ADMIN_OVERRIDE_NOTE_REQUIRED without one, 409
   * ADMIN_OVERRIDE_SAME_AS_FEED when the entry changes neither side's periods. 404 EVENT_NOT_FOUND
   * for no such event. Returns the bracket.
   */
  async record(sportEventId: string, place: MatchPlace, periodNumber: number, input: PeriodScoreInput, admin: { userId: string; note: string | null }): Promise<SportEventRoundMatch[]> {
    const isTest = await this.deps.sportEvents.isTestEvent(sportEventId);
    if (isTest === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    const testData = testDataSourceOf(isTest, admin.userId);
    if (testData !== null) return this.deps.results.recordPeriodScore(sportEventId, place, periodNumber, input, testData);
    if (admin.note === null) throw new SportEventError('A period score entered on a synced game needs a note saying why.', 'ADMIN_OVERRIDE_NOTE_REQUIRED', 422);
    const source: Extract<FactSource, { kind: 'ADMIN' }> = { kind: 'ADMIN', userId: admin.userId, note: admin.note };

    const before = periodsOfSides(await this.deps.matches.findBySportEvent(sportEventId), place);
    const matches = await this.deps.results.recordPeriodScore(sportEventId, place, periodNumber, input, source);
    const after = periodsOfSides(matches, place);
    if (after.gameId === null) return matches;
    const at = this.deps.now();
    const sideResults = await this.deps.games.findSideResultIds(after.gameId);
    let entered = 0;
    for (const { sideNumber } of input) {
      const sideResult = sideResults.find((each) => each.sideNumber === sideNumber);
      // The score's own write refused a Game with a side not set and wrote each side's result row, so a side without one is a broken write, not a request to refuse.
      if (sideResult === undefined) throw new Error(`Game ${after.gameId} has no result row for side ${String(sideNumber)} after its period score was saved.`);
      const subject = { fact: AdminOverrideFact.GAME_PERIOD_SCORES, subjectId: sideResult.id } as const;
      // One read per side of the one Game the entry is about: two, never a batch.
      const held = before.ofSide(sideNumber);
      const decision = decideAdminEntry(PERIOD_SCORES, await this.readStanding(subject), held.length === 0 ? null : held, after.ofSide(sideNumber));
      if (decision.refused !== null) continue;
      await this.deps.entries.record(subject, decision, source, at);
      entered += 1;
    }
    if (entered === 0) throw new SportEventError('The game already has that score at the end of the period.', 'ADMIN_OVERRIDE_SAME_AS_FEED', 409);
    this.deps.logger?.info({ sportEventId, ...place, periodNumber, sides: entered }, 'A root admin entered a period score on a synced Game; the feed leaves those sides\' periods to the admin');
    return matches;
  }

  private readStanding(subject: Parameters<AdminOverrideRepository['standingOverride']>[0]) {
    return this.deps.overrides.standingOverride(subject);
  }
}
