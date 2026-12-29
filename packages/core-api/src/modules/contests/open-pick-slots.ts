/**
 * The covered slot each of the viewer's entries is asked for picks on now, for the list of their
 * own entries (#2641, #4148): the first whose picks that entry can change by the one rule the pick
 * saves refuse by (`slotPicksRefusal`, #4110), so the list never sends a member to a slot the save
 * would refuse. For every live contest picked slot by slot together, in the same statements however
 * many.
 */
import {
  ContestEntryStatus,
  contestEntrySlotStatus,
  ContestStatus,
  ContestType,
  entrySlotScope,
  isPredictionContestType,
  isSportEventStatusFinished,
  picksSlotBySlot,
  PickWindowScope,
  survivorLivesOf,
  type ContestCoveredSlot,
  type ContestEntry,
  type ContestRoundCoverage,
  type ContestWithDraw,
  type SportEvent,
} from '@poolmaster/shared/domain';
import type { ContestConfigurationRepository, ContestEntryRoundMatchPredictionRepository } from '@poolmaster/shared/db';
import type { EventGamesReads } from '../events/event-games-reader';
import { contestPickedGames, getPredictionEngine } from '../selections/prediction-engines/registry';
import type { PredictionEngine } from '../selections/prediction-engines/prediction-engine';
import { contestCutoff, lockedOnlyPick, PickWindow, slotPicksRefusal, slotPickWindow, slotWindowNeedsMatchups, type EventTiming, type SlotPicksEntry } from './entry-window';
import { slotsTakingPicks, type SlotsTakingPicksDeps } from './slots-taking-picks';
import { survivorRunWithNoWeekSubmitted } from './survivor-standings';

export interface OpenPickSlotsDeps extends SlotsTakingPicksDeps {
  configurations: Pick<ContestConfigurationRepository, 'findRulesByContests' | 'findTiebreakersByContests'>;
  eventGames: Pick<EventGamesReads, 'slotsStillToLock' | 'slotSchedules' | 'slotsWithMatchupsKnown' | 'matchSchedules'>;
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findPicksInSeasonSlots'>;
}

/** A live contest picked slot by slot, and the viewer's entries in it. */
export interface OpenPickSlotsAsked {
  contest: ContestWithDraw;
  entries: readonly Pick<ContestEntry, 'id' | 'slots'>[];
}

type Entry = OpenPickSlotsAsked['entries'][number];

/** A covered slot worth asking an entry's picks for: its matchups are known, or it has begun to lock, and its event is not finished. */
interface AskedSlot {
  slot: ContestCoveredSlot;
  sportEventId: string;
  window: EventTiming;
  coverage: ContestRoundCoverage;
  /** Its first lock has passed, so an entry's one pick there may have locked. */
  underWay: boolean;
}

interface AskedContest extends OpenPickSlotsAsked {
  engine: PredictionEngine;
  slots: AskedSlot[];
}

const isSubmittedOn = (entry: Entry, slot: ContestCoveredSlot) => contestEntrySlotStatus(entry, slot.contestSeasonSlotId) === ContestEntryStatus.SUBMITTED;

/**
 * The covered slot each entry is asked for picks on now, by entry id: the first of its contest's
 * covered slots whose picks it can change (`slotPicksRefusal`), of those whose matchups are known
 * or that have begun to lock. An entry with none is left out, as is every entry of a contest that
 * is not live or not picked slot by slot. Two entries of one team can differ: once a week's first
 * game locks, one submitted for it can still change its later games' picks and one left in draft
 * cannot. `eventsById` holds the contests' events, and `isOut` whether the entry's kept board has
 * it out, the run the board is built from (`survivorRunOf`).
 *
 * One read of which of the slots still to lock have their matchups known, and one of which of the
 * slots an entry could pick have a game still to lock (`slotsTakingPicks`): a week can be
 * postponed whole before its first lock. While a slot is under way: what `slotsTakingPicks` reads
 * of a ranked one, and for a contest that takes one pick a slot, the entries' picks there and
 * their games. And for a survivor entry that has submitted no week once one has locked, which no
 * board ranks, its contest's rules.
 *
 * Don't use for: whether an entry's own page can change a slot's picks (`entrySlotRefusals`).
 */
