import { randomUUID } from 'node:crypto';
import type {
  SportEventCreate,
  SportEventRepository,
  SportEventRoundRepository,
  SportEventRoundSchedule,
  SportEventSlotTierDefinition,
  SportEventSlotTierRepository,
} from '@poolmaster/shared/db';
import { previousSeasonIds, SPORT_EVENT_INITIAL_STATUS, type SportEventStatus, type SportEvent } from '@poolmaster/shared/domain';
import { expectDefined } from './expect-defined';
import { moveEventStatus } from './sport-event-status';
import { linkTestSlot } from './test-slots';

// One-row fixtures over the catalog repositories' batch writes (#1253), for tests that set up
// a single event, or one event's rounds or tiers.

/** A test event to create, and the status it should stand in: a draft when none is named. */
export type SportEventRowCreate = SportEventCreate & { status?: SportEventStatus };

/** One event, created through the repository's batch insert and taken to its status by the owner's moves. */
export async function createSportEventRow(events: SportEventRepository, { status, ...input }: SportEventRowCreate): Promise<SportEvent> {
  const [event] = await events.createMany([input], newEventIds(1));
  const created = expectDefined(event, 'created sport event');
  if (status === undefined || status === SPORT_EVENT_INITIAL_STATUS) return created;
  await moveEventStatus(events, created.id, status);
  return expectDefined((await events.findContestEvents([created.id])).at(0), 'moved sport event');
}

/**
 * New ids for events test data creates below the API, with no follow-up jobs: a test that needs an
 * event's locks runs the lock-time writer itself (`tests/support/lock-rows.ts`).
 */
export function newEventIds(count: number): { ids: string[]; jobs: [] } {
  return { ids: Array.from({ length: count }, () => randomUUID()), jobs: [] };
}

/**
 * One event's rounds, all played in its one slot (#2006): the event's own, else a slot the sync
 * keeps, linked to it now (an event a test made below the API has none), so it stays no test event.
 */
export async function createRoundRows(
  prisma: Parameters<typeof linkTestSlot>[0],
  rounds: SportEventRoundRepository,
  event: { id: string; sportLeagueSeasonId: string; startDate: Date },
  schedule: readonly SportEventRoundSchedule[],
): Promise<void> {
  const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  if (slots.length > 1) throw new Error(`Sport event ${event.id} has ${String(slots.length)} slots; createRoundRows places rounds in one.`);
  const seasonSlotId = slots.length === 1 ? slots[0].sportLeagueSeasonCompetitionSlotId : await linkTestSlot(prisma, event, false);
  await rounds.createMany(schedule.map((round) => ({ sportEventId: event.id, seasonSlotId, ...round })));
}

/** One event slot's tiers (#2044). */
export function createTierRows(tiers: SportEventSlotTierRepository, sportEventSlotId: string, definitions: readonly SportEventSlotTierDefinition[]): Promise<void> {
  return tiers.createMany(definitions.map((tier) => ({ sportEventSlotId, ...tier })));
}

/**
 * The in-memory fakes' `findPreviousEditionIds`: the events in the league's previous Season (by
 * championship year, over the Seasons the given events name) on any of the event's slot definitions,
 * as the repository reads them from the Season slots. A known difference from the repository: the
 * fake learns a league's Seasons only from the events given, so a Season holding no event is
 * invisible here, and an edition two Seasons back can stand in where the repository finds none.
 * Write no test that relies on that gap.
 */
export function previousEditionIdsAmong(events: readonly SportEvent[], sportEventId: string): string[] {
  const event = events.find((row) => row.id === sportEventId);
  if (event === undefined) return [];
  const league = events.filter((row) => row.sportLeagueId === event.sportLeagueId);
  const seasons = [...new Map(league.map((row) => [row.sportLeagueSeasonId, { id: row.sportLeagueSeasonId, sportLeagueId: row.sportLeagueId, championshipYear: row.championshipYear }])).values()];
  const previousSeasonId = previousSeasonIds(seasons).get(event.sportLeagueSeasonId);
  const definitionIds = new Set(event.slotDefinitions.map((definition) => definition.id));
  return league
    .filter((row) => row.sportLeagueSeasonId === previousSeasonId && row.slotDefinitions.some((definition) => definitionIds.has(definition.id)))
    .map((row) => row.id)
    .sort();
}
