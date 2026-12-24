/**
 * RoundCallOffEntry — a root admin calls off one round of an event (#3700, shape ruled on #3679):
 * the round the feed states no more of, which a count of rounds cannot name. The admin names the
 * round; the event's scoring family resolves it to its Games and writes through the one owner its
 * feed's own call-off uses (`RoundCallOffOwner`), so contest scoring and the event's standing leave
 * the round out (`isRoundCalledOff`) and the next events sync counts it called off
 * (`isRoundOfMatchesCalledOff`). A family whose feed path has no called-off round declares none and
 * is refused with ROUND_CALL_OFF_NOT_SUPPORTED; nothing here names a family.
 *
 * The status of each Game is a correctable fact (rules/domain-model-conventions-rules.md §17 *A fed
 * value and an admin's override*): on a synced event each Game the call-off cancels gets its own
 * GAME_STATUS override, opened together for the request with its one note, in the same unit of work
 * as the write. The feed stating the same closes each, as any correction; Remove puts the Game back
 * as the feed holds it. A test event no provider feeds takes the call-off as its own write.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, ContestRepository, SportEventRepository, SportEventRoundRepository } from '@poolmaster/shared/db';
import { AdminEntryReach, AdminOverrideFact, ContestStatus, MATCH_INITIAL_STATUS, MatchStatus, type RoundCallOffRefusalCode } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, type AdminEntryDecision, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { RoundCalledOffEntryConsequence } from '../admin-overrides/admin-entry-consequence';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import type { RoundCallOffGame, RoundCallOffOwner, RoundCallOffOwners, RoundCallOffRefusal } from '../scoring-families/round-call-off';
import { SportEventError } from './errors';
import { handEntryNeedsNote, handFactSourceOf } from './test-data-source';

const GAME_STATUS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS];

/** Contests on the event that a call-off still moves: every status but COMPLETED. */
const UNENDED_CONTEST_STATUSES = [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE] as const;

/** What the event's round would be called off as, read before any write: the screen offers the call-off only where `refusal` is null. */
export interface RoundCallOffRead {
  roundNumber: number;
  /** Why the call-off would be refused, the code the write refuses with; null when it can be made. */
  refusal: RoundCallOffRefusalCode | null;
  /** Whether the call-off must carry a note: on every event but a test event no provider feeds. */
  noteRequired: boolean;
  /** What it reaches; with a refusal, what the round holds now (no Game counted). */
  consequence: RoundCalledOffEntryConsequence;
}

export interface RoundCallOffEntryDeps {
  sportEvents: Pick<SportEventRepository, 'findById' | 'findHandEntryState'>;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
  /** Each scoring family's owner of a round's call-off, or null where it has none (the composition root's map). */
  owners: RoundCallOffOwners;
  contests: Pick<ContestRepository, 'countOnEvent'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOf'>;
  entries: Pick<AdminOverrideEntries, 'recordMany' | 'lockFor'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** The call-off's decision for one Game of the round: whose the entry is, against what the Game holds. */
interface GameDecision {
  game: RoundCallOffGame;
  decision: AdminEntryDecision;
}

export class RoundCallOffEntry {
  constructor(private readonly deps: RoundCallOffEntryDeps) {}

  /**
   * What calling the round off would do, or why it would be refused, with no write. 404
   * EVENT_NOT_FOUND; 404 ROUND_NOT_FOUND; and the event-level refusals of the family's owner.
   */
  async read(sportEventId: string, roundNumber: number): Promise<RoundCallOffRead> {
    const owner = await this.ownerOf(sportEventId, roundNumber);
    const noteRequired = await handEntryNeedsNote(this.deps.sportEvents, sportEventId, [AdminOverrideFact.GAME_STATUS]);
    if (owner === null) return this.readOf(sportEventId, roundNumber, NOT_SUPPORTED.code, noteRequired, 0);
    const plan = await owner.roundToCallOff(sportEventId, roundNumber);
    if (plan.games === null) return this.readOf(sportEventId, roundNumber, plan.refusal.code, noteRequired, 0);
    const toCancel = plan.games.filter((game) => game.status !== MatchStatus.CANCELLED);
    if (toCancel.length === 0) return this.readOf(sportEventId, roundNumber, 'ADMIN_OVERRIDE_SAME_AS_FEED', noteRequired, 0);
    if (noteRequired) {
      const refused = firstRefusal(await this.decisionsOf(toCancel));
      if (refused !== null) return this.readOf(sportEventId, roundNumber, refused.code, noteRequired, 0);
    }
    return this.readOf(sportEventId, roundNumber, null, noteRequired, toCancel.length);
  }

