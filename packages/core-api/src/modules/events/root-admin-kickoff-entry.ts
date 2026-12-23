/**
 * RootAdminKickoffEntry — a root admin's kickoff for a synced Game whose feed has not sent one, or
 * has sent its day only (#3066, #3281; rules/domain-model-conventions-rules.md §17 *A fed value and
 * an admin's override*). A kickoff is a fill-only fact: the kickoff is written through its owner
 * (`gameKickoffOf`: the Match for Game 1, the Game itself for a later game of a series), with the
 * follow-ups of any Game write (its slot dated again, `SPORT_EVENT_GAMES_CHANGED`), and an
 * `AdminOverride` on the Game records whose it is and why, in the same unit of work. The sync keeps
 * the admin's kickoff where the feed sends none or a day only; the feed's first timed kickoff
 * replaces it and closes the override (`decideAutoWrite`). A kickoff the feed sent with its time is
 * the feed's, and a test event's kickoffs are set in its bracket, so both are refused.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, SportEventRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { AdminOverrideFact, gameKickoffWithPrecisionOf, StartPrecision, takesHandTestData, type FactSource, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { writeAdminGameKickoff, type GameKickoffWriterDeps } from './game-kickoff-writer';
import { SportEventError } from './errors';
import { handEntryStateOf } from './test-data-source';

const KICKOFF = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];

export interface RootAdminKickoffEntryDeps extends GameKickoffWriterDeps {
  sportEvents: Pick<SportEventRepository, 'findHandEntryState'>;
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverride'>;
  entries: Pick<AdminOverrideEntries, 'record' | 'lockFor'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class RootAdminKickoffEntry {
  constructor(private readonly deps: RootAdminKickoffEntryDeps) {}

  /**
   * Sets the Game's kickoff to `kickoff`, a time of day (DATE_TIME), as the admin's fill. Entering
   * another kickoff replaces the standing entry with a new one. 404 EVENT_NOT_FOUND for no such
   * event, 404 GAME_KICKOFF_GAME_NOT_FOUND for a Game not in it; 409 GAME_KICKOFF_TEST_EVENT for a
   * test event no provider feeds; 409 GAME_KICKOFF_FED when the feed sent the Game's kickoff with its time; 409
   * ADMIN_OVERRIDE_SAME_AS_FEED for the kickoff the Game already has. Returns the bracket.
   */
  async enter(sportEventId: string, gameId: string, kickoff: Date, source: Extract<FactSource, { kind: 'ADMIN' }>): Promise<SportEventRoundMatch[]> {
    // A test event no provider feeds keeps its own kickoffs, set in its bracket; on every fed event, a test event loaded as documents too, the entry is an override (#3290).
    if (takesHandTestData(await handEntryStateOf(this.deps.sportEvents, sportEventId), KICKOFF.syncKinds)) {
      throw new SportEventError(`Sport event ${sportEventId} is a test event no provider feeds: set its kickoffs in its bracket.`, 'GAME_KICKOFF_TEST_EVENT', 409);
    }
    // The event's lock first, before the kickoff is read (#3501): the field sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.GAME_KICKOFF], { sportEventId });
    const matches = await this.deps.matches.findBySportEvent(sportEventId);
    const match = matches.find((each) => each.games.some((game) => game.id === gameId));
    const game = match?.games.find((each) => each.id === gameId);
    if (match === undefined || game === undefined) throw new SportEventError(`Sport event ${sportEventId} has no Game ${gameId}.`, 'GAME_KICKOFF_GAME_NOT_FOUND', 404);
    const subject = { fact: AdminOverrideFact.GAME_KICKOFF, subjectId: gameId } as const;
    const entered = { at: kickoff, precision: StartPrecision.DATE_TIME };
    const decision = decideAdminEntry(KICKOFF, await this.deps.overrides.standingOverride(subject), gameKickoffWithPrecisionOf(game, match), entered, null);
    if (decision.refused !== null) {
      throw refusalError(decision.refused, {
        [AdminEntryRefusal.FEED_STATES_IT]: () => new SportEventError(`Game ${gameId}'s kickoff came from its feed with its time.`, 'GAME_KICKOFF_FED', 409),
        [AdminEntryRefusal.SAME_VALUE]: () => new SportEventError(`Game ${gameId} already kicks off then.`, 'ADMIN_OVERRIDE_SAME_AS_FEED', 409),
        [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new SportEventError(`Game ${gameId}'s kickoff entered is the one removing its standing entry writes: remove the entry instead.`, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
      });
    }

    const at = this.deps.now();
    await writeAdminGameKickoff(this.deps, { sportEventId, match, game }, entered, source, at);
    const override = await this.deps.entries.record(lock, subject, decision, source, at);
    this.deps.logger?.info({ sportEventId, gameId, adminOverrideId: override.id, kind: override.kind }, 'A root admin entered a synced Game\'s kickoff; the sync keeps it until the feed sends a timed one');
    return this.deps.matches.findBySportEvent(sportEventId);
  }
}
