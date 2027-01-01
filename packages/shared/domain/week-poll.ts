/**
 * A week's poll as the events sync reads and writes it (#2165): which of a Season's weeks it asks
 * its provider for a poll, which of those count as missing one, and which ranks of a published poll
 * are stored. The adapters only answer; every "should we ask" decision is here, in the sync core.
 * A poll is written once, whole, and fixes the week's ranked slate for good (`rankedSlate`).
 */
import { SeasonSlotStatus, SlotKind } from '@poolmaster/contract';
import { isPollOverdue } from './ranked-slate';
import type { ProviderPlace, SyncSeasonSlot } from './slot-matching';

/**
 * Whether a Season slot takes a weekly poll: a week of a league whose provider league's poll ranks
 * teams (`ProviderLeague.pollRankCount`). The one rule, read by the sync's ask and the tiebreaker
 * game's wait alike.
 */
export function slotTakesPoll(slotKind: SlotKind, pollRankCount: number | null): boolean {
  return kindTakesPoll(slotKind) && pollRankCount !== null;
}

/**
 * Whether slots of this kind take a poll in a league whose feed sends one: the half of
 * `slotTakesPoll` a slot answers alone, so a caller asks for no other slot's league's poll size.
 */
export function kindTakesPoll(slotKind: SlotKind): boolean {
  return slotKind === SlotKind.WEEK;
}

/** A week the sync asks its provider for a poll: its Season slot, its event and the place the provider names it by. */
export interface WeekPollAsk {
  seasonSlotId: string;
  /** The week's event; null while none is made, as on the run that makes it. */
  sportEventId: string | null;
  place: ProviderPlace;
  /** The week's Season slot's start, the order weeks are asked in. */
  startsAt: Date | null;
  /** The week's first game's start, from its placed Games; null while the week has no event or none is placed. */
  firstGameStart: Date | null;
  /**
   * Its poll stands as a root admin's fill (#3898): asked so the feed's poll closes the fill where
   * it agrees and warns where it differs, never written, and never missing.
   */
  filled: boolean;
}

/** What the sync does about a Season's weeks' polls this run. */
export interface WeekPollPlan {
  /** The weeks to ask the provider for a poll: once each, however many places name them. */
  ask: WeekPollAsk[];
  /** Every week Season slot that takes a poll and is not waiting for one: its POLL_MISSING finding, if any, resolves. */
  notWaitingSeasonSlotIds: string[];
}

/**
 * The weeks of a Season the events sync asks a poll for: those that take one (`slotTakesPoll`),
 * are still SCHEDULED and hold no stored poll (`polledSeasonSlotIds`), by the place the league's
 * provider names them by. A poll is stored by its week's Season slot, so a week is asked before its
 * event is made or its games are placed: a provider that syncs only when a document loads gives a
 * week's poll on the one run that makes its event (#2165). Its poll counts as missing only once its
 * games are placed (`firstGameStart`). A week whose poll stands as a root admin's fill
 * (`filledSeasonSlotIds`, #3898) is asked too while SCHEDULED, so the feed's poll can close or flag
 * the fill, but is not waiting. Any other week that takes a poll is not waiting: it has its poll, or
 * it has started or been cancelled.
 */
export function weekPollPlan(
  slots: ReadonlyArray<Pick<SyncSeasonSlot, 'seasonSlotId' | 'slotKind' | 'status' | 'sportEventId' | 'datedByGames' | 'providerPlace' | 'startsAt'>>,
  polledSeasonSlotIds: ReadonlySet<string>,
  pollRankCount: number | null,
  filledSeasonSlotIds: ReadonlySet<string>,
): WeekPollPlan {
  const ask: WeekPollAsk[] = [];
  const notWaiting = new Set<string>();
  const asked = new Set<string>();
  for (const slot of slots) {
    if (!slotTakesPoll(slot.slotKind, pollRankCount)) continue;
    const filled = filledSeasonSlotIds.has(slot.seasonSlotId);
    if (slot.status !== SeasonSlotStatus.SCHEDULED || (polledSeasonSlotIds.has(slot.seasonSlotId) && !filled)) {
      notWaiting.add(slot.seasonSlotId);
      continue;
    }
    if (filled) notWaiting.add(slot.seasonSlotId);
    if (slot.providerPlace === null || asked.has(slot.seasonSlotId)) continue;
    asked.add(slot.seasonSlotId);
    const firstGameStart = slot.sportEventId !== null && slot.datedByGames ? slot.startsAt : null;
    ask.push({ seasonSlotId: slot.seasonSlotId, sportEventId: slot.sportEventId, place: slot.providerPlace, startsAt: slot.startsAt, firstGameStart, filled });
  }
  // Polls are published week by week, so the weeks are asked in start order (`WeekPollSync.read`).
  ask.sort((left, right) => (left.startsAt?.getTime() ?? Number.POSITIVE_INFINITY) - (right.startsAt?.getTime() ?? Number.POSITIVE_INFINITY));
  return { ask, notWaitingSeasonSlotIds: [...notWaiting] };
}

/** The asked weeks still with no poll after this run whose poll counts as missing (`isPollOverdue`): each raises POLL_MISSING. */
export function weeksMissingPoll(stillWaiting: readonly WeekPollAsk[], now: Date): WeekPollAsk[] {
  // A filled week has its poll (#3898): it is asked for the feed's, never missing one.
  return stillWaiting.filter((week) => !week.filled && isPollOverdue(week.firstGameStart, now));
}

/** A team's rank in a published poll, by the feed's own id for the team. */
export interface FedPollRank {
  externalId: string;
  rank: number;
}

/**
 * The ranks of a published poll that are stored: those within the league's poll size
 * (`pollRankCount`), so a feed that lists teams past it (others receiving votes) stores only the
 * ranked ones. A poll with none is no poll.
 */
export function pollRanksToStore(ranks: readonly FedPollRank[], pollRankCount: number): FedPollRank[] {
  return ranks.filter((rank) => rank.rank >= 1 && rank.rank <= pollRankCount);
}

/**
 * A provider's answer for one week it was asked a poll for, by the place it names the week by: the
 * poll as published, or none published for that week yet. A read that failed is neither: the
 * provider's read throws, and the sync fails as for any failed read, so a refused request never
 * looks like a quiet week.
 */
export type ProviderWeekPoll =
  | { place: ProviderPlace; published: true; ranks: FedPollRank[] }
  | { place: ProviderPlace; published: false };

/** The most teams a league's weekly poll may be said to rank (#2165). */
export const POLL_RANK_COUNT_MAX = 100;