  /**
   * Calls the round off as `read` offers it. 404 EVENT_NOT_FOUND; 404 ROUND_NOT_FOUND; 422 ROUND_CALL_OFF_NOT_SUPPORTED
   * for an event whose scoring family has no called-off round; 422 ADMIN_OVERRIDE_NOTE_REQUIRED on
   * a synced event with no note; the family owner's refusals (422 ROUND_HOLDS_NO_GAMES, 422
   * MATCH_IN_BRACKET, 422 ROUND_CALL_OFF_NOT_SUPPORTED for a round of series, 409 MATCH_ALREADY_PLAYED); 409
   * ADMIN_OVERRIDE_SAME_AS_FEED for a round already called off; 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE
   * where a Game's standing correction is the call-off its removal writes. Answers what it reached,
   * counted before the write.
   */
  async callOff(sportEventId: string, roundNumber: number, admin: { userId: string; note: string | null }): Promise<RoundCalledOffEntryConsequence> {
    const owner = await this.ownerOf(sportEventId, roundNumber);
    if (owner === null) throw refusedWith(NOT_SUPPORTED);
    const source = await handFactSourceOf(this.deps.sportEvents, sportEventId, [AdminOverrideFact.GAME_STATUS], admin, 'A round called off on a synced event needs a note saying why.');
    if (source.kind === 'TEST_DATA') {
      const toCancel = await this.requireToCancel(owner, sportEventId, roundNumber);
      const entry = await this.consequenceOf(sportEventId, toCancel.length);
      await owner.callOffRound(sportEventId, roundNumber, source, this.deps.now());
      return entry;
    }

    // The event's lock first, before the round is read (#3501): the score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.GAME_STATUS], { sportEventId });
    const toCancel = await this.requireToCancel(owner, sportEventId, roundNumber);
    const decisions = await this.decisionsOf(toCancel);
    const refused = firstRefusal(decisions);
    if (refused !== null) throw refusedWith(refused);
    const entry = await this.consequenceOf(sportEventId, toCancel.length);
    const at = this.deps.now();
    const { gameIds } = await owner.callOffRound(sportEventId, roundNumber, source, at);
    const decisionOf = new Map(decisions.flatMap(({ game, decision }) => (game.gameId === null || decision.refused !== null ? [] : [[game.gameId, decision] as const])));
    // A Game the call-off created had nothing before it: the entry over its initial status.
    const created = decideAdminEntry(GAME_STATUS, null, MATCH_INITIAL_STATUS, MatchStatus.CANCELLED, MATCH_INITIAL_STATUS);
    await this.deps.entries.recordMany(lock, gameIds.map((gameId) => {
      const decision = decisionOf.get(gameId) ?? created;
      if (decision.refused !== null) throw new Error(`Game ${gameId}'s call-off was refused after the round's refusals were checked.`);
      return { subject: { fact: AdminOverrideFact.GAME_STATUS, subjectId: gameId }, decision };
    }), source, at);
    this.deps.logger?.info({ sportEventId, roundNumber, games: gameIds.length }, 'A root admin called off a synced event\'s round; the feed leaves its Games to the admin');
    return entry;
  }