export async function openPickSlots(
  deps: OpenPickSlotsDeps,
  asked: readonly OpenPickSlotsAsked[],
  eventsById: ReadonlyMap<string, SportEvent>,
  isOut: (entryId: string) => boolean,
  now: Date,
): Promise<ReadonlyMap<string, ContestCoveredSlot>> {
  const contests = await askedContests(deps, asked, eventsById, now);
  const isEntryOut = await entriesOut(deps, contests, eventsById, isOut, now);
  const opensFor = ({ contest }: AskedContest, entry: Entry, { slot, window }: AskedSlot, gameToLock: boolean, onlyPickLocked: boolean): boolean => {
    const standing: SlotPicksEntry = { own: true, submitted: isSubmittedOn(entry, slot), out: isEntryOut(entry.id), onlyPickLocked };
    return slotPicksRefusal(contest, window, { pickWindow: PickWindow.UNTIL_MATCH_START, gameToLock }, standing, now) === null;
  };

  // Asked as if a game is still to lock: a slot closed to every entry for another reason needs no read.
  const candidates = contests.map((each) => ({ ...each, slots: each.slots.filter((slot) => each.entries.some((entry) => opensFor(each, entry, slot, true, false))) }))
    .filter((each) => each.slots.length > 0);
  const toLock = await slotsTakingPicks(deps, candidates.map(({ contest, slots }) => ({ contest, slots: slots.map(({ slot, sportEventId }) => ({ sportEventId, seasonSlotId: slot.seasonSlotId })) })), now);
  const taking = candidates.map((each) => ({ ...each, slots: each.slots.filter(({ slot }) => toLock.get(each.contest.id)?.has(slot.seasonSlotId) === true) }));
  const holdsLockedPick = await onlyPicksLocked(deps, taking.map((each) => ({ ...each, slots: each.slots.filter((slot) => slot.underWay) })), now);

  return new Map(taking.flatMap((each) => each.entries.flatMap((entry) => {
    const open = each.slots.find((slot) => opensFor(each, entry, slot, true, holdsLockedPick(entry.id, slot.slot.contestSeasonSlotId)));
    return open === undefined ? [] : [[entry.id, open.slot] as const];
  })));
}

/** The live contests picked slot by slot, each with the slots worth asking for, from one read of which matchups are known. */
async function askedContests(deps: OpenPickSlotsDeps, asked: readonly OpenPickSlotsAsked[], eventsById: ReadonlyMap<string, SportEvent>, now: Date): Promise<AskedContest[]> {
  const weekly = asked.flatMap(({ contest, entries }) => {
    if (contest.status !== ContestStatus.ACTIVE || !picksSlotBySlot(contest) || !isPredictionContestType(contest.contestType)) return [];
    // A contest picked slot by slot is never squares, so its cutoff needs no rules and no Game's lock.
    const slots = contest.coveredSlots.flatMap((slot) => {
      const sportEvent = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
      return sportEvent === undefined || isSportEventStatusFinished(sportEvent.status) ? [] : [{ slot, sportEvent }];
    });
    return [{ contest, entries, engine: getPredictionEngine(contest.contestType), cutoff: contestCutoff(undefined, contest), slots }];
  });
  const waiting = weekly.flatMap(({ contest, cutoff, slots }) => slots
    .filter(({ slot, sportEvent }) => slotWindowNeedsMatchups(contest, cutoff, slot, sportEvent, [], now, PickWindowScope.SLOT)));
  const known = waiting.length === 0 ? new Set<string>()
    : await deps.eventGames.slotsWithMatchupsKnown([...new Set(waiting.map(({ sportEvent }) => sportEvent.id))], [...new Set(waiting.map(({ slot }) => slot.seasonSlotId))]);
  return weekly.map(({ contest, entries, engine, cutoff, slots }) => ({
    contest,
    entries,
    engine,
    slots: slots.flatMap(({ slot, sportEvent }): AskedSlot[] => {
      const window = slotPickWindow(contest, cutoff, slot, sportEvent, known, [], now, PickWindowScope.SLOT);
      const scope = entrySlotScope(contest, slot.contestSeasonSlotId);
      return scope === null || !(window.isOpen || window.hasClosed) ? []
        : [{ slot, sportEventId: sportEvent.id, window: { status: sportEvent.status, startDate: window.closesAt }, coverage: scope.coverage, underWay: window.hasClosed }];
    }),
  }));
}

