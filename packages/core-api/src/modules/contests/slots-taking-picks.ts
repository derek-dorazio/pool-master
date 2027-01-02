/**
 * Whether a slot whose games lock one by one still has something of an entry's to change (#4110,
 * #4137): a game it picks, or its tiebreaker's, still to lock. The game picks service asks it of
 * the week it has loaded (`gamesTakingChanges`); the entry's page, the contest page and the
 * viewer's own entries ask it of slots they have read no game of (`slotsTakingPicks`). One rule, so
 * the four agree.
 */
import {
  ContestType,
  entrySlotScope,
  pollsBySeasonSlot,
  rankedSlate,
  type ContestRules,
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
  configurations: Pick<ContestConfigurationRepository, 'findRulesByContests' | 'findTiebreakersByContests'>;
  eventGames: Pick<EventGamesReads, 'slotsStillToLock' | 'slotSchedules'>;
  polls: Pick<WeekPollReader, 'findForEvents'>;
}

/** The slots of one contest asked about. */
export interface ContestSlotsAsked {
  contest: Pick<ContestWithDraw, 'id' | 'contestType' | 'typeDefinition' | 'coveredSlots' | 'coveredSlotDefinitionIds'>;
  slots: readonly { sportEventId: string; seasonSlotId: string }[];
}

/**
 * Which of each contest's named slots still take a change to an entry's picks by their games'
 * locks: Season slot ids by contest id, every contest asked about in it. Two contests on one week
 * can answer differently, as their slates do. Called for contests whose games lock one by one, by
 * the entry's page (`entrySlotRefusals`) and the contest page (`isPickingOver`) for their one
 * contest, and by the viewer's own entries (`openPickSlots`) for all of them together, with the
 * slots nothing else has closed.
 *
 * One read of the slots with a game still to lock, and for the pick'ems with one their rules.
 * Those that are ranked also read their tiebreakers, those slots' polls, and the games of the slots
 * whose poll has arrived (the week being played, as polls come out week by week). The same
 * statements however many contests and slots; no slots, no read.
 *
 * Don't use for: a contest picked once, whose slots close together at their first lock.
 */
export async function slotsTakingPicks(deps: SlotsTakingPicksDeps, asked: readonly ContestSlotsAsked[], now: Date): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const slots = asked.flatMap((each) => each.slots);
  if (slots.length === 0) return new Map(asked.map(({ contest }) => [contest.id, new Set<string>()]));
  const eventsOf = (named: readonly { sportEventId: string }[]) => [...new Set(named.map((slot) => slot.sportEventId))];
  const slotIdsOf = (named: readonly { seasonSlotId: string }[]) => [...new Set(named.map((slot) => slot.seasonSlotId))];
  const toLock = await deps.eventGames.slotsStillToLock(eventsOf(slots), slotIdsOf(slots), now);
  const open = asked.map(({ contest, slots: named }) => ({ contest, slots: named.filter((slot) => toLock.has(slot.seasonSlotId)) }));

  const pickEms = open.filter(({ contest, slots: named }) => contest.contestType === ContestType.PICK_EM && named.length > 0);
  const rules = pickEms.length === 0 ? new Map<string, ContestRules>() : await deps.configurations.findRulesByContests(pickEms.map(({ contest }) => contest.id));
  const ranked = pickEms.flatMap(({ contest, slots: named }) => {
    const ofContest = rules.get(contest.id);
    return ofContest?.contestType === ContestType.PICK_EM && ofContest.rankedTopN !== null ? [{ contest, slots: named, rankedTopN: ofContest.rankedTopN }] : [];
  });
  const closed = ranked.length === 0 ? new Map<string, ReadonlySet<string>>() : await slotsWithSlateLocked(deps, ranked, eventsOf, slotIdsOf, now);
  return new Map(open.map(({ contest, slots: named }) => [
    contest.id, new Set(slotIdsOf(named).filter((seasonSlotId) => closed.get(contest.id)?.has(seasonSlotId) !== true)),
  ]));
}

/** Of each ranked pick'em's slots with a game still to lock, those with none an entry can change: every game of the slate, and the tiebreaker's, has locked. */
async function slotsWithSlateLocked(
  deps: SlotsTakingPicksDeps,
  ranked: readonly (ContestSlotsAsked & { rankedTopN: number })[],
  eventsOf: (named: readonly { sportEventId: string }[]) => string[],
  slotIdsOf: (named: readonly { seasonSlotId: string }[]) => string[],
  now: Date,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const slots = ranked.flatMap((each) => each.slots);
  const [tiebreakers, stored] = await Promise.all([
    deps.configurations.findTiebreakersByContests(ranked.map(({ contest }) => contest.id)),
    deps.polls.findForEvents(eventsOf(slots)),
  ]);
  const polls = pollsBySeasonSlot(stored);
  const polled = slots.filter((slot) => polls.has(slot.seasonSlotId));
  if (polled.length === 0) return new Map();
  const schedules = await deps.eventGames.slotSchedules(eventsOf(polled), slotIdsOf(polled));
  const engine = getPredictionEngine(ContestType.PICK_EM);
  return new Map(ranked.map(({ contest, slots: named, rankedTopN }) => [contest.id, new Set(named.flatMap(({ seasonSlotId }) => {
    if (!polls.has(seasonSlotId)) return [];
    const covered = contest.coveredSlots.find((slot) => slot.seasonSlotId === seasonSlotId);
    const scope = covered === undefined ? null : entrySlotScope(contest, covered.contestSeasonSlotId);
    if (scope === null) return [seasonSlotId];
    const slotGames = contestPickedGames(contest.typeDefinition, schedules.filter((match) => match.slot.seasonSlotId === seasonSlotId), scope.coverage);
    const tiebreakerGame = tiebreakers.has(contest.id) ? engine.tiebreakerGame({ games: slotGames }) : null;
    return hasGameToLock(gamesTakingChanges(slotGames, rankedSlate(slotGames, polls, rankedTopN), tiebreakerGame), now) ? [] : [seasonSlotId];
  }))]));
}
