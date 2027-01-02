/**
 * The covered slot each of the viewer's entries is asked for picks on now, for the list of their
 * own entries (#2641, #4148): the first whose picks that entry can change by the one rule the pick
 * saves refuse by (`slotPicksRefusal`, #4110), so the list never sends a member to a slot the save
 * would refuse. For every live contest picked slot by slot together, in the same statements however
 * many.
 */
import {
  isEntrySubmittedOn,
  ContestStatus,
  ContestType,
  entrySlotScope,
  isOutBeforeSlot,
  isPredictionContestType,
  isSportEventStatusFinished,
  PickWindowScope,
  survivorLivesOf,
  type ContestCoveredSlot,
  type ContestEntry,
  type ContestRoundCoverage,
  type ContestWithDraw,
  type SportEvent,
  PickWindow,
} from '@poolmaster/shared/domain';
import type { ContestConfigurationRepository } from '@poolmaster/shared/db';
import type { EventGamesReads } from '../events/event-games-reader';
import { contestPickedGames } from '../selections/prediction-engines/registry';
import {
  contestCutoff,
  lockedOnlyPick,
  slotPicksRefusal,
  slotPickWindow,
  slotWindowNeedsMatchups,
  type EventTiming,
  type SlotPicksClose,
  type SlotPicksEntry,
} from './entry-window';
import { slotsTakingPicks, type SlotsTakingPicksDeps } from './slots-taking-picks';
import { loadSurvivorRecordsByContests, survivorRunOf, survivorWeekStarted, type SurvivorRecordsReadDeps } from './survivor-standings';

export interface OpenPickSlotsDeps extends SlotsTakingPicksDeps {
  configurations: Pick<ContestConfigurationRepository, 'findRulesByContests' | 'findTiebreakersByContests'>;
  eventGames: Pick<EventGamesReads, 'slotsStillToLock' | 'slotSchedules' | 'slotsWithMatchupsKnown'>;
  gamePicks: SurvivorRecordsReadDeps['gamePicks'];
  slotStandings: Pick<SurvivorRecordsReadDeps['slotStandings'], 'findSettledSurvivorWeeks'>;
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
}

/** How an entry stands where nothing of its season does: neither out, nor holding a locked only pick. */
const STILL_IN: Pick<SlotPicksEntry, 'out' | 'onlyPickLocked'> = { out: false, onlyPickLocked: false };

interface AskedContest extends OpenPickSlotsAsked {
  /** When the contest type's picks close, asked as if a game of the slot is still to lock. */
  close: SlotPicksClose;
  slots: AskedSlot[];
}

const isSubmittedOn = (entry: Entry, slot: ContestCoveredSlot) => isEntrySubmittedOn(entry, slot.contestSeasonSlotId);

/**
 * The covered slot each entry is asked for picks on now, by entry id: the first of its contest's
 * covered slots whose picks it can change (`slotPicksRefusal`), of those whose matchups are known
 * or that have begun to lock. An entry with none is left out, as is every entry of a contest that
 * is not live or not picked slot by slot. Two entries of one team can differ: once a week's first
 * game locks, one submitted for it can still change its later games' picks and one left in draft
 * cannot. `eventsById` holds the contests' events.
 *
 * One read of which of the slots still to lock have their matchups known, and one of which of the
 * slots an entry could pick have a game still to lock (`slotsTakingPicks`): a week can be
 * postponed whole before its first lock. While a ranked slot is under way, what `slotsTakingPicks`
 * reads of it. And for the survivor contests with a week open once one has locked, how the viewer's
 * own entries stand (`survivorStandings`): no other entry is read, and no leaderboard.
 *
 * Don't use for: whether an entry's own page can change a slot's picks (`entrySlotRefusals`).
 */
export async function openPickSlots(
  deps: OpenPickSlotsDeps,
  asked: readonly OpenPickSlotsAsked[],
  eventsById: ReadonlyMap<string, SportEvent>,
  now: Date,
): Promise<ReadonlyMap<string, ContestCoveredSlot>> {
  const contests = await askedContests(deps, asked, eventsById, now);
  const opensFor = ({ contest, close }: AskedContest, entry: Entry, { slot, window }: AskedSlot, entryStands: Pick<SlotPicksEntry, 'out' | 'onlyPickLocked'>): boolean => {
    const standing: SlotPicksEntry = { own: true, submitted: isSubmittedOn(entry, slot), ...entryStands };
    return slotPicksRefusal(contest, window, close, standing, now) === null;
  };

  // Asked as if a game is still to lock and every entry is still in: a slot closed to all of them for another reason needs no read.
  const candidates = contests.map((each) => ({ ...each, slots: each.slots.filter((slot) => each.entries.some((entry) => opensFor(each, entry, slot, STILL_IN))) }))
    .filter((each) => each.slots.length > 0);
  const toLock = await slotsTakingPicks(deps, candidates.map(({ contest, slots }) => ({ contest, slots: slots.map(({ slot, sportEventId }) => ({ sportEventId, seasonSlotId: slot.seasonSlotId })) })), now);
  const taking = candidates.map((each) => ({ ...each, slots: each.slots.filter(({ slot }) => toLock.get(each.contest.id)?.has(slot.seasonSlotId) === true) }));
  const standsOn = await survivorStandings(deps, taking, eventsById, now);

  return new Map(taking.flatMap((each) => each.entries.flatMap((entry) => {
    const open = each.slots.find((slot) => opensFor(each, entry, slot, standsOn(entry.id, slot.slot.contestSeasonSlotId)));
    return open === undefined ? [] : [[entry.id, open.slot] as const];
  })));
}

