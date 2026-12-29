/**
 * Which slots of an entry the viewer may still change the picks of (#4110), for the entry's own
 * page: `slotPicksRefusal`'s answer for each, with its facts read from their owners.
 */
import {
  ContestEntryStatus,
  contestEntrySlotStatus,
  ContestType,
  currentCoveredSlot,
  entrySlotScope,
  isPredictionContestType,
  latestLockedSlot,
  picksSlotBySlot,
  survivorLivesOf,
  type ContestCoveredSlot,
  type ContestEntry,
  type ContestWithDraw,
  type SportEventRoundMatchSchedule,
} from '@poolmaster/shared/domain';
import { readEventsOnce } from '../events/event-reads';
import { contestPickedGames, getPredictionEngine } from '../selections/prediction-engines/registry';
import { contestCutoff, cutoffTiming, lockedOnlyPick, PickWindow, slotPicksRefusal, type EventTiming, type SlotPicksClose, type SlotPicksEntry } from './entry-window';
import { slotsTakingPicks, type SlotsTakingPicksDeps } from './slots-taking-picks';
import { loadSurvivorRecords, survivorRunOf, type SurvivorRecordsReadDeps } from './survivor-standings';

export type EntrySlotEditsDeps = SurvivorRecordsReadDeps & SlotsTakingPicksDeps;

/** An entry slot with what its picks close on: one window for each event they are picked on. */
interface EditedSlot {
  contestSeasonSlotId: string;
  windows: readonly EventTiming[];
  close: SlotPicksClose;
}

/** How an entry stands on its slots where nothing of its season does: neither out, nor holding a locked only pick. */
const STILL_IN: Pick<SlotPicksEntry, 'out' | 'onlyPickLocked'> = { out: false, onlyPickLocked: false };

/**
 * The entry's slots (`contestSeasonSlotId`) whose picks the viewer may change now, by the rule the
 * pick saves refuse by. Called by the entry's Detail. None for another team's entry, with nothing
 * read. A squares entry has none either: it claims boxes and holds no picks.
 *
 * Reads the contest's events; where games lock one by one, which of the slots not finished still
 * take a pick by their games' locks (`slotsTakingPicks`); and for a survivor entry with a slot still open, the entry's run. The same
 * statements however many slots.
 *
 * Don't use for: a contest's boxes (`SquaresBoard.claimsOpen`), or whether an entry can be renamed
 * or withdrawn (`areContestEntriesOpen`).
 */
