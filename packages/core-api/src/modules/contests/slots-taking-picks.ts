/**
 * Whether a slot whose games lock one by one still has something of an entry's to change (#4110,
 * #4137): a game it picks, or its tiebreaker's, still to lock. The game picks service asks it of
 * the week it has loaded (`gamesTakingChanges`); the entry's page and the contest page ask it of
 * slots they have read no game of (`slotsTakingPicks`). One rule, so the three agree.
 */
import {
  ContestType,
  entrySlotScope,
  pollsBySeasonSlot,
  rankedSlate,
  type ContestWithDraw,
  type RankedSlate,
  type SportEventRoundMatchSchedule,
} from '@poolmaster/shared/domain';
import type { ContestConfigurationRepository, WeekPollReader } from '@poolmaster/shared/db';
import type { EventGamesReads } from '../events/event-games-reader';
import { contestPickedGames, getPredictionEngine } from '../selections/prediction-engines/registry';
import { hasGameToLock } from './entry-window';

/**
 * The games of a slot by whose locks an entry can still change something in it: the games it picks,
 * and its tiebreaker's game where the contest takes one, on the slate or not. While a ranked slate
 * waits for its poll, every game of the slot: which of them it holds is not known yet, so the slot
 * is as open as an unranked one, and the pick screen says the slate is awaited.
 *
 * Don't use for: the games a pick can be made on (the slate, `rankedSlate`).
 */
export function gamesTakingChanges<Match extends SportEventRoundMatchSchedule>(
  slotGames: readonly Match[],
  slate: Pick<RankedSlate<Match>, 'games' | 'waiting'>,
  tiebreakerGame: Match | null,
): readonly Match[] {
  if (slate.waiting) return slotGames;
  return tiebreakerGame === null ? slate.games : [...slate.games, tiebreakerGame];
}

export interface SlotsTakingPicksDeps {
  configurations: Pick<ContestConfigurationRepository, 'findRulesByContest' | 'findTiebreakerByContest'>;
  eventGames: Pick<EventGamesReads, 'slotsStillToLock' | 'slotSchedules'>;
  polls: Pick<WeekPollReader, 'findForEvents'>;
}

/**
 * Which of the contest's named slots still take a change to an entry's picks by their games' locks,
 * by Season slot id. Called for a contest whose games lock one by one, by the entry's page
 * (`editableEntrySlots`) and the contest page (`isPickingOver`), with the slots nothing else has
 * closed.
 *
 * One read of the slots with a game still to lock, and for a pick'em with one the contest's rules.
 * A ranked pick'em also reads its tiebreaker, those slots' polls, and the games of the slots whose
 * poll has arrived (the week being played, as polls come out week by week). The same statements
 * however many slots; no slots, no read.
 *
 * Don't use for: a contest picked once, whose slots close together at their first lock.
 */
export async function slotsTakingPicks(
  deps: SlotsTakingPicksDeps,
  contest: Pick<ContestWithDraw, 'id' | 'contestType' | 'coveredSlots' | 'coveredSlotDefinitionIds'>,
  slots: readonly { sportEventId: string; seasonSlotId: string }[],
  now: Date,
): Promise<ReadonlySet<string>> {
  if (slots.length === 0) return new Set();
  const eventsOf = (named: typeof slots) => [...new Set(named.map((slot) => slot.sportEventId))];
  const toLock = await deps.eventGames.slotsStillToLock(eventsOf(slots), slots.map((slot) => slot.seasonSlotId), now);
  const { contestType } = contest;
  if (toLock.size === 0 || contestType !== ContestType.PICK_EM) return toLock;
  const rules = await deps.configurations.findRulesByContest(contest.id);
  const rankedTopN = rules?.contestType === contestType ? rules.rankedTopN : null;
  if (rankedTopN === null) return toLock;

  const open = slots.filter((slot) => toLock.has(slot.seasonSlotId));
  const [tiebreaker, stored] = await Promise.all([deps.configurations.findTiebreakerByContest(contest.id), deps.polls.findForEvents(eventsOf(open))]);
  const polls = pollsBySeasonSlot(stored);
  const polled = open.filter((slot) => polls.has(slot.seasonSlotId));
  if (polled.length === 0) return toLock;
  const schedules = await deps.eventGames.slotSchedules(eventsOf(polled), polled.map((slot) => slot.seasonSlotId));
  const engine = getPredictionEngine(contestType);
  const closed = polled.filter(({ seasonSlotId }) => {
    const covered = contest.coveredSlots.find((slot) => slot.seasonSlotId === seasonSlotId);
    const scope = covered === undefined ? null : entrySlotScope(contest, covered.contestSeasonSlotId);
    if (scope === null) return true;
    const slotGames = contestPickedGames(contestType, schedules.filter((match) => match.slot.seasonSlotId === seasonSlotId), scope.coverage);
    const tiebreakerGame = tiebreaker === null ? null : engine.tiebreakerGame({ games: slotGames });
    return !hasGameToLock(gamesTakingChanges(slotGames, rankedSlate(slotGames, polls, rankedTopN), tiebreakerGame), now);
  });
  return new Set([...toLock].filter((seasonSlotId) => !closed.some((slot) => slot.seasonSlotId === seasonSlotId)));
}
