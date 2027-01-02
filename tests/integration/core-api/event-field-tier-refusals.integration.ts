/**
 * A root admin's field and tier saves on a draft event refused over HTTP against real Postgres
 * (#2683): each refusal answers its code and leaves the field and tiers as they were. The event is
 * a draft PGA TOUR golf event with one ranked golfer on its field and its one slot, inserted as the
 * sync would make it; every save goes through the routes.
 */
import { refusedFieldOf } from '@poolmaster/contract/error-details';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, TierSetKind } from '@poolmaster/shared/domain';
import { contestOnEvents, entrySlotsCreate } from '../../support/contest-rows';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { draftGolfEvent } from '../draft-golf-event';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const errorOf = (response: { statusCode: number; json: () => unknown }) => [response.statusCode, zErrorEnvelope.parse(response.json()).error.code];

/** The field and its tier set as stored, to show a refused save changed nothing. */
async function fieldAndTiers(sportEventId: string) {
  const prisma = getPrisma();
  const [field, tiers, valuations] = await Promise.all([
    prisma.sportEventParticipant.findMany({ where: { sportEventId }, select: { id: true, seedNumber: true, status: true } }),
    prisma.sportEventSlotTier.findMany({ where: { slot: { sportEventId }, setKind: TierSetKind.FIELD }, select: { tierKey: true }, orderBy: { tierNumber: 'asc' } }),
    prisma.sportEventSlotParticipantValuation.findMany({ where: { sportEventId, setKind: TierSetKind.FIELD }, select: { sportEventParticipantId: true, tier: { select: { tierKey: true } }, tierAssignedSource: true } }),
  ]);
  return { field, tiers, valuations };
}

