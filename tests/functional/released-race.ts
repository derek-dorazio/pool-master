import {
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createParticipant,
  getEvent,
  releaseEvent,
} from '@poolmaster/shared/generated/hey-api';
import type { Client } from '@poolmaster/shared/generated/hey-api/client';
import { createTestEvent } from './builders';
import { setFieldRows } from './field-rows';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { expectDefined } from '../support/expect-defined';

/** A race's six drivers, by surname: the field `releasedRace` ranks in this order. */
export const RACE_DRIVERS = ['Larson', 'Byron', 'Bell', 'Blaney', 'Elliott', 'Hamlin'] as const;

/** The six drivers in `sportLeagueId`, each named with `suffix`, made through the API. Answers their ids in `RACE_DRIVERS` order. */
export async function raceDrivers(client: Client, sportLeagueId: string, suffix: string): Promise<string[]> {
  const ids: string[] = [];
  for (const driver of RACE_DRIVERS) {
    const participant = await createParticipant({ client, body: { sportLeagueId, participantType: 'INDIVIDUAL', name: `${driver} ${suffix}` } });
    ids.push(expectDefined(participant.data, `driver ${driver}`).participant.id);
  }
  return ids;
}

/**
 * A released test race of the drivers (`raceDrivers`, named with the same `suffix`), as a root
 * admin sets one up through the API: ranked in `RACE_DRIVERS` order, one driver a tier, and priced
 * by the Standard profile under `salaryCap` (its 50,000 unless given). Answers the event's id.
 */
export async function releasedRace(client: Client, race: {
  sportLeagueId: string;
  championshipYear: number;
  name: string;
  startDate: string;
  driverIds: readonly string[];
  suffix: string;
  salaryCap?: number;
}): Promise<string> {
  const made = await createTestEvent({
    client,
    body: { sportLeagueId: race.sportLeagueId, championshipYear: race.championshipYear, name: race.name, startDate: race.startDate, autoLifecycleEnabled: false },
  });
  const eventId = expectDefined(made.data, `race ${race.name}`).event.id;
  expect((await addEventParticipants({ client, path: { eventId }, body: { participantIds: [...race.driverIds] } })).data.added).toBe(RACE_DRIVERS.length);
  const upload = await setFieldRows({
    client,
    path: { eventId },
    body: { rows: RACE_DRIVERS.map((driver, index) => ({ playerName: `${driver} ${race.suffix}`, ranking: index + 1 })) },
  });
  expect(upload.response?.status).toBe(200);
  const slotPath = await tierSetSlotPath(client, eventId);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client, path: slotPath, body: { tierSize: 1 } })).response?.status).toBe(200);
  const pricing = await standardPricingFor(client);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client, path: slotPath, body: { ...pricing, ...(race.salaryCap !== undefined && { salaryCap: race.salaryCap }) } })).response?.status).toBe(200);
  await releaseEvent({ client, path: { eventId } });
  expect((await getEvent({ client, path: { eventId } })).data.event.status).toBe('SCHEDULED');
  return eventId;
}
