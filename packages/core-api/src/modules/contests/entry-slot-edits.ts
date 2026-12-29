/**
 * What one viewer may do on each slot of an entry, for the entry's own page: why they may not change
 * its picks (#4110, `slotPicksRefusal`'s answer, with its facts read from their owners), which slot
 * the page opens on, and which it has results for (#4153).
 */
import {
  compareByEnumOrder,
  ContestEntryStatus,
  contestEntrySlotStatus,
  ContestStatus,
  ContestType,
  currentCoveredSlot,
  entrySlotScope,
  isPredictionContestType,
  latestLockedSlot,
  picksSlotBySlot,
  SlotPicksRefusal,
  SlotPicksRefusalOrder,
  survivorLivesOf,
  type ContestCoveredSlot,
  type ContestEntry,
  type ContestWithDraw,
  type SportEvent,
  type SportEventRoundMatchSchedule,
} from '@poolmaster/shared/domain';
import type { ContestConfigurationRepository } from '@poolmaster/shared/db';
import { readEventsOnce } from '../events/event-reads';
import { contestPickedGames, getPredictionEngine } from '../selections/prediction-engines/registry';
import { areEventPicksRevealed, contestCutoff, cutoffTiming, lockedOnlyPick, PickWindow, slotPicksRefusalOverWindows, type EventTiming, type SlotPicksClose, type SlotPicksEntry } from './entry-window';
import { slotsTakingPicks, type SlotsTakingPicksDeps } from './slots-taking-picks';
import { loadSurvivorRecords, survivorRunOf, type SurvivorRecordsReadDeps } from './survivor-standings';

export type EntrySlotEditsDeps = SurvivorRecordsReadDeps & SlotsTakingPicksDeps & {
  configurations: Pick<ContestConfigurationRepository, 'findRulesByContest'>;
};

type CoveredSlots = ContestWithDraw['coveredSlots'];

/** How an entry stands on its slots where nothing of its season does: neither out, nor holding a locked only pick. */
const STILL_IN: Pick<SlotPicksEntry, 'out' | 'onlyPickLocked'> = { out: false, onlyPickLocked: false };

/** The window `coveredSlots` are picked and revealed in on one event; none for an event not among those read. */
function windowOn(sportEvents: readonly SportEvent[], sportEventId: string, coveredSlots: CoveredSlots): EventTiming[] {
  const sportEvent = sportEvents.find((each) => each.id === sportEventId);
  return sportEvent === undefined ? [] : [cutoffTiming(contestCutoff(undefined, { squaresGame: undefined, coveredSlots }), sportEvent, [])];
}

/**
 * Why the viewer may not change the picks of each of the entry's slots (`contestSeasonSlotId`), null
 * for one they may, by the rule the pick saves refuse by. Called by the entry's Detail, which gives
 * it the contest's events. Every slot of the entry is answered. Another team's entry and a squares
 * entry, which claims boxes and holds no picks, are answered with nothing read.
 *
 * Reads, where games lock one by one, which of the slots not finished still take a pick by their
 * games' locks (`slotsTakingPicks`); and for a survivor entry of a contest taking picks, the entry's
 * run, since being out is the reason given before any lock. The same statements however many slots.
 *
 * Don't use for: a contest's boxes (`SquaresBoard.claimsOpen`), or whether an entry can be renamed
 * or withdrawn (`areContestEntriesOpen`).
 */
