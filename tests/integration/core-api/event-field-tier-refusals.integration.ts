/**
 * A root admin's field and tier saves on a draft event refused over HTTP against real Postgres
 * (#2683): each refusal answers its code and leaves the field and tiers as they were. The event is
 * a draft PGA TOUR golf event with one ranked golfer on its field and its one slot, inserted as the
 * sync would make it; every save goes through the routes.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, ParticipantType, Sport, SportEventStatus, TierSetKind, ProviderCode } from '@poolmaster/shared/domain';
import { contestOnEvents, entrySlotsCreate } from '../../support/contest-rows';
import { freshEventEdition, mapEventToProvider } from '../../support/event-edition';
import { participantLeagueIdForSport } from '../../support/participant-league';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
  withoutJsonBodyHeaders,
} from '../helpers';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { createSlottedEvent } from '../../support/slotted-events';
import { eventOnNoSlot } from '../../support/unreachable-states';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const errorOf = (response: { statusCode: number; json: () => unknown }) => [response.statusCode, zErrorEnvelope.parse(response.json()).error.code];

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
async function draftGolfEvent(admin: TestUserResult, { slotted = true, synced = false }: { slotted?: boolean; synced?: boolean } = {}) {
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
  const golfer = await prisma.participant.create({ data: { sportLeagueId: await participantLeagueIdForSport(prisma, Sport.GOLF), participantType: ParticipantType.INDIVIDUAL, name: 'Refusal Golfer' }, select: { id: true } });
  const entry = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id, ranking: 1, seedNumber: 1 }, select: { id: true } });
  const slotRoute = (path: string) => `/api/v1/events/${event.id}/slots/${seasonSlotId ?? randomUUID()}/${path}`;
  if (slotted) {
    const tiers = await getApp().inject({ method: 'PUT', url: slotRoute('tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'A', tierNumber: 1 }, { tierKey: 'B', tierNumber: 2 }] } });
    expect([tiers.statusCode, tiers.statusCode === 200 ? '' : tiers.body]).toEqual([200, '']);
  }
  return { event, entryId: entry.id, slotRoute };
}

/** The field and its tier set as stored, to show a refused save changed nothing. */
async function fieldAndTiers(sportEventId: string) {
  const prisma = getPrisma();
  const [field, tiers, valuations] = await Promise.all([
    prisma.sportEventParticipant.findMany({ where: { sportEventId }, select: { id: true, seedNumber: true, status: true } }),
    prisma.sportEventSlotTier.findMany({ where: { slot: { sportEventId }, setKind: TierSetKind.FIELD }, select: { tierKey: true }, orderBy: { tierNumber: 'asc' } }),
    prisma.sportEventSlotParticipantValuation.findMany({ where: { sportEventId, setKind: TierSetKind.FIELD }, select: { sportEventParticipantId: true, tier: { select: { tierKey: true } }, tierAssignedSource: true, price: true } }),
  ]);
  return { field, tiers, valuations };
}

