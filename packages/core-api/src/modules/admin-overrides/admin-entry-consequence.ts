/**
 * What a root admin's entry of a result does (#3284, in #3346's shape): the one step every entry
 * route of a result takes, so each answers the same way. The entry is refused where its change
 * would reach only contests of a championship year their league closed, as Remove and Put back
 * are (`AdminOverrideActions`, ADMIN_OVERRIDE_YEAR_CLOSED). Otherwise the answer names the
 * automatic Re-settle the change is followed by and the one it left queued, as an action's does.
 *
 * Which slot a change leaves settled behind is the writer's own rule (`settledSlotsOf`, 18.B); the
 * entry asks it under its lock, before it writes, and reads the queued Re-settle after.
 */
import type { SlotStatusState, SportEventRepository } from '@poolmaster/shared/db';
import { AdminEntryReach, ProviderSyncFindingKind, SportEventStatus, type AutomaticResettle, type ContestReach, type QueuedResettle } from '@poolmaster/shared/domain';
import type { SlotResettleService } from '../events/slot-resettle-service';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { settledSlotsOf, type ResultChange, type SettledSlotCorrectionsDeps, type SettledSlotsAsked } from '../scoring-families/settled-slot-corrections';
import { AdminOverrideError } from './admin-override-actions';

/** What stating a Season's schedule complete does (#2644): what the screen words. */
export interface SeasonScheduleCompleteConsequence {
  /** The open all-slots cups of the Season, in every league: each then waits only on its slots and contests. */
  openCupCount: number;
  /** The Season's real slots not finished (neither completed nor cancelled) yet. */
  unfinishedSlotCount: number;
}

/** A result's entry (a side's line, a golfer's round): the automatic Re-settle of the settled slot it changes. */
export interface SettledResultEntryConsequence {
  reach: typeof AdminEntryReach.SETTLED_RESULT;
  /** The automatic Re-settle the change is followed by; null where it reaches no settled contest. */
  automaticResettle: AutomaticResettle | null;
  /** The slot's queued Re-settle the change left waiting, and when it is due; null where none is. */
  resettleQueued: QueuedResettle | null;
}

/** A Season's stated schedule (#2644): the cups it lets go. */
export interface SeasonScheduleEntryConsequence extends SeasonScheduleCompleteConsequence {
  reach: typeof AdminEntryReach.SEASON_SCHEDULE;
}

/**
 * A cancelled game (#3284): what calling it off reaches, counted before the write. A pick on it
 * counts for nothing and stands again if the game is put back; a squares contest on it ends Final
 * with no scores and stays ended.
 */
export interface GameCancelledEntryConsequence {
  reach: typeof AdminEntryReach.GAME_CANCELLED;
  /** The contests with a standing pick on the game. */
  pickContestCount: number;
  /** The standing picks on the game, in every contest. */
  pickCount: number;
  /** The squares contests played on the game, not yet ended: each ends Final with no scores. */
  squaresContestCount: number;
}

/**
 * A round called off (#3700): what the call-off reaches, counted before the write. Each Game of the
 * round not yet cancelled is cancelled, and every contest on the event not yet ended scores without
 * the round, as when the feed calls it off; Remove puts the round back as the feed holds it.
 */
export interface RoundCalledOffEntryConsequence {
  reach: typeof AdminEntryReach.ROUND_CALLED_OFF;
  /** The Games of the round the call-off cancels, any it creates included. */
  gameCount: number;
  /** The contests on the event not yet ended, and their leagues: each scores without the round. */
  contests: ContestReach;
}

/**
 * What an entry did beyond its values: the one answer of every entry route (#3284 F4), a union on
 * what the entry reaches, so each route answers only what its fact can do. A result's entry is
 * worked out by `AdminEntryConsequences`; a Season's by its schedule's owner; a cancelled game's by
 * the Game status entry.
 */
export type AdminEntryConsequence = SettledResultEntryConsequence | SeasonScheduleEntryConsequence | GameCancelledEntryConsequence | RoundCalledOffEntryConsequence;

export interface AdminEntryConsequencesDeps extends Pick<SettledSlotCorrectionsDeps, 'slots' | 'contests'> {
  resettles: Pick<SlotResettleService, 'automaticResettleOf' | 'queuedResettleOf'>;
  /** The event a result was entered on: whether it is completed, and its league (#3798). */
  events: Pick<SportEventRepository, 'findById'>;
  /** Where the event's feed correction past its window is resolved once the admin has entered a result (#3798). */
  findings: Pick<ProviderSyncFindingService, 'resolveOfEvent' | 'resolveOfEventAndMatch'>;
}