describe('a root admin\'s field saves refused (#2683)', () => {
  it('refuses, on a synced event, a seed its feed states with 409 FIELD_ROW_VALUE_FROM_FEED, a clear of it with 422 ADMIN_OVERRIDE_REMOVE_TO_CLEAR and any entry with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED, writing nothing (#3286)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin, { synced: true });
    const before = await fieldAndTiers(event.id);
    const patch = (payload: Record<string, unknown>) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload });

    expect(errorOf(await patch({ note: 'The league reseeded him.', participants: [{ sportEventParticipantId: entryId, seedNumber: 2 }] }))).toEqual([409, 'FIELD_ROW_VALUE_FROM_FEED']);
    expect(errorOf(await patch({ note: 'The league dropped his seed.', participants: [{ sportEventParticipantId: entryId, seedNumber: null }] }))).toEqual([422, 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR']);
    const unnoted = await patch({ note: null, participants: [{ sportEventParticipantId: entryId, oddsToWin: 25 }] });
    expect(errorOf(unnoted)).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect(refusedFieldOf(unnoted.json<ErrorEnvelope>().error)).toBe('note');
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
    await expect(getPrisma().adminOverride.count({ where: { sportEventParticipantId: entryId } })).resolves.toBe(0);
  });

  it('refuses a field save whose note comes with no new value with 422 ADMIN_OVERRIDE_NOTE_UNUSED, naming the note, writing nothing (#4653)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin, { synced: true });
    const patch = (note: string) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note, participants: [{ sportEventParticipantId: entryId, oddsToWin: 25 }] } });
    expect((await patch('The tour published his odds.')).statusCode).toBe(200);
    const saved = await fieldAndTiers(event.id);

    const noted = await patch('Checked again today.');

    expect(errorOf(noted)).toEqual([422, 'ADMIN_OVERRIDE_NOTE_UNUSED']);
    expect(refusedFieldOf(noted.json<ErrorEnvelope>().error)).toBe('note');
    await expect(fieldAndTiers(event.id)).resolves.toEqual(saved);
    await expect(getPrisma().adminOverride.count({ where: { sportEventParticipantId: entryId } })).resolves.toBe(1);
  });

  it('refuses a save naming a row not on the event\'s field with 404 EVENT_PARTICIPANT_NOT_FOUND, and a move into a tier the set lacks with 422 UNKNOWN_TIER_KEY', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin);
    const before = await fieldAndTiers(event.id);
    const patch = (participants: unknown[]) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { participants, note: 'The tour posted it.' } });

    expect(errorOf(await patch([{ sportEventParticipantId: randomUUID(), ranking: 3 }]))).toEqual([404, 'EVENT_PARTICIPANT_NOT_FOUND']);
    expect(errorOf(await patch([{ sportEventParticipantId: entryId, tierKey: 'Z' }]))).toEqual([422, 'UNKNOWN_TIER_KEY']);
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
  });

  it('refuses a tier on an event covering no Season slot with 409 SPORT_EVENT_HAS_NO_SLOT: it has no set to tier', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin, { slotted: false });

    const refused = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note: null, participants: [{ sportEventParticipantId: entryId, tierKey: 'A' }] } });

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
  it('saves new tiers that drop the tier a golfer was placed in by hand, refusing nothing: the golfer is placed with the field in the tiers kept (#3287)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId, slotRoute } = await draftGolfEvent(admin);
    const placed = await getApp().inject({ method: 'PUT', url: slotRoute('tiers/assignments'), headers: admin.headers, payload: { note: 'The tour posted it.', assignments: [{ sportEventParticipantId: entryId, tierKey: 'B', tierOrderIndex: 0 }] } });
    expect([placed.statusCode, placed.statusCode === 200 ? '' : placed.body]).toEqual([200, '']);

    const saved = await getApp().inject({ method: 'PUT', url: slotRoute('tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'A', tierNumber: 1 }] } });

    expect([saved.statusCode, saved.statusCode === 200 ? '' : saved.body]).toEqual([200, '']);
    await expect(fieldAndTiers(event.id)).resolves.toMatchObject({ tiers: [{ tierKey: 'A' }], valuations: [{ sportEventParticipantId: entryId, tier: { tierKey: 'A' } }] });
  });

  it('refuses a drag-and-drop save into a tier the set lacks with 422 UNKNOWN_TIER_KEY, and of a row not on the field with 404 EVENT_PARTICIPANT_NOT_FOUND', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId, slotRoute } = await draftGolfEvent(admin);
    const before = await fieldAndTiers(event.id);
    const assign = (assignments: unknown[]) => getApp().inject({ method: 'PUT', url: slotRoute('tiers/assignments'), headers: admin.headers, payload: { note: null, assignments } });

    expect(errorOf(await assign([{ sportEventParticipantId: entryId, tierKey: 'Z', tierOrderIndex: 0 }]))).toEqual([422, 'UNKNOWN_TIER_KEY']);
    expect(errorOf(await assign([{ sportEventParticipantId: randomUUID(), tierKey: 'A', tierOrderIndex: 0 }]))).toEqual([404, 'EVENT_PARTICIPANT_NOT_FOUND']);
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
  });

  it('refuses a drag-and-drop move to another tier with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED, naming the request\'s note, writing nothing (#4637)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId, slotRoute } = await draftGolfEvent(admin);
    const before = await fieldAndTiers(event.id);

    const unnoted = await getApp().inject({ method: 'PUT', url: slotRoute('tiers/assignments'), headers: admin.headers, payload: { note: null, assignments: [{ sportEventParticipantId: entryId, tierKey: 'B', tierOrderIndex: 0 }] } });

    expect(errorOf(unnoted)).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect(refusedFieldOf(unnoted.json<ErrorEnvelope>().error)).toBe('note');
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
  });

  it('refuses a drag-and-drop save that moves no golfer but carries a note with 422 ADMIN_OVERRIDE_NOTE_UNUSED, naming the note, writing nothing (#4653)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId, slotRoute } = await draftGolfEvent(admin);
    const assign = (note: string) => getApp().inject({ method: 'PUT', url: slotRoute('tiers/assignments'), headers: admin.headers, payload: { note, assignments: [{ sportEventParticipantId: entryId, tierKey: 'B', tierOrderIndex: 0 }] } });
    expect((await assign('The tour posted it.')).statusCode).toBe(200);
    const saved = await fieldAndTiers(event.id);

    const noted = await assign('Checked again today.');

    expect(errorOf(noted)).toEqual([422, 'ADMIN_OVERRIDE_NOTE_UNUSED']);
    expect(refusedFieldOf(noted.json<ErrorEnvelope>().error)).toBe('note');
    await expect(fieldAndTiers(event.id)).resolves.toEqual(saved);
  });

  it('refuses a hand tier move, dragged or saved in the grid, for a golfer out of the field with 409 FIELD_ROW_NOT_IN_FIELD, writing nothing: a withdrawn row keeps the tier it had (#3708)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId, slotRoute } = await draftGolfEvent(admin);
    await getPrisma().sportEventParticipant.update({ where: { id: entryId }, data: { status: 'WITHDRAWN' } });
    const before = await fieldAndTiers(event.id);

    const moved = await getApp().inject({ method: 'PUT', url: slotRoute('tiers/assignments'), headers: admin.headers, payload: { note: null, assignments: [{ sportEventParticipantId: entryId, tierKey: 'B', tierOrderIndex: 0 }] } });
    const saved = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note: null, participants: [{ sportEventParticipantId: entryId, tierKey: 'B' }] } });

    expect(errorOf(moved)).toEqual([409, 'FIELD_ROW_NOT_IN_FIELD']);
    expect(errorOf(saved)).toEqual([409, 'FIELD_ROW_NOT_IN_FIELD']);
    await expect(fieldAndTiers(event.id)).resolves.toEqual(before);
  });
});