export async function editableEntrySlots(
  deps: EntrySlotEditsDeps,
  contest: ContestWithDraw,
  entry: Pick<ContestEntry, 'id' | 'slots'>,
  own: boolean,
  now: Date,
): Promise<ReadonlySet<string>> {
  if (!own || contest.contestType === ContestType.SQUARES) return new Set();
  const sportEvents = await deps.sportEvents.findContestEvents(contest.sportEventIds);
  const windowOn = (sportEventId: string, coveredSlots: ContestWithDraw['coveredSlots']): EventTiming[] => {
    const sportEvent = sportEvents.find((each) => each.id === sportEventId);
    return sportEvent === undefined ? [] : [cutoffTiming(contestCutoff(undefined, { squaresGame: undefined, coveredSlots }), sportEvent, [])];
  };
  const isOpen = (slot: EditedSlot, standing: Pick<SlotPicksEntry, 'out' | 'onlyPickLocked'>): boolean => {
    const submitted = contestEntrySlotStatus(entry, slot.contestSeasonSlotId) === ContestEntryStatus.SUBMITTED;
    return slot.windows.some((window) => slotPicksRefusal(contest, window, slot.close, { own, submitted, ...standing }, now) === null);
  };

  const engine = isPredictionContestType(contest.contestType) ? getPredictionEngine(contest.contestType) : null;
  if (engine?.pickWindow !== PickWindow.UNTIL_MATCH_START) {
    // Picked once: a roster on each event of the contest, a bracket on its one.
    const windows = contest.sportEventIds.flatMap((sportEventId) => windowOn(sportEventId, contest.coveredSlots));
    const slots = entry.slots.map(({ contestSeasonSlotId }): EditedSlot => ({ contestSeasonSlotId, windows, close: { pickWindow: PickWindow.UNTIL_EVENT_START } }));
    return new Set(slots.filter((slot) => isOpen(slot, STILL_IN)).map((slot) => slot.contestSeasonSlotId));
  }

  const scopes = entry.slots.flatMap(({ contestSeasonSlotId }) => {
    const scope = entrySlotScope(contest, contestSeasonSlotId);
    const seasonSlotId = scope?.coveredSlots.at(0)?.seasonSlotId;
    return scope === null || seasonSlotId === undefined ? [] : [{ contestSeasonSlotId, seasonSlotId, sportEventId: scope.sportEventId, coverage: scope.coverage, windows: windowOn(scope.sportEventId, scope.coveredSlots) }];
  });
  // Asked as if a game is still to lock: a slot closed for any other reason needs no lock read.
  const close: SlotPicksClose = { pickWindow: PickWindow.UNTIL_MATCH_START, gameToLock: true };
  const asked = scopes.map((scope) => ({ ...scope, close })).filter((slot) => isOpen(slot, STILL_IN));
  if (asked.length === 0) return new Set();
  const toLock = await slotsTakingPicks(deps, contest, asked, now);
  const open = asked.filter((slot) => isOpen({ ...slot, close: { ...close, gameToLock: toLock.has(slot.seasonSlotId) } }, STILL_IN));
  if (open.length === 0 || !engine.readsEarlierWeeks) return new Set(open.map((slot) => slot.contestSeasonSlotId));

  // Survivor: whether the entry went out in an earlier week, and whether a week's one pick has locked.
  const readOpenGames = (weeks: readonly { sportEventId: string; seasonSlotId: string }[]): Promise<SportEventRoundMatchSchedule[]> => (
    deps.eventGames.slotSchedules([...new Set(weeks.map((week) => week.sportEventId))], weeks.map((week) => week.seasonSlotId)));
  const [records, rules] = await Promise.all([
    loadSurvivorRecords({ ...deps, sportEvents: readEventsOnce(deps.sportEvents, sportEvents) }, contest, [entry.id], now, readOpenGames),
    deps.configurations.findRulesByContest(contest.id),
  ]);
  if (rules?.contestType !== ContestType.SURVIVOR) return new Set();
  const { contestType } = rules;
  const { eliminatedAt } = survivorRunOf(entry, records, survivorLivesOf(rules));
  const picks = records.picksByEntry.get(entry.id);
  return new Set(open.filter((slot) => {
    const weekIndex = records.weeks.findIndex((week) => week.contestSeasonSlotId === slot.contestSeasonSlotId);
    const pick = picks?.get(slot.contestSeasonSlotId);
    const games = contestPickedGames(contestType, records.weeks.at(weekIndex)?.games ?? [], slot.coverage);
    const standing = pick === undefined || pick.void !== null ? [] : [pick];
    return isOpen(slot, {
      out: eliminatedAt !== null && eliminatedAt < weekIndex,
      onlyPickLocked: slot.windows.some((window) => lockedOnlyPick(contest, window, games, standing, now) !== null),
    });
  }).map((slot) => slot.contestSeasonSlotId));
}

/**
 * The covered slot an entry's page opens on for this viewer when none is named (#4105): the slot
 * the contest's pages open on while they may still change its picks (`editable`, from
 * `editableEntrySlots`), else the latest one that has locked, whose results there are to show.
 * Before any has locked, the slot the contest's pages open on. It reads nothing.
 *
 * Don't use for: the slot a contest's own page opens on. Use `currentCoveredSlot`.
 */
export function entryPageSlot(contest: Pick<ContestWithDraw, 'contestType' | 'coveredSlots'>, editable: ReadonlySet<string>, now: Date): ContestCoveredSlot | undefined {
  const current = currentCoveredSlot(contest.coveredSlots, now);
  // A contest picked once keeps its one row on its first slot, whichever slot is current.
  const canEditCurrent = picksSlotBySlot(contest) ? current !== undefined && editable.has(current.contestSeasonSlotId) : editable.size > 0;
  return canEditCurrent ? current : latestLockedSlot(contest.coveredSlots, now) ?? current;
}
