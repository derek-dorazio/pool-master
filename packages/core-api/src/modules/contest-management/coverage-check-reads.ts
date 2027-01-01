/**
 * The reads a coverage change's per-start checks make (`ContestManagementService`'s
 * `coverageChangeChecked`, #3960): the events, their windows, their games' checks, their tiers,
 * prices and Season pools, and the league's weekly poll. Set Coverage makes them once for the one
 * start asked; Change event's list asks them for every start side by side, and its batched form
 * answers each read for all of them at once (`BatchedRead`), so the list costs the same statements
 * for 2 starts as for 20.
 */
import type { SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { BatchedRead, batchedByIds } from '../../core/batched-read';
import type { ContestPriceAsk, ContestSetAsk } from '../events/event-set-slot-reader';
import type { SeasonPoolRequest, SportEventTierService } from '../events/sport-event-tier-service';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';
import type { ContestCreateSportEventReader } from './service';

export interface CoverageCheckReads {
  events: Pick<ContestCreateSportEventReader, 'findByIds' | 'findCutoffTimings' | 'countEventGames' | 'findKnockoutProblems' | 'findBracketProblems' | 'findActiveFieldPrices' | 'findEventShapes'>;
  tiers: Pick<SportEventTierService, 'tierSizes' | 'salaryCapOfEach' | 'seasonPoolValues'>;
  pollSizes: Pick<LeaguePollSizes, 'ofLeagues'>;
}

/** A read of a map by id: one read of every id asked for, each asker given its own ids' entries. */
function batchedMap<Value>(read: (ids: readonly string[]) => Promise<ReadonlyMap<string, Value>>) {
  const batch = new BatchedRead<readonly string[], Map<string, Value>>(async (asks) => {
    const all = await read([...new Set(asks.flat())]);
    return asks.map((asked) => new Map(asked.flatMap((id): Array<[string, Value]> => {
      const value = all.get(id);
      return value === undefined ? [] : [[id, value]];
    })));
  });
  return (ids: readonly string[]): Promise<Map<string, Value>> => batch.load(ids);
}

/**
 * A read of the set each ask picks from: one read of every ask, though each start covers other
 * slots and so may pick from another set (#4416), each asker given its own answers in its order.
 */
function batchedSets<Answer, Ask extends ContestSetAsk = ContestSetAsk>(read: (asks: readonly Ask[]) => Promise<readonly Answer[]>) {
  const batch = new BatchedRead<Ask, Answer>(read);
  return (asks: readonly Ask[]): Promise<Answer[]> => Promise.all(asks.map((ask) => batch.load(ask)));
}

/**
 * The events' matches as their shape, read once for each event however many checks ask (#3960,
 * #3955): an ask for events not read yet joins the read of its turn, and each event's answer is
 * kept for the rest of the list, so the bracket and knockout checks share one read. An answer may
 * hold more events than were asked, as the checks allow. The games are counted by the database.
 */
function onceReadShapes(read: (ids: readonly string[]) => Promise<SportEventRoundMatchStructure[]>) {
  const batch = new BatchedRead<string, SportEventRoundMatchStructure[]>(async (asks) => {
    const answer = await read([...new Set(asks)]);
    return asks.map(() => answer);
  });
  const byEvent = new Map<string, Promise<SportEventRoundMatchStructure[]>>();
  return async (ids: readonly string[]): Promise<SportEventRoundMatchStructure[]> => {
    for (const id of ids) if (!byEvent.has(id)) byEvent.set(id, batch.load(id));
    const answers = await Promise.all([...new Set(ids.map((id) => byEvent.get(id) as Promise<SportEventRoundMatchStructure[]>))]);
    return answers.length === 1 && answers[0] !== undefined ? answers[0] : answers.flat();
  };
}

/**
 * The reads, each asked side by side answered from one read (#3960). Build one per list and let it
 * go with it. A cutoff at a covered slot reads nothing (the slots' locks are already read), so the
 * window check is passed through as it is; a coverage change never has a cutoff at one game, since
 * a squares contest's coverage cannot change.
 */
export function batchedCoverageReads(direct: CoverageCheckReads): CoverageCheckReads {
  const eventsById = batchedByIds((ids) => direct.events.findByIds(ids), (event) => event.id);
  const shapes = onceReadShapes((ids) => direct.events.findEventShapes(ids));
  const gameCounts = batchedMap((ids: readonly string[]) => direct.events.countEventGames(ids));
  const knockoutProblems = batchedMap(async (ids: readonly string[]) => direct.events.findKnockoutProblems(ids, await shapes(ids)));
  const bracketProblems = batchedMap(async (ids: readonly string[]) => direct.events.findBracketProblems(ids, await shapes(ids)));
  const pollRankCounts = batchedMap((ids: readonly string[]) => direct.pollSizes.ofLeagues(ids));
  const seasonPools = new BatchedRead<SeasonPoolRequest, Awaited<ReturnType<SportEventTierService['seasonPoolValues']>>[number]>(async (asks) => {
    const answers = await direct.tiers.seasonPoolValues(asks);
    return asks.map((ask) => {
      const answer = answers.find((each) => each.request === ask);
      if (answer === undefined) throw new Error(`seasonPoolValues answered nothing for event ${ask.sportEventId}.`);
      return answer;
    });
  });
  return {
    events: {
      findByIds: (ids) => eventsById.load(ids),
      findCutoffTimings: (sportEvents, cutoff) => direct.events.findCutoffTimings(sportEvents, cutoff),
      countEventGames: (ids) => gameCounts(ids),
      findKnockoutProblems: (ids) => knockoutProblems(ids),
      findBracketProblems: (ids) => bracketProblems(ids),
      findActiveFieldPrices: batchedSets((asks: readonly ContestPriceAsk[]) => direct.events.findActiveFieldPrices(asks)),
      findEventShapes: (ids) => shapes(ids),
    },
    tiers: {
      tierSizes: batchedSets((asks) => direct.tiers.tierSizes(asks)),
      salaryCapOfEach: batchedSets((asks) => direct.tiers.salaryCapOfEach(asks)),
      seasonPoolValues: async (requests) => Promise.all(requests.map(async (request) => ({ ...(await seasonPools.load(request)), request }))),
    },
    pollSizes: { ofLeagues: (ids) => pollRankCounts(ids) },
  };
}

/**
 * The reads with each ask of tier sizes answered from one read of it (#4337): opening a contest
 * asks them to say why it cannot open and again to check its rules. Build one per opening and let
 * it go with it.
 */
export function tierSizesReadOnce(direct: CoverageCheckReads): CoverageCheckReads {
  const read = new Map<string, ReturnType<SportEventTierService['tierSizes']>>();
  return {
    ...direct,
    tiers: {
      tierSizes: (asks) => {
        const key = JSON.stringify(asks);
        const sizes = read.get(key) ?? direct.tiers.tierSizes(asks);
        read.set(key, sizes);
        return sizes;
      },
      salaryCapOfEach: (asks) => direct.tiers.salaryCapOfEach(asks),
      seasonPoolValues: (requests) => direct.tiers.seasonPoolValues(requests),
    },
  };
}