/** An entry's change asked before its write: the automatic Re-settle it will be followed by. */
export interface PreparedAdminEntry {
  readonly automaticResettle: AutomaticResettle | null;
  /**
   * The change's settled slots as read here, which the entry hands its writer so the write raises
   * by them with no second read (#3731); null for an entry of several changes.
   */
  readonly settled: SettledSlotsAsked | null;
}

export class AdminEntryConsequences {
  constructor(private readonly deps: AdminEntryConsequencesDeps) {}

  /**
   * Before the entry writes, under its lock: the settled slot its change leaves behind, by the
   * writers' one rule, and the automatic Re-settle that follows. 409 ADMIN_OVERRIDE_YEAR_CLOSED
   * where every contest that slot reaches is in a championship year its league closed: the value
   * is no longer changed there, by an entry as by an action. Reads nothing more when the change
   * reaches no settled slot. `changes` are one Game's or one round's, so they share one slot.
   * What it read rides the answer (`settled`), for the entry's writer.
   */
  async beforeWrite(changes: readonly ResultChange[]): Promise<PreparedAdminEntry> {
    const settledByChange = await settledSlotsOf(this.deps, changes);
    const [only] = changes;
    const settled: SettledSlotsAsked | null = changes.length !== 1 || only === undefined ? null : {
      sportEventId: only.sportEventId,
      seasonSlotIds: [...only.seasonSlotIds],
      gameIds: only.changedGames.map((game) => game.id),
      settled: settledByChange.flat(),
    };
    const [settledSlot] = uniqueSlots(settledByChange.flat());
    if (settledSlot === undefined) return { automaticResettle: null, settled };
    const { automaticResettle, yearClosed } = await this.deps.resettles.automaticResettleOf(settledSlot);
    if (yearClosed) {
      throw new AdminOverrideError(`The result is in a settled slot whose contests are all in a championship year their league closed: its value is no longer changed.`, 'ADMIN_OVERRIDE_YEAR_CLOSED', 409);
    }
    return { automaticResettle, settled };
  }

  /**
   * After a root admin's entry of a result on a synced event (a side's line, a Game's status, a
   * golfer's round, a runner's place): the event's open FEED_RESULT_NOT_APPLIED resolves (#3798,
   * #3833). The finding asks the admin to decide on a fed result the write did not take; the entry
   * is that decision, so no later batch of the feed is waited for. An entry on a match's Game
   * (`sportEventRoundMatchId`) resolves the event's whole-batch one and that match's, and leaves
   * another match's open; one with no match (a round, a place) resolves the event's, which is raised
   * only past the window, so only on a completed event. A later refused batch that still differs
   * raises it again. Reads the event the entry already read (one request's memo), and writes at most
   * one statement, in the entry's unit.
   */
  async resolveFeedCorrection(sportEventId: string, sportEventRoundMatchId: string | null): Promise<void> {
    const event = await this.deps.events.findById(sportEventId);
    if (event === null) return;
    const at = { kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportLeagueId: event.sportLeagueId, sportEventId };
    if (sportEventRoundMatchId !== null) await this.deps.findings.resolveOfEventAndMatch({ ...at, sportEventRoundMatchId });
    // An event with no match holds only the whole-batch row, raised past the window (#3798).
    else if (event.status === SportEventStatus.COMPLETED) await this.deps.findings.resolveOfEvent(at);
  }

  /** After the entry wrote: what it did, with the Re-settle its write left queued. */
  async afterWrite({ automaticResettle }: PreparedAdminEntry): Promise<SettledResultEntryConsequence> {
    const resettleQueued = automaticResettle === null ? null : await this.deps.resettles.queuedResettleOf(automaticResettle.seasonSlotId);
    return { reach: AdminEntryReach.SETTLED_RESULT, automaticResettle, resettleQueued };
  }
}

/** Each slot once, in the order found. */
function uniqueSlots(slots: readonly SlotStatusState[]): SlotStatusState[] {
  return slots.filter((slot, index) => slots.findIndex((each) => each.seasonSlotId === slot.seasonSlotId) === index);
}