describe('a root admin\'s field saves refused (#2683)', () => {
  it('refuses, on a synced event, a seed its feed states with 409 FIELD_ROW_VALUE_FROM_FEED, a clear of it with 409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR and any entry with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED, writing nothing (#3286)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin, { synced: true });
    const before = await fieldAndTiers(event.id);
    const patch = (payload: Record<string, unknown>) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload });

    expect(errorOf(await patch({ note: 'The league reseeded him.', participants: [{ sportEventParticipantId: entryId, seedNumber: 2 }] }))).toEqual([409, 'FIELD_ROW_VALUE_FROM_FEED']);
    expect(errorOf(await patch({ note: 'The league dropped his seed.', participants: [{ sportEventParticipantId: entryId, seedNumber: null }] }))).toEqual([409, 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR']);
    expect(errorOf(await patch({ note: null, participants: [{ sportEventParticipantId: entryId, oddsToWin: 25 }] }))).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
    await expect(getPrisma().adminOverride.count({ where: { sportEventParticipantId: entryId } })).resolves.toBe(0);
  });

  it('refuses a save naming a row not on the event\'s field with 404 EVENT_PARTICIPANT_NOT_FOUND, and a move into a tier the set lacks with 422 UNKNOWN_TIER_KEY', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin);
    const before = await fieldAndTiers(event.id);
    const patch = (participants: unknown[]) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { participants, note: null } });

    expect(errorOf(await patch([{ sportEventParticipantId: randomUUID(), ranking: 3 }]))).toEqual([404, 'EVENT_PARTICIPANT_NOT_FOUND']);
    expect(errorOf(await patch([{ sportEventParticipantId: entryId, tierKey: 'Z' }]))).toEqual([422, 'UNKNOWN_TIER_KEY']);
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
  });

  it('refuses a price on an event covering no Season slot with 409 SPORT_EVENT_HAS_NO_SLOT: it has no set to price', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin, { slotted: false });

    const refused = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note: null, participants: [{ sportEventParticipantId: entryId, price: 9000 }] } });

    expect(errorOf(refused)).toEqual([409, 'SPORT_EVENT_HAS_NO_SLOT']);
  });

  it('refuses to remove a field row an entry picked with 409 EVENT_PARTICIPANT_HAS_PICKS, and one not on the event with 404 EVENT_PARTICIPANT_NOT_FOUND', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin);
    const prisma = getPrisma();
    const owner = await createTestUser();
    const suffix = randomUUID().slice(0, 8);
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `RFS${suffix.toUpperCase()}`, name: `Refusal League ${suffix}`, iconKey: 'TROPHY' } });
    const squad = await prisma.squad.create({ data: { leagueId: league.id, name: `Refusal Squad ${suffix}`, createdBy: owner.user.id } });
    const contest = await prisma.contest.create({ data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Refusal Contest ${suffix}`, status: ContestStatus.OPEN, contestType: ContestType.TIERED } });
    const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Entry', slots: await entrySlotsCreate(prisma, contest.id, { status: 'DRAFT', submittedAt: null }) } });
    await prisma.contestEntryPick.create({ data: { entryId: entry.id, sportEventParticipantId: entryId } });
    const remove = (rowId: string) => getApp().inject({ method: 'DELETE', url: `/api/v1/events/${event.id}/participants/${rowId}`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect(errorOf(await remove(entryId))).toEqual([409, 'EVENT_PARTICIPANT_HAS_PICKS']);
    expect(errorOf(await remove(randomUUID()))).toEqual([404, 'EVENT_PARTICIPANT_NOT_FOUND']);
    await expect(prisma.sportEventParticipant.count({ where: { id: entryId } })).resolves.toBe(1);
  });
});

describe('a root admin\'s tier saves refused (#2683)', () => {
  it('refuses new tiers whose reassignOrphansTo names none of them with 422 REASSIGN_TARGET_TIER_NOT_FOUND', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, slotRoute } = await draftGolfEvent(admin);
    const before = await fieldAndTiers(event.id);

    const refused = await getApp().inject({ method: 'PUT', url: slotRoute('tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'A', tierNumber: 1 }], reassignOrphansTo: 'Z' } });

    expect(errorOf(refused)).toEqual([422, 'REASSIGN_TARGET_TIER_NOT_FOUND']);
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
  });

  it('refuses new tiers that drop a tier a golfer was placed in by hand with 409 TIER_REPLACE_WOULD_ORPHAN_ASSIGNMENTS, and saves them once reassignOrphansTo names where the golfer goes', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId, slotRoute } = await draftGolfEvent(admin);
    const placed = await getApp().inject({ method: 'PUT', url: slotRoute('tiers/assignments'), headers: admin.headers, payload: { assignments: [{ sportEventParticipantId: entryId, tierKey: 'B', tierOrderIndex: 0 }] } });
    expect([placed.statusCode, placed.statusCode === 200 ? '' : placed.body]).toEqual([200, '']);
    const before = await fieldAndTiers(event.id);
    const save = (body: Record<string, unknown>) => getApp().inject({ method: 'PUT', url: slotRoute('tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'A', tierNumber: 1 }], ...body } });

    expect(errorOf(await save({}))).toEqual([409, 'TIER_REPLACE_WOULD_ORPHAN_ASSIGNMENTS']);
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);

    expect((await save({ reassignOrphansTo: 'A' })).statusCode).toBe(200);
    await expect(fieldAndTiers(event.id)).resolves.toMatchObject({ tiers: [{ tierKey: 'A' }], valuations: [{ sportEventParticipantId: entryId, tier: { tierKey: 'A' } }] });
  });

  it('refuses a drag-and-drop save into a tier the set lacks with 422 UNKNOWN_TIER_KEY, and of a row not on the field with 404 EVENT_PARTICIPANT_NOT_FOUND', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId, slotRoute } = await draftGolfEvent(admin);
    const before = await fieldAndTiers(event.id);
    const assign = (assignments: unknown[]) => getApp().inject({ method: 'PUT', url: slotRoute('tiers/assignments'), headers: admin.headers, payload: { assignments } });

    expect(errorOf(await assign([{ sportEventParticipantId: entryId, tierKey: 'Z', tierOrderIndex: 0 }]))).toEqual([422, 'UNKNOWN_TIER_KEY']);
    expect(errorOf(await assign([{ sportEventParticipantId: randomUUID(), tierKey: 'A', tierOrderIndex: 0 }]))).toEqual([404, 'EVENT_PARTICIPANT_NOT_FOUND']);
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
  });
});