/**
 * Which entries have gone out: as their kept board has them, and for one that has submitted no week
 * once one has locked, which no board ranks, by the same run over the weeks it missed.
 */
async function entriesOut(
  deps: OpenPickSlotsDeps,
  contests: readonly AskedContest[],
  eventsById: ReadonlyMap<string, SportEvent>,
  isOut: (entryId: string) => boolean,
  now: Date,
): Promise<(entryId: string) => boolean> {
  const unranked = contests
    .filter(({ contest, engine }) => engine.readsEarlierWeeks && contest.coveredSlots.some((slot) => slot.locksAt !== null && slot.locksAt <= now))
    .map(({ contest, entries }) => ({ contest, entries: entries.filter((entry) => !contest.coveredSlots.some((slot) => isSubmittedOn(entry, slot))) }))
    .filter(({ entries }) => entries.length > 0);
  if (unranked.length === 0) return isOut;
  const rules = await deps.configurations.findRulesByContests(unranked.map(({ contest }) => contest.id));
  const missedOut = new Set(unranked.flatMap(({ contest, entries }) => {
    const ofContest = rules.get(contest.id);
    if (ofContest?.contestType !== ContestType.SURVIVOR) throw new Error(`Survivor contest ${contest.id} has no survivor rules.`);
    return entries.filter((entry) => survivorRunWithNoWeekSubmitted(entry, contest, eventsById, survivorLivesOf(ofContest), now).eliminatedAt !== null).map((entry) => entry.id);
  }));
  return (entryId) => isOut(entryId) || missedOut.has(entryId);
}

/**
 * Whether an entry's one pick of a slot is on a game that has locked (`lockedOnlyPick`), for the
 * slots under way of contests that take one pick a slot; false for any other. Two statements, the
 * entries' picks in those slots and the picked games, and none when there is no such slot.
 */
async function onlyPicksLocked(deps: OpenPickSlotsDeps, contests: readonly AskedContest[], now: Date): Promise<(entryId: string, contestSeasonSlotId: string) => boolean> {
  const single = contests.filter(({ engine, slots }) => engine.onePickPerRound && slots.length > 0);
  if (single.length === 0) return () => false;
  const predictions = await deps.predictions.findPicksInSeasonSlots(
    single.flatMap(({ entries }) => entries.map((entry) => entry.id)),
    [...new Set(single.flatMap(({ slots }) => slots.map(({ slot }) => slot.seasonSlotId)))],
  );
  const standing = predictions.filter((pick) => pick.void === null);
  const matches = standing.length === 0 ? [] : await deps.eventGames.matchSchedules([...new Set(standing.map((pick) => pick.sportEventRoundMatchId))]);
  const locked = new Map<string, Set<string>>();
  for (const { contest, engine, entries, slots } of single) {
    for (const { slot, window, coverage } of slots) {
      const games = contestPickedGames(engine.contestType, matches.filter((match) => match.slot.seasonSlotId === slot.seasonSlotId), coverage);
      const holding = entries.filter((entry) => lockedOnlyPick(contest, window, games, standing.filter((pick) => pick.contestEntryId === entry.id), now) !== null);
      locked.set(slot.contestSeasonSlotId, new Set(holding.map((entry) => entry.id)));
    }
  }
  return (entryId, contestSeasonSlotId) => locked.get(contestSeasonSlotId)?.has(entryId) === true;
}