/** The live contests picked slot by slot, each with the slots worth asking for, from one read of which matchups are known. */
async function askedContests(deps: OpenPickSlotsDeps, asked: readonly OpenPickSlotsAsked[], eventsById: ReadonlyMap<string, SportEvent>, now: Date): Promise<AskedContest[]> {
  const weekly = asked.flatMap(({ contest, entries }) => {
    if (contest.status !== ContestStatus.ACTIVE || !contest.typeDefinition.picksSlotBySlot || !isPredictionContestType(contest.typeDefinition)) return [];
    const { pickWindow } = contest.typeDefinition;
    const close: SlotPicksClose = pickWindow === PickWindow.UNTIL_MATCH_START ? { pickWindow, gameToLock: true } : { pickWindow };
    // A contest picked slot by slot is never played on one Game, so its cutoff needs no Game's lock.
    const slots = contest.coveredSlots.flatMap((slot) => {
      const sportEvent = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
      return sportEvent === undefined || isSportEventStatusFinished(sportEvent.status) ? [] : [{ slot, sportEvent }];
    });
    return [{ contest, entries, close, cutoff: contestCutoff(contest), slots }];
  });
  const waiting = weekly.flatMap(({ contest, cutoff, slots }) => slots
    .filter(({ slot, sportEvent }) => slotWindowNeedsMatchups(contest, cutoff, slot, sportEvent, [], now, PickWindowScope.SLOT)));
  const known = waiting.length === 0 ? new Set<string>()
    : await deps.eventGames.slotsWithMatchupsKnown([...new Set(waiting.map(({ sportEvent }) => sportEvent.id))], [...new Set(waiting.map(({ slot }) => slot.seasonSlotId))]);
  return weekly.map(({ contest, entries, close, cutoff, slots }) => ({
    contest,
    entries,
    close,
    slots: slots.flatMap(({ slot, sportEvent }): AskedSlot[] => {
      const window = slotPickWindow(contest, cutoff, slot, sportEvent, known, [], now, PickWindowScope.SLOT);
      const scope = entrySlotScope(contest, slot.contestSeasonSlotId);
      return scope === null || !(window.isOpen || window.hasClosed) ? []
        : [{ slot, sportEventId: sportEvent.id, window: { status: sportEvent.status, startDate: window.closesAt }, coverage: scope.coverage }];
    }),
  }));
}

/**
 * How each entry of a survivor contest stands on a slot, as the entry's own page and the pick save
 * have it: out in an earlier week, by the run its season is worked out by (`survivorRunOf`), which
 * counts a decided game before its week settles; or holding its one pick there on a game that has
 * locked. Any other entry is still in. Four statements however many contests (their rules, and
 * what `loadSurvivorRecordsByContests` reads), and none unless one has both a slot taking picks and
 * a week started (`survivorWeekStarted`): before the first nobody is out and no pick is on a locked game.
 */
async function survivorStandings(
  deps: OpenPickSlotsDeps,
  taking: readonly AskedContest[],
  eventsById: ReadonlyMap<string, SportEvent>,
  now: Date,
): Promise<(entryId: string, contestSeasonSlotId: string) => Pick<SlotPicksEntry, 'out' | 'onlyPickLocked'>> {
  const asked = taking.filter(({ contest, slots }) => contest.typeDefinition.readsEarlierWeeks && slots.length > 0
    && contest.coveredSlots.some((slot) => {
      const event = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
      return event !== undefined && survivorWeekStarted(slot, event, now);
    }));
  if (asked.length === 0) return () => STILL_IN;
  const [rules, recordsOf] = await Promise.all([
    deps.configurations.findRulesByContests(asked.map(({ contest }) => contest.id)),
    loadSurvivorRecordsByContests(deps, asked.map(({ contest, entries }) => ({ contest, entryIds: entries.map((entry) => entry.id) })), eventsById, now, (weeks) => (
      deps.eventGames.slotSchedules([...new Set(weeks.map((week) => week.sportEventId))], [...new Set(weeks.map((week) => week.seasonSlotId))]))),
  ]);
  const standings = new Map(asked.flatMap(({ contest, entries, slots }) => {
    const ofContest = rules.get(contest.id);
    const records = recordsOf.get(contest.id);
    if (ofContest?.contestType !== ContestType.SURVIVOR || records === undefined) throw new Error(`Survivor contest ${contest.id} has no survivor rules.`);
    return entries.map((entry) => {
      const { eliminatedInSlotId } = survivorRunOf(entry, records, survivorLivesOf(ofContest));
      const locked = new Set(slots.filter(({ slot, window, coverage }) => {
        const pick = records.picksByEntry.get(entry.id)?.get(slot.contestSeasonSlotId);
        const games = contestPickedGames(contest.typeDefinition, records.weeks.find((week) => week.contestSeasonSlotId === slot.contestSeasonSlotId)?.games ?? [], coverage);
        return lockedOnlyPick(contest, window, games, pick === undefined || pick.void !== null ? [] : [pick], now) !== null;
      }).map(({ slot }) => slot.contestSeasonSlotId));
      return [entry.id, (contestSeasonSlotId: string) => ({ out: isOutBeforeSlot(contest, eliminatedInSlotId, contestSeasonSlotId), onlyPickLocked: locked.has(contestSeasonSlotId) })] as const;
    });
  }));
  return (entryId, contestSeasonSlotId) => standings.get(entryId)?.(contestSeasonSlotId) ?? STILL_IN;
}
