import { getEvent, autoAssignEventSlotPrices, autoAssignEventSlotTiers, releaseEvent, updateEvent, type Client } from '@poolmaster/contract/sdk';
import type { PrismaClient } from '@prisma/client';
import { Sport } from '@poolmaster/shared/domain';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { raceSeason, type DescribedRunner, type TestRaceSeason } from '../support/test-data-races';
import { testDataLeague } from '../support/test-data-league';

/** A race's six drivers, by surname: the field a described race ranks in this order. */
export const RACE_DRIVERS = ['Larson', 'Byron', 'Bell', 'Blaney', 'Elliott', 'Hamlin'] as const;

/** The six drivers as a race's documents name them: each by surname, loaded with `suffix` after it. */
export function raceDrivers(suffix: string): DescribedRunner[] {
  return RACE_DRIVERS.map((driver) => ({ externalId: driver, name: `${driver} ${suffix}` }));
}

/**
 * Races of a league of the test's own (auto racing unless `sport` names another finish-position
 * sport), each with `field` on it (the six drivers, `raceDrivers`, unless given), loaded as test
 * data documents a few days ahead, `day` days after the first. Answers the Season and each race's
 * event id, in the order given.
 */
export async function loadedRaces(
  client: Client,
  database: PrismaClient,
  input: { leagueName: string; suffix: string; races: ReadonlyArray<{ externalId: string; name: string; day: number }>; sport?: Sport; field?: readonly DescribedRunner[] },
): Promise<{ season: TestRaceSeason; eventIds: string[] }> {
  const league = await testDataLeague(database, { sport: input.sport ?? Sport.AUTO_RACING, name: input.leagueName });
  const field = input.field ?? raceDrivers(input.suffix);
  const season = await raceSeason(database, league, input.races.map((race) => ({ ...race, field })));
  await season.load(client);
  const eventIds: string[] = [];
  for (const race of input.races) eventIds.push(await season.eventIdOf(client, race.externalId));
  return { season, eventIds };
}

/**
 * Releases a loaded race as a root admin sets one up through the API: its automatic lifecycle
 * held (the suite moves its status by hand), one driver a tier, and priced by the Standard
 * profile under `salaryCap` (its 50,000 unless given).
 */
export async function releaseRace(client: Client, eventId: string, salaryCap?: number): Promise<void> {
  expect((await updateEvent({ throwOnError: false, client, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
  const slotPath = await tierSetSlotPath(client, eventId);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client, path: slotPath, body: { tierSize: 1 } })).response?.status).toBe(200);
  const pricing = await standardPricingFor(client);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client, path: slotPath, body: { ...pricing, ...(salaryCap !== undefined && { salaryCap }) } })).response?.status).toBe(200);
  await releaseEvent({ client, path: { eventId } });
  expect((await getEvent({ client, path: { eventId } })).data.event.status).toBe('SCHEDULED');
}
