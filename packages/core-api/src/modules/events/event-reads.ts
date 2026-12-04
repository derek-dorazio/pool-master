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

import type { SportEventRoundMatchRepository, SportEventRepository } from '@poolmaster/shared/db';
import type { SportEvent, SportEventRoundMatch } from '@poolmaster/shared/domain';
import type { SportEventTierGroup, SportEventTierService, TierSetChoice } from './sport-event-tier-service';

/** `load`, read once per key: later calls for the key share the first call's answer. */
export function readOncePerKey<T>(load: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const answers = new Map<string, Promise<T>>();
  return (key) => remember(answers, key, () => load(key));
}

/**
 * `readOncePerKey` for a read that takes more than its key: later calls for the key share the
 * first call's answer. Only for a wrapper whose other arguments are the same for a key all its life,
 * such as one contest's covered slots of an event.
 */
export function readOncePerFirstKey<Rest extends unknown[], T>(load: (key: string, ...rest: Rest) => Promise<T>): (key: string, ...rest: Rest) => Promise<T> {
  const answers = new Map<string, Promise<T>>();
  return (key, ...rest) => remember(answers, key, () => load(key, ...rest));
}

/**
 * The events, each read once: an event already read, or one of `known`, is not read again, and
 * the rest are read together. Answers in the order asked, leaving out the events not found.
 */
export function readEventsOnce(
  source: Pick<SportEventRepository, 'findByIds'>,
  known: readonly SportEvent[] = [],
): Pick<SportEventRepository, 'findByIds'> {
  const answers = new Map<string, Promise<SportEvent | undefined>>(
    known.map((sportEvent) => [sportEvent.id, Promise.resolve(sportEvent)]),
  );
  return {
    findByIds: async (ids) => {
      const sportEvents = await Promise.all(readTogether(answers, ids, async (missing) => {
        const found = new Map((await source.findByIds(missing)).map((sportEvent) => [sportEvent.id, sportEvent]));
        return (id) => found.get(id);
      }));
      return sportEvents.filter((sportEvent): sportEvent is SportEvent => sportEvent !== undefined);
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
  const answers = new Map<string, Promise<SportEventRoundMatch[]>>();
  const findBySportEvents = async (ids: readonly string[]): Promise<SportEventRoundMatch[]> => {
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
 * A set's tiers (#2044), read once per event and set a contest picks from: the contests on an event
 * covering the same slots share one read. The memo key lists the slot definitions covered; it is
 * only ever compared, never read back.
 */
export function readTiersOnce(
  tiers: Pick<SportEventTierService, 'getEffectiveTiersForSportEvent' | 'salaryCaps'>,
): Pick<SportEventTierService, 'getEffectiveTiersForSportEvent' | 'salaryCaps'> {
  const answers = new Map<string, Promise<SportEventTierGroup[]>>();
  const caps = new Map<string, Promise<Map<string, number>>>();
  return {
    getEffectiveTiersForSportEvent: (sportEventId, choice) =>
      remember(answers, `${sportEventId} ${tierSetKey(choice)}`, () => tiers.getEffectiveTiersForSportEvent(sportEventId, choice)),
    salaryCaps: (sportEventIds, choice) =>
      remember(caps, `${[...sportEventIds].sort().join(',')} ${tierSetKey(choice)}`, () => tiers.salaryCaps(sportEventIds, choice)),
  };
}

/** Which set a tier read asks for, as a memo key. */
function tierSetKey(choice: TierSetChoice | undefined): string {
  if (choice !== undefined && 'seasonSlotId' in choice) return `slot ${choice.seasonSlotId}`;
  if (choice !== undefined && 'coveredSlotDefinitionIds' in choice) return `${choice.setKind} covering ${[...choice.coveredSlotDefinitionIds].sort().join(',')}`;
  return 'tier-set slot';
}