  /** The event's family's owner; null where the family declares none. 404 EVENT_NOT_FOUND; 404 ROUND_NOT_FOUND for a round the event does not have. */
  private async ownerOf(sportEventId: string, roundNumber: number): Promise<RoundCallOffOwner | null> {
    const [event, rounds] = await Promise.all([this.deps.sportEvents.findById(sportEventId), this.deps.rounds.findBySportEvent(sportEventId)]);
    if (event === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    if (!rounds.some((round) => round.roundNumber === roundNumber)) throw new SportEventError(`Sport event ${sportEventId} has no round ${String(roundNumber)}.`, 'ROUND_NOT_FOUND', 404);
    return this.deps.owners[event.scoringFamily];
  }

  /** The round's Games not yet cancelled, refusing as the owner does, and a round already called off. */
  private async requireToCancel(owner: RoundCallOffOwner, sportEventId: string, roundNumber: number): Promise<readonly RoundCallOffGame[]> {
    const plan = await owner.roundToCallOff(sportEventId, roundNumber);
    if (plan.games === null) throw refusedWith(plan.refusal);
    const toCancel = plan.games.filter((game) => game.status !== MatchStatus.CANCELLED);
    if (toCancel.length === 0) throw refusedWith({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', status: 409, message: `Round ${String(roundNumber)} is already called off.` });
    return toCancel;
  }

  /** Each Game's entry against its standing override and status, read in one statement. */
  private async decisionsOf(games: readonly RoundCallOffGame[]): Promise<GameDecision[]> {
    const ids = games.flatMap((game) => (game.gameId === null ? [] : [game.gameId]));
    const standing = new Map((await this.deps.overrides.standingOverridesOf(ids.map((subjectId) => ({ fact: AdminOverrideFact.GAME_STATUS, subjectId }))))
      .map((override) => [override.subjectId, override]));
    return games.map((game) => ({
      game,
      decision: decideAdminEntry(GAME_STATUS, game.gameId === null ? null : standing.get(game.gameId) ?? null, game.status, MatchStatus.CANCELLED, MATCH_INITIAL_STATUS),
    }));
  }

  private async consequenceOf(sportEventId: string, gameCount: number): Promise<RoundCalledOffEntryConsequence> {
    return { reach: AdminEntryReach.ROUND_CALLED_OFF, gameCount, contests: await this.deps.contests.countOnEvent(sportEventId, UNENDED_CONTEST_STATUSES) };
  }

  private async readOf(sportEventId: string, roundNumber: number, refusal: RoundCallOffRefusalCode | null, noteRequired: boolean, gameCount: number): Promise<RoundCallOffRead> {
    return { roundNumber, refusal, noteRequired, consequence: await this.consequenceOf(sportEventId, gameCount) };
  }
}

const NOT_SUPPORTED: RoundCallOffRefusal = { code: 'ROUND_CALL_OFF_NOT_SUPPORTED', status: 422, message: 'This event\'s kind of scoring has no called-off round, so none of its rounds can be called off.' };

/** The first Game whose entry is refused, as the call-off's refusal. A Game already cancelled is left out before deciding. */
function firstRefusal(decisions: readonly GameDecision[]): RoundCallOffRefusal | null {
  const refused = decisions.find(({ decision }) => decision.refused !== null)?.decision.refused ?? null;
  switch (refused) {
    case null:
      return null;
    case AdminEntryRefusal.REMOVE_TO_RESTORE:
      return { code: 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', status: 409, message: 'A Game of the round holds a correction whose removal calls it off: remove the correction instead.' };
    case AdminEntryRefusal.SAME_VALUE:
    case AdminEntryRefusal.FEED_STATES_IT:
      // A Game already cancelled is not decided, and a Game's status may always be corrected.
      throw new Error(`A round's call-off was refused as ${refused}, which a Game not yet cancelled never is.`);
  }
}

function refusedWith(refusal: RoundCallOffRefusal): SportEventError {
  return new SportEventError(refusal.message, refusal.code, refusal.status);
}
