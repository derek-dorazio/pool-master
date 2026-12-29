/**
 * One fan-out's shared reads (#1199). An event's transition starts, settles or reminds every
 * contest on it, and each contest would otherwise read the same matches, events, sport league and
 * tiers again: hundreds of contests on an NFL week or a major. A fan-out builds these wrappers
 * once, before its loop, so each is read once for all of its contests.
 *
 * A wrapper lives only as long as its fan-out, which writes none of what it holds, so nothing in
 * it goes stale. A read that fails is forgotten, so the next contest reads it again, as it would
 * have without the wrapper. Each answer is a fresh array, so no contest can change another's.
 */

import type { SportEventRoundMatchRepository, SportEventRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import type { SportEvent, SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import type { ContestSetChoice, SportEventTierService } from './sport-event-tier-service';

/** `load`, read once per key: later calls for the key share the first call's answer. */
export function readOncePerKey<T>(load: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const answers = new Map<string, Promise<T>>();
  return (key) => remember(answers, key, () => load(key));
}

/**
 * The events, each read once: an event already read, or one of `known`, is not read again, and
 * the rest are read together. Answers in the order asked, leaving out the events not found.
 */
export function readEventsOnce(
  source: Pick<SportEventRepository, 'findContestEvents'>,
  known: readonly SportEvent[] = [],
): Pick<SportEventRepository, 'findContestEvents'> {
  const answers = new Map<string, Promise<SportEvent | undefined>>(
    known.map((sportEvent) => [sportEvent.id, Promise.resolve(sportEvent)]),
  );
  return {
    findContestEvents: async (ids) => {
      const sportEvents = await Promise.all(readTogether(answers, ids, async (missing) => {
        const found = new Map((await source.findContestEvents(missing)).map((sportEvent) => [sportEvent.id, sportEvent]));
        return (id) => found.get(id);
      }));
      return sportEvents.filter((sportEvent): sportEvent is SportEvent => sportEvent !== undefined);
    },
  };
}

/** Sport leagues' names, each read once: the ids not read yet are read together. */
export function readSportLeagueNamesOnce(source: Pick<SportLeagueRepository, 'findNames'>): Pick<SportLeagueRepository, 'findNames'> {
  const answers = new Map<string, Promise<string | undefined>>();
  return {
    findNames: async (ids) => {
      const names = await Promise.all(readTogether(answers, ids, async (missing) => {
        const found = await source.findNames(missing);
        return (id) => found.get(id);
      }));
      return new Map(ids.flatMap((id, index) => {
        const name = names[index];
        return name === undefined ? [] : [[id, name] as const];
      }));
    },
  };
}

/**
 * Each event's matches, read once, by event or across events: the events not read yet are read
 * together. Answers as the repository does, by event and then in match-number order.
 */
export function readEventMatchesOnce(
  source: Pick<SportEventRoundMatchRepository, 'findBySportEvents'>,
): Pick<SportEventRoundMatchRepository, 'findBySportEvent' | 'findBySportEvents'> {
  const answers = new Map<string, Promise<SportEventRoundMatchResults[]>>();
  const findBySportEvents = async (ids: readonly string[]): Promise<SportEventRoundMatchResults[]> => {
    const sportEventIds = [...new Set(ids)].sort();
    const answered = readTogether(answers, sportEventIds, async (missing) => {
      const matches = await source.findBySportEvents(missing);
      return (id) => matches.filter((match) => match.sportEventId === id);
    });
    return (await Promise.all(answered)).flat();
  };
  return { findBySportEvent: (sportEventId) => findBySportEvents([sportEventId]), findBySportEvents };
}

function remember<T>(answers: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const known = answers.get(key);
  if (known) return known;
  const answer = load();
  answers.set(key, answer);
  answer.catch(() => answers.delete(key));
  return answer;
}

/**
 * Each key's answer, in the order given: the keys not answered yet are read in one call, on the
 * first of them to need it, and each one records its share of that read.
 */
function readTogether<T>(
  answers: Map<string, Promise<T>>,
  keys: readonly string[],
  load: (missing: string[]) => Promise<(key: string) => T>,
): Promise<T>[] {
  const missing = [...new Set(keys)].filter((key) => !answers.has(key));
  let read: Promise<(key: string) => T> | undefined;
  return keys.map((key) => remember(answers, key, async () => (await (read ??= load(missing)))(key)));
}

/**
 * How many tiers a contest's set has and its salary cap (#2044), each read once per event and set a
 * contest picks from: the contests on an event covering the same slots share one read. The memo key
 * lists the slot definitions covered; it is only ever compared, never read back.
 */
export function readTiersOnce(
  tiers: Pick<SportEventTierService, 'countTiersOfSet' | 'salaryCaps'>,
): Pick<SportEventTierService, 'countTiersOfSet' | 'salaryCaps'> {
  const counts = new Map<string, Promise<number>>();
  const caps = new Map<string, Promise<Map<string, number>>>();
  return {
    countTiersOfSet: (sportEventId, choice) =>
      remember(counts, `${sportEventId} ${tierSetKey(choice)}`, () => tiers.countTiersOfSet(sportEventId, choice)),
    salaryCaps: (sportEventIds, choice) =>
      remember(caps, `${[...sportEventIds].sort().join(',')} ${tierSetKey(choice)}`, () => tiers.salaryCaps(sportEventIds, choice)),
  };
}

/** Which set a contest picks from, as a memo key. */
function tierSetKey(choice: ContestSetChoice): string {
  return `${choice.setKind} covering ${[...choice.coveredSlotDefinitionIds].sort().join(',')}`;
}