export async function entrySlotRefusals(
  deps: EntrySlotEditsDeps,
  contest: ContestWithDraw,
  sportEvents: readonly SportEvent[],
  entry: Pick<ContestEntry, 'id' | 'slots'>,
  own: boolean,
  now: Date,
): Promise<ReadonlyMap<string, SlotPicksRefusal | null>> {
  const everySlot = (refusal: SlotPicksRefusal) => new Map(entry.slots.map((slot) => [slot.contestSeasonSlotId, refusal]));
  if (!own) return everySlot(SlotPicksRefusal.NOT_OWN_ENTRY);
  if (contest.contestType === ContestType.SQUARES) return everySlot(SlotPicksRefusal.CONTEST_NOT_PICKING);
  const refusalOf = (contestSeasonSlotId: string, windows: readonly EventTiming[], close: SlotPicksClose, standing: Pick<SlotPicksEntry, 'out' | 'onlyPickLocked'>) => (
    slotPicksRefusalOverWindows(contest, windows, close, { own, submitted: contestEntrySlotStatus(entry, contestSeasonSlotId) === ContestEntryStatus.SUBMITTED, ...standing }, now));

  const engine = isPredictionContestType(contest.contestType) ? getPredictionEngine(contest.contestType) : null;
  if (engine?.pickWindow !== PickWindow.UNTIL_MATCH_START) {
    // Picked once: a roster on each event of the contest, a bracket on its one.
    const windows = contest.sportEventIds.flatMap((sportEventId) => windowOn(sportEvents, sportEventId, contest.coveredSlots));
    return new Map(entry.slots.map(({ contestSeasonSlotId }) => [contestSeasonSlotId, refusalOf(contestSeasonSlotId, windows, { pickWindow: PickWindow.UNTIL_EVENT_START }, STILL_IN)]));
  }

  const slots = entry.slots.map(({ contestSeasonSlotId }) => {
    const scope = entrySlotScope(contest, contestSeasonSlotId);
    return { contestSeasonSlotId, scope, windows: scope === null ? [] : windowOn(sportEvents, scope.sportEventId, scope.coveredSlots) };
  });
  const closeOf = (gameToLock: boolean): SlotPicksClose => ({ pickWindow: PickWindow.UNTIL_MATCH_START, gameToLock });
  // Asked as if a game is still to lock: a slot closed for any other reason needs no lock read.
  const asked = slots.flatMap(({ contestSeasonSlotId, scope, windows }) => {
    const seasonSlotId = scope?.coveredSlots.at(0)?.seasonSlotId;
    return scope !== null && seasonSlotId !== undefined && refusalOf(contestSeasonSlotId, windows, closeOf(true), STILL_IN) === null
      ? [{ contestSeasonSlotId, seasonSlotId, sportEventId: scope.sportEventId, coverage: scope.coverage }] : [];
  });
  const toLock = (await slotsTakingPicks(deps, [{ contest, slots: asked }], now)).get(contest.id) ?? new Set<string>();
  const gamesToLock = new Set(asked.filter((slot) => toLock.has(slot.seasonSlotId)).map((slot) => slot.contestSeasonSlotId));
  const refusals = new Map(slots.map(({ contestSeasonSlotId, windows }) => [contestSeasonSlotId, refusalOf(contestSeasonSlotId, windows, closeOf(gamesToLock.has(contestSeasonSlotId)), STILL_IN)]));
  // A contest or league that takes no picks says so before how the entry stands, so its run is not read.
  const standingDecides = [...refusals.values()].some((refusal) => refusal === null || compareByEnumOrder(SlotPicksRefusalOrder)(refusal, SlotPicksRefusal.ENTRY_OUT) > 0);
  if (!engine.readsEarlierWeeks || !standingDecides) return refusals;

  // Survivor: whether the entry went out in an earlier week, and whether a week's one pick has locked.
  const readOpenGames = (weeks: readonly { sportEventId: string; seasonSlotId: string }[]): Promise<SportEventRoundMatchSchedule[]> => (
    deps.eventGames.slotSchedules([...new Set(weeks.map((week) => week.sportEventId))], weeks.map((week) => week.seasonSlotId)));
  const [records, rules] = await Promise.all([
    loadSurvivorRecords({ ...deps, sportEvents: readEventsOnce(deps.sportEvents, sportEvents) }, contest, [entry.id], now, readOpenGames),
    deps.configurations.findRulesByContest(contest.id),
  ]);
  if (rules?.contestType !== ContestType.SURVIVOR) throw new Error(`Survivor contest ${contest.id} has no survivor rules.`);
  const { contestType } = rules;
  const { eliminatedAt } = survivorRunOf(entry, records, survivorLivesOf(rules));
  const placeOf = (contestSeasonSlotId: string | undefined) => contest.coveredSlots.findIndex((covered) => covered.contestSeasonSlotId === contestSeasonSlotId);
  const outAt = eliminatedAt === null ? null : placeOf(records.weeks[eliminatedAt]?.contestSeasonSlotId);
  const picks = records.picksByEntry.get(entry.id);
  return new Map(slots.map(({ contestSeasonSlotId, scope, windows }) => {
    const week = records.weeks.find((each) => each.contestSeasonSlotId === contestSeasonSlotId);
    const pick = picks?.get(contestSeasonSlotId);
    const games = scope === null ? [] : contestPickedGames(contestType, week?.games ?? [], scope.coverage);
    const standing = pick === undefined || pick.void !== null ? [] : [pick];
    return [contestSeasonSlotId, refusalOf(contestSeasonSlotId, windows, closeOf(gamesToLock.has(contestSeasonSlotId)), {
      out: outAt !== null && outAt < placeOf(contestSeasonSlotId),
      onlyPickLocked: windows.some((window) => lockedOnlyPick(contest, window, games, standing, now) !== null),
    })];
  }));
}

