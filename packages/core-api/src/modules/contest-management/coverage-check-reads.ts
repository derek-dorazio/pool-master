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
import type { SeasonPoolRequest, SportEventTierService } from '../events/sport-event-tier-service';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';
import type { ContestCreateSportEventReader } from './service';

export interface CoverageCheckReads {
  events: Pick<ContestCreateSportEventReader, 'findByIds' | 'findCutoffTimings' | 'countEventGames' | 'findKnockoutProblems' | 'findBracketProblems' | 'findActiveFieldPrices' | 'findEventShapes'>;
  tiers: Pick<SportEventTierService, 'tierSizes' | 'salaryCaps' | 'seasonPoolValues'>;
  pollSizes: Pick<LeaguePollSizes, 'ofLeagues'>;
}

/**
 * A read of a map by id, with the same options for every ask of a batch: one read of every id
 * asked for under those options, each asker given its own ids' entries. Asks with other options are
 * read in a batch of their own.
 */
function batchedMap<Value, Options>(read: (ids: readonly string[], options: Options) => Promise<ReadonlyMap<string, Value>>) {
  const batches = new Map<string, BatchedRead<readonly string[], Map<string, Value>>>();
  return (ids: readonly string[], options: Options): Promise<Map<string, Value>> => {
    // The options are plain data (a set kind, slot definition ids): equal data reads as one batch.
    const key = JSON.stringify(options ?? null);
    let batch = batches.get(key);
    if (batch === undefined) {
      batch = new BatchedRead(async (asks) => {
        const all = await read([...new Set(asks.flat())], options);
        return asks.map((asked) => new Map(asked.flatMap((id): Array<[string, Value]> => {
          const value = all.get(id);
          return value === undefined ? [] : [[id, value]];
        })));
      });
      batches.set(key, batch);
    }
    return batch.load(ids);
  };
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
  const prices = batchedMap((ids: readonly string[]) => direct.events.findActiveFieldPrices(ids));
  const tierSizes = batchedMap((ids: readonly string[], choice: Parameters<SportEventTierService['tierSizes']>[1]) => direct.tiers.tierSizes(ids, choice));
  const salaryCaps = batchedMap((ids: readonly string[], choice: Parameters<SportEventTierService['salaryCaps']>[1]) => direct.tiers.salaryCaps(ids, choice));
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
      countEventGames: (ids) => gameCounts(ids, undefined),
      findKnockoutProblems: (ids) => knockoutProblems(ids, undefined),
      findBracketProblems: (ids) => bracketProblems(ids, undefined),
      findActiveFieldPrices: (ids) => prices(ids, undefined),
      findEventShapes: (ids) => shapes(ids),
    },
    tiers: {
      tierSizes: (ids, choice) => tierSizes(ids, choice),
      salaryCaps: (ids, choice) => salaryCaps(ids, choice),
      seasonPoolValues: async (requests) => Promise.all(requests.map(async (request) => ({ ...(await seasonPools.load(request)), request }))),
    },
    pollSizes: { ofLeagues: (ids) => pollRankCounts(ids, undefined) },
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
      tierSizes: (ids, choice) => {
        const key = JSON.stringify([ids, choice]);
        const sizes = read.get(key) ?? direct.tiers.tierSizes(ids, choice);
        read.set(key, sizes);
        return sizes;
      },
      salaryCaps: (ids, choice) => direct.tiers.salaryCaps(ids, choice),
      seasonPoolValues: (requests) => direct.tiers.seasonPoolValues(requests),
    },
  };
}
