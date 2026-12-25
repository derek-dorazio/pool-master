/**
 * A draft PGA TOUR golf event with one ranked, seeded golfer on its field, inserted as the sync
 * would make it, for the field routes' integration tests (#2683, #3286).
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ParticipantType, ProviderCode, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { freshEventEdition, mapEventToProvider } from '../support/event-edition';
import { participantLeagueIdForSport } from '../support/participant-league';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { syncLeagueTo } from '../support/league-sync';
import { sportPlay } from '../support/sport-play';
import { sportRowKeys } from '../support/sport-rows';
import { createSlottedEvent } from '../support/slotted-events';
import { eventOnNoSlot } from '../support/unreachable-states';
import { getApp, getPrisma, type TestUserResult } from './helpers';

/** A golf sport league of its own, synced from BALLDONTLIE's PGA TOUR, as a migration's league is. */
async function syncedGolfLeague(): Promise<string> {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {}, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: sport.id, name: `Refusal Tour ${randomUUID()}` },
    select: { id: true },
  });
  await syncLeagueTo(prisma, league.id, 'pga');
  return league.id;
}

/**
 * A draft PGA TOUR event with one ranked golfer on its field, on one slot unless `slotted` is
 * false; with `synced`, an event of a synced league kept under the feed's id for it. Its slot's set has tiers A and B, the golfer placed
 * in A by the tiers save.
 */
export async function draftGolfEvent(admin: TestUserResult, { slotted = true, synced = false }: { slotted?: boolean; synced?: boolean } = {}) {
  const prisma = getPrisma();
  const edition = await freshEventEdition(prisma, synced ? { sport: Sport.GOLF, sportLeagueId: await syncedGolfLeague() } : { onPgaTour: true });
  const name = `Refusal Open ${randomUUID().slice(0, 8)}`;
  const startsAt = new Date('2099-04-20T15:00:00.000Z');
  // A synced event plays a slot the sync keeps; any other, a test slot.
  const event = slotted
    ? await createSlottedEvent(prisma, { ...edition, name, status: SportEventStatus.DRAFT, slots: [{ startsAt }], isTestData: !synced })
    : await eventOnNoSlot(prisma, { ...edition, name, startDate: startsAt, status: SportEventStatus.DRAFT });
  if (synced) await mapEventToProvider(prisma, event.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: `refusal-${randomUUID()}` });
  const seasonSlotId = slotted ? (await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId : null;
  const golfer = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: await participantLeagueIdForSport(prisma, Sport.GOLF), participantType: ParticipantType.INDIVIDUAL, name: 'Refusal Golfer' }, select: { id: true } });
  const entry = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id, ranking: 1, seedNumber: 1 }, select: { id: true } });
  const slotRoute = (path: string) => `/api/v1/events/${event.id}/slots/${seasonSlotId ?? randomUUID()}/${path}`;
  if (slotted) {
    const tiers = await getApp().inject({ method: 'PUT', url: slotRoute('tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'A', tierNumber: 1 }, { tierKey: 'B', tierNumber: 2 }] } });
    expect([tiers.statusCode, tiers.statusCode === 200 ? '' : tiers.body]).toEqual([200, '']);
  }
  return { event, entryId: entry.id, slotRoute };
}