/**
 * The covered slot an entry's page opens on for this viewer when none is named (#4105): the slot
 * the contest's pages open on while they may still change its picks (`refusals`, from
 * `entrySlotRefusals`), else the latest one that has locked, whose results there are to show.
 * Before any has locked, the slot the contest's pages open on. It reads nothing.
 *
 * Don't use for: the slot a contest's own page opens on. Use `currentCoveredSlot`.
 */
export function entryPageSlot(contest: Pick<ContestWithDraw, 'contestType' | 'coveredSlots'>, refusals: ReadonlyMap<string, SlotPicksRefusal | null>, now: Date): ContestCoveredSlot | undefined {
  const current = currentCoveredSlot(contest.coveredSlots, now);
  // A contest picked once keeps its one row on its first slot, whichever slot is current.
  const canEditCurrent = picksSlotBySlot(contest) ? current !== undefined && refusals.get(current.contestSeasonSlotId) === null : [...refusals.values()].includes(null);
  return canEditCurrent ? current : latestLockedSlot(contest.coveredSlots, now) ?? current;
}

/**
 * The covered slots (`contestSeasonSlotId`) an entry's page offers this viewer results for (#4153),
 * in the contest's order: each whose picks are revealed (`areEventPicksRevealed`, the rule a
 * lineup's and a bracket's leaderboard refuse by), and for the viewer's own entry in a live contest
 * picked slot by slot, each that has its lock. A contest picked once is revealed event by event, so
 * an event's slots go together. A final contest reveals every slot, one cancelled before it had a
 * time among them. None for a squares entry, whose board is its contest's. It reads nothing.
 *
 * Don't use for: whether a weekly pool's standing may be read. `getEntryStanding` answers any of its
 * weeks, leaving out the picks not revealed.
 */
export function entryResultSlots(contest: ContestWithDraw, sportEvents: readonly SportEvent[], own: boolean, now: Date): string[] {
  if (contest.contestType === ContestType.SQUARES) return [];
  const slotBySlot = picksSlotBySlot(contest);
  const showsOwnWeeks = own && slotBySlot && contest.status === ContestStatus.ACTIVE;
  return contest.coveredSlots.flatMap((slot) => {
    if (slot.sportEventId === null) return [];
    const offered = windowOn(sportEvents, slot.sportEventId, slotBySlot ? [slot] : contest.coveredSlots)
      .some((window) => areEventPicksRevealed(contest, window, now) || (showsOwnWeeks && window.startDate !== null));
    return offered ? [slot.contestSeasonSlotId] : [];
  });
}
