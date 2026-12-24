/**
 * GameSideLineEntry — a root admin's line for one side of one Game (#3284, epic #3280): its
 * periods of play, its final score, or both, in one request with one note. On a test event it is
 * the admin's own result path. On a synced event each value is a correctable fact
 * (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): the side's
 * whole set of periods is one fact (GAME_PERIOD_SCORES) and its final is another (GAME_SIDE_SCORE),
 * each with its own `AdminOverride` on the Game side result, opened in the same unit of work as
 * the values with the one note. A value sent that the side already holds refuses the whole line,
 * so nothing is written. The scores sync then leaves each value as entered until the feed agrees
 * or the admin removes its override (`decideAutoWrite`).
 */
import { handFactSourceOf } from './test-data-source';
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, SportEventRepository, SportEventRoundMatchGameRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { adminOverrideKeyOf, AdminOverrideFact, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminEntryDecision, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { AdminEntryConsequences, SettledResultEntryConsequence } from '../admin-overrides/admin-entry-consequence';
import { ADMIN_OVERRIDE_FACT_POLICIES, sideFinalScoreOf, sidePeriodScoresOf } from '../admin-overrides/fact-policies';
import { sideFinalChangeOf, sidePeriodScoresChangeOf, type MatchResultService, type SideLineWrite } from '../scoring-families/head-to-head/match-result-service';
import { SportEventError } from './errors';

const PERIOD_SCORES = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];
const SIDE_SCORE = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE];

export interface GameSideLineEntryDeps {
  sportEvents: Pick<SportEventRepository, 'findHandEntryState'>;
  results: Pick<MatchResultService, 'saveSideLine'>;
  /** The bracket as it stands before the entry: what the side's values were. */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  games: Pick<SportEventRoundMatchGameRepository, 'findSideResultIds'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'record' | 'lockFor'>;
  /** What the entry's change does to a settled slot: refused in a closed year, else the Re-settle it is followed by. */
  consequences: Pick<AdminEntryConsequences, 'beforeWrite' | 'afterWrite' | 'resolveFeedCorrection'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** One value of the line the admin's entry decided on: the fact, and what the decision found. */
type DecidedValue = { fact: AdminOverrideFact; decision: Extract<AdminEntryDecision, { refused: null }> };

export class GameSideLineEntry {
  constructor(private readonly deps: GameSideLineEntryDeps) {}

