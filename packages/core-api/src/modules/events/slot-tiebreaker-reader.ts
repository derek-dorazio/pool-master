/**
 * What an event slot's tiebreaker game is decided on (#2048), joined by id from each owner's own
 * answer (#3975): the event slots with their Games (the events owner), each Season slot's lock, kind
 * and league (the sport catalog), which leagues' feeds send a weekly poll (`LeaguePollSizes`) and
 * the week's stored poll (`WeekPollReader`). One call to each owner however many slots.
 *
 * Don't use for: writing a slot's tiebreaker game, or the game a slot holds now
 * (`SlotTiebreakerRepository`).
 */
import type { SlotTiebreakerChoiceRow, SlotTiebreakerRepository, SlotTiebreakerRuleGame, SlotTiebreakerRuleRow, SportLeagueSeasonRepository, WeekPollReader } from '@poolmaster/shared/db';
import { SlotPollStatus, slotTakesPoll, type SlotKindDefinition } from '@poolmaster/shared/domain';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';

/** One slot of an event with its tiebreaker game and every Game played in it, as a root admin's choice reads it. */
export interface SlotTiebreakerChoice extends SlotTiebreakerChoiceRow {
  /**
   * The Season slot's lock (#3078): once it passes, the slot's tiebreaker game is fixed, as its
   * guesses are, unless that game is cancelled or moved out of the slot.
   */
  locksAt: Date | null;
}

/** One of a slot's Games as the rule reads it. */
export interface SlotTiebreakerGame extends SlotTiebreakerRuleGame {
  /** Whether a side's team is ranked in the slot's stored poll (#2165); false in a slot with no poll. */
  ranked: boolean;
}

/** One slot of an event as the rule reads it, with its lock, its kind and its league. */
export interface SlotTiebreakerRuleSlot extends SlotTiebreakerChoice {
  sportLeagueId: string;
  kindDefinition: SlotKindDefinition;
  games: SlotTiebreakerRuleGame[];
}

/** A slot the rule chooses a game for: with its weekly poll and each Game's place in it. */
export interface SlotTiebreakerState extends SlotTiebreakerRuleSlot {
  /** Whether the slot's games wait on, or are narrowed by, a weekly poll (#2165). */
  pollStatus: SlotPollStatus;
  games: SlotTiebreakerGame[];
}

export interface SlotTiebreakerReaderDeps {
  slots: Pick<SlotTiebreakerRepository, 'findChoice' | 'findChoicesByEvent'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotLockKinds' | 'findSlotLockTimes'>;
  leaguePollSizes: Pick<LeaguePollSizes, 'ofLeagues'>;
  weekPolls: Pick<WeekPollReader, 'findWeekPolls'>;
}

export class SlotTiebreakerReader {
  constructor(private readonly deps: SlotTiebreakerReaderDeps) {}

  /**
   * One slot of the event with its lock and Games; null when the event does not cover it.
   * Called by: `SlotTiebreakerService.chooseTiebreakerGame`.
   * Don't use for: the rule (`withLocks`), or every slot of the event (`findChoices`).
   */
  async findChoice(sportEventId: string, seasonSlotId: string): Promise<SlotTiebreakerChoice | null> {
    const row = await this.deps.slots.findChoice(sportEventId, seasonSlotId);
    return row === null ? null : (await this.withLock([row]))[0] ?? null;
  }

  /**
   * Every slot of the event with its lock and the Games it could be guessed on.
   * Called by: `SlotTiebreakerService.listSlotTiebreakers`.
   * Don't use for: the rule (`withLocks`), or one slot (`findChoice`).
   */
  async findChoices(sportEventId: string): Promise<SlotTiebreakerChoice[]> {
    return this.withLock(await this.deps.slots.findChoicesByEvent(sportEventId));
  }

  private async withLock(rows: readonly SlotTiebreakerChoiceRow[]): Promise<SlotTiebreakerChoice[]> {
    const lockTimes = await this.deps.seasons.findSlotLockTimes(rows.map((row) => row.seasonSlotId));
    return rows.map((row) => ({ ...row, locksAt: stated(lockTimes, row.seasonSlotId) }));
  }

  /**
   * These slots of the rule's with each one's lock, kind and league: which of them have locked, and
   * whose poll there may be. One call however many slots, and none for no slot.
   * Called by: `SlotTiebreakerService`, for the slots whose own game does not already settle that
   * the rule leaves them alone.
   * Don't use for: a slot's poll (`withPolls`), or a root admin's choice (`findChoice`, `findChoices`).
   */
  async withLocks(rows: readonly SlotTiebreakerRuleRow[]): Promise<SlotTiebreakerRuleSlot[]> {
    const factsOf = await this.deps.seasons.findSlotLockKinds(rows.map((row) => row.seasonSlotId));
    return rows.map((row) => {
      const { lockTime, kindDefinition, sportLeagueId } = stated(factsOf, row.seasonSlotId);
      return { ...row, locksAt: lockTime, kindDefinition, sportLeagueId };
    });
  }

  /**
   * The slots with their weeks' polls, and which of their Games a ranked team plays. A slot of a
   * kind that takes no poll costs no call, and neither does having no slot.
   * Called by: `SlotTiebreakerService`, for the slots the rule chooses a game for.
   * Don't use for: whether the rule runs for a slot at all, which no poll decides (`withLocks`).
   */
  async withPolls(slots: readonly SlotTiebreakerRuleSlot[]): Promise<SlotTiebreakerState[]> {
    const sizes = await this.pollSizesOf([...new Set(slots.filter((slot) => slot.kindDefinition.takesPoll).map((slot) => slot.sportLeagueId))]);
    const polled = new Set(slots.filter((slot) => slotTakesPoll(slot.kindDefinition, sizes.get(slot.sportLeagueId) ?? null)).map((slot) => slot.seasonSlotId));
    const polls = await this.deps.weekPolls.findWeekPolls([...polled]);
    return slots.map((slot) => {
      const poll = polls.get(slot.seasonSlotId);
      const ranked = new Set(poll?.map((rank) => rank.participantId));
      const awaited = poll === undefined ? SlotPollStatus.AWAITED : SlotPollStatus.SET;
      return {
        ...slot,
        pollStatus: polled.has(slot.seasonSlotId) ? awaited : SlotPollStatus.NOT_POLLED,
        games: slot.games.map((game) => ({ ...game, ranked: game.participantIds.some((id) => ranked.has(id)) })),
      };
    });
  }

  private async pollSizesOf(sportLeagueIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    return sportLeagueIds.length === 0 ? new Map() : this.deps.leaguePollSizes.ofLeagues(sportLeagueIds);
  }
}

/** The Season slot's facts, which every event slot has: its row names a Season slot that exists. */
function stated<Facts>(factsOf: ReadonlyMap<string, Facts>, seasonSlotId: string): Facts {
  const facts = factsOf.get(seasonSlotId);
  if (facts === undefined) throw new Error(`Season slot ${seasonSlotId} of an event slot was not found.`);
  return facts;
}