  /**
   * Saves the side's line as `MatchResultService.saveSideLine` does, with its refusals; on a synced
   * event each value sent is then the admin's (see the file comment), which needs the admin's
   * note: 422 ADMIN_OVERRIDE_NOTE_REQUIRED without one, 409 ADMIN_OVERRIDE_SAME_AS_FEED when a value
   * sent is the one the side holds. 404 EVENT_NOT_FOUND for no such event; 404
   * BRACKET_MATCH_NOT_FOUND for no such Game; 400 BAD_REQUEST for a line that sends neither value;
   * 409 ADMIN_OVERRIDE_YEAR_CLOSED where the change reaches only contests of a closed championship
   * year (`AdminEntryConsequences`). Returns the bracket, and on a synced event what the entry did
   * to a settled slot (null on a test event, whose line opens no override).
   */
  async enter(sportEventId: string, gameId: string, sideNumber: number, line: SideLineWrite, admin: { userId: string; note: string | null }): Promise<{ matches: SportEventRoundMatch[]; entry: SettledResultEntryConsequence | null }> {
    if (line.periodScores === undefined && line.final === undefined) throw new SportEventError('A side\'s line sends its periods, its final score or both.', 'BAD_REQUEST', 400);
    const source = await handFactSourceOf(this.deps.sportEvents, sportEventId, [AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE], admin, 'A line entered on a synced game needs a note saying why.');
    if (source.kind === 'TEST_DATA') return { matches: await this.deps.results.saveSideLine(sportEventId, gameId, sideNumber, line, source), entry: null };

    // The event's lock first, before the side's values are read (#3501): the score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE], { sportEventId });
    const match = (await this.deps.matches.findBySportEvent(sportEventId)).find((each) => each.games.some((candidate) => candidate.id === gameId));
    const game = match?.games.find((each) => each.id === gameId);
    if (match === undefined || game === undefined) throw new SportEventError(`Sport event ${sportEventId} has no Game ${gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    // A side with no result row yet holds no value and no override: the line's write makes the row.
    const sideResultBefore = (await this.deps.games.findSideResultIds(gameId)).find((each) => each.sideNumber === sideNumber)?.id ?? null;
    const standingOf = (fact: AdminOverrideFact) => (sideResultBefore === null ? Promise.resolve(null) : this.deps.overrides.standingOverride({ fact, subjectId: sideResultBefore }));
    // One read per value the line sends, two at most: one side of one Game, never a batch.
    const decided: DecidedValue[] = [];
    if (line.periodScores !== undefined) {
      decided.push(refusedOrDecided(AdminOverrideFact.GAME_PERIOD_SCORES, decideAdminEntry(PERIOD_SCORES, await standingOf(AdminOverrideFact.GAME_PERIOD_SCORES), sidePeriodScoresOf(game, sideNumber), line.periodScores, null)));
    }
    if (line.final !== undefined) {
      decided.push(refusedOrDecided(AdminOverrideFact.GAME_SIDE_SCORE, decideAdminEntry(SIDE_SCORE, await standingOf(AdminOverrideFact.GAME_SIDE_SCORE), sideFinalScoreOf(game, sideNumber), line.final, null)));
    }

    // What the line's change leaves settled behind, by the writer's own rule for each value it sends.
    const changes = [
      ...(line.periodScores === undefined ? [] : [sidePeriodScoresChangeOf(match, gameId)]),
      ...(line.final === undefined ? [] : [sideFinalChangeOf(match, gameId)]),
    ].filter((change) => change !== null);
    const prepared = await this.deps.consequences.beforeWrite(changes);

    const matches = await this.deps.results.saveSideLine(sportEventId, gameId, sideNumber, line, source);
    const sideResult = sideResultBefore ?? (await this.deps.games.findSideResultIds(gameId)).find((each) => each.sideNumber === sideNumber)?.id;
    // The line's write refused a side the Game does not have and made the side's result row, so a side without one is a broken write, not a request to refuse.
    if (sideResult === undefined) throw new Error(`Game ${gameId} has no result row for side ${String(sideNumber)} after its line was saved.`);
    const at = this.deps.now();
    for (const { fact, decision } of decided) {
      // One side's two values at most, each its own override row.
      await this.deps.entries.record(lock, adminOverrideKeyOf({ fact, subjectId: sideResult }), decision, source, at);
    }
    this.deps.logger?.info({ sportEventId, gameId, sideNumber, facts: decided.map((each) => each.fact) }, 'A root admin entered a side\'s line on a synced Game; the feed leaves those values to the admin');
    // The admin's entry is their decision on a feed correction the window refused (#3798).
    await this.deps.consequences.resolveFeedCorrection(sportEventId, match.id);
    return { matches, entry: await this.deps.consequences.afterWrite(prepared) };
  }
}

/** The decision of one value, or the refusal of the whole line when the side already holds it. */
function refusedOrDecided(fact: AdminOverrideFact, decision: AdminEntryDecision): DecidedValue {
  const what = fact === AdminOverrideFact.GAME_PERIOD_SCORES ? 'set of period scores' : 'final score';
  if (decision.refused !== null) {
    throw refusalError(decision.refused, {
      [AdminEntryRefusal.SAME_VALUE]: () => new SportEventError(`The side already holds that ${what}: send only the values that change.`, 'ADMIN_OVERRIDE_SAME_AS_FEED', 409),
      [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new SportEventError(`The ${what} entered is the feed's the standing correction holds out: remove the correction instead.`, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
      // A side's scores may always be corrected.
      [AdminEntryRefusal.FEED_STATES_IT]: () => new Error(`The side's ${what} was refused as fed in full, which a correctable fact never is.`),
    });
  }
  return { fact, decision };
}
