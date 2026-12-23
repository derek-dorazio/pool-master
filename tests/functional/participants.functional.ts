import { deleteTestSportLeagues, testSlotId } from '../support/test-slots';
import { randomUUID } from 'node:crypto';
import { createParticipant, deleteTestSlot, updateParticipant, type UpdateParticipantResponses } from '@poolmaster/contract/sdk';
import { syncLeagueTo } from '../support/league-sync';
import { insertTestSportLeague } from '../support/test-sport-league';
import { Sport } from '@poolmaster/shared/domain';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { sportRowKeys } from '../support/sport-rows';
import { sportPlay } from '../support/sport-play';

// #235 — participant writes are root-admin only (A10: authority from the token claim). Before
// this slice any authenticated user could create or rename a shared catalog participant.

const createdParticipantIds: string[] = [];
const createdSportLeagueIds: string[] = [];

/** A golf tour of the run's own, which each participant here belongs to (#1853). */
/** A golf league of the test's own, synced from BALLDONTLIE's PGA TOUR: a participant made with a feed id is one a feed writes. */
async function syncedGolfTourId(): Promise<string> {
  const { id } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.GOLF, name: `FAPI Synced Tour ${randomUUID()}` });
  createdSportLeagueIds.push(id);
  await syncLeagueTo(getFunctionalPrisma(), id, 'pga');
  return id;
}

async function golfTourId(): Promise<string> {
  const database = getFunctionalPrisma();
  const sport = await database.sport.upsert({
    where: { sport: 'GOLF' },
    create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
    update: {},
  });
  const tour = await database.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(database)), ...sportPlay(sport.sport), sportId: sport.id, name: `FAPI Tour ${randomUUID()}` } });
  createdSportLeagueIds.push(tour.id);
  return tour.id;
}

afterEach(async () => {
  const database = getFunctionalPrisma();
  // A participant's overrides of its own facts restrict its delete (#3285): they go first.
  await database.adminOverride.deleteMany({ where: { participant: { OR: [{ id: { in: createdParticipantIds } }, { sportLeagueId: { in: createdSportLeagueIds } }] } } });
  await database.participantProviderMapping.deleteMany({ where: { sportLeagueId: { in: createdSportLeagueIds } } });
  await database.participant.deleteMany({ where: { OR: [{ id: { in: createdParticipantIds.splice(0) } }, { sportLeagueId: { in: createdSportLeagueIds } }] } });
  await deleteTestSportLeagues(database, createdSportLeagueIds.splice(0));
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Participants', () => {
  it('refuses participant create and update to a user without the root-admin claim', async () => {
    const sportLeagueId = await golfTourId();
    const existing = await getFunctionalPrisma().participant.create({
      data: { sportLeagueId, name: `FAPI Existing ${randomUUID()}`, participantType: 'INDIVIDUAL' },
    });
    createdParticipantIds.push(existing.id);
    const user = await buildRegisteredUser({ displayName: 'Participant Write Denial User' });

    const created = await createParticipant({
      throwOnError: false,
      client: user.client,
      body: { sportLeagueId, name: 'Should Not Exist', participantType: 'INDIVIDUAL' },
    });
    expectFunctionalError(created, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });

    const updated = await updateParticipant({
      throwOnError: false,
      client: user.client,
      path: { id: existing.id },
      body: { name: 'Renamed By Anyone' },
    });
    expectFunctionalError(updated, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });

    const unchanged = await getFunctionalPrisma().participant.findUniqueOrThrow({ where: { id: existing.id } });
    expect(unchanged.name).toBe(existing.name);
    await expect(getFunctionalPrisma().participant.count({ where: { name: 'Should Not Exist' } })).resolves.toBe(0);
  });

  it('lets a root admin create a participant with its feed id, then correct its name with a note, opening a standing correction in the admin\'s name (#3285)', async () => {
    const sportLeagueId = await syncedGolfTourId();
    const admin = await buildRegisteredUser({ displayName: 'Participant Write Root Admin' });
    await promoteToRootAdmin(admin);
    const name = `FAPI Created ${randomUUID()}`;

    const created = await createParticipant({
      throwOnError: false,
      client: admin.client,
      body: { sportLeagueId, name, participantType: 'INDIVIDUAL', feedId: `fapi-${randomUUID()}` },
    });
    expect(created.response?.status).toBe(201);
    const participantId = created.data?.participant.id as string;
    createdParticipantIds.push(participantId);
    expect(created.data?.participant).toMatchObject({ name, sportLeagueId, ranking: null });

    const updated = await updateParticipant({
      throwOnError: false,
      client: admin.client,
      path: { id: participantId },
      body: { name: `${name} (renamed)`, note: 'The tour spells it so.' },
    });
    expect(updated.response?.status).toBe(200);
    expect(updated.data?.participant.name).toBe(`${name} (renamed)`);
    await expect(getFunctionalPrisma().adminOverride.findMany({ where: { participantId }, select: { fact: true, kind: true, status: true, enteredByUserId: true, note: true } })).resolves.toEqual([
      { fact: 'PARTICIPANT_NAME', kind: 'CORRECTION', status: 'OPEN', enteredByUserId: admin.userId, note: 'The tour spells it so.' },
    ]);
  });

  it('refuses a root admin\'s correction of a fed participant\'s name, nationality or status with no note with 422, and one that changes nothing with 409, writing nothing either time, and leaves a held name out of an edit that changes the short name (#3285)', async () => {
    const sportLeagueId = await syncedGolfTourId();
    const admin = await buildRegisteredUser({ displayName: 'Participant Correction Root Admin' });
    await promoteToRootAdmin(admin);
    const name = `FAPI Correct ${randomUUID()}`;
    const created = await createParticipant({ client: admin.client, body: { sportLeagueId, name, participantType: 'INDIVIDUAL', feedId: `fapi-${randomUUID()}` } });
    const participantId = created.data.participant.id;
    createdParticipantIds.push(participantId);
    const update = (body: { name?: string; shortName?: string; nationality?: string; status?: 'ACTIVE' | 'INACTIVE'; note?: string }) => updateParticipant({ throwOnError: false, client: admin.client, path: { id: participantId }, body });

    expectFunctionalError(await update({ nationality: 'USA' }), { status: 422, code: 'ADMIN_OVERRIDE_NOTE_REQUIRED' });
    expectFunctionalError(await update({ name, status: 'ACTIVE', note: 'No change.' }), { status: 409, code: 'ADMIN_OVERRIDE_SAME_AS_FEED' });
    // A held name beside another field's change is left out: the short name is written, needing no note.
    const beside = await update({ name, shortName: 'Short' });
    expect([beside.response?.status, beside.data?.participant.shortName]).toEqual([200, 'Short']);
    await expect(getFunctionalPrisma().participant.findUniqueOrThrow({ where: { id: participantId }, select: { name: true, nationality: true, status: true } })).resolves.toEqual({ name, nationality: null, status: 'ACTIVE' });
    await expect(getFunctionalPrisma().adminOverride.count({ where: { participantId } })).resolves.toBe(0);
  });

  it('in a provider-synced league, creates a participant with the feed id or as test data, refuses one with neither with 409, and removes a test slot with 204, keeping a test participant on no field', async () => {
    const { id: sportLeagueId } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.GOLF, name: `FAPI Synced Tour ${randomUUID()}` });
    createdSportLeagueIds.push(sportLeagueId);
    await syncLeagueTo(getFunctionalPrisma(), sportLeagueId, 'pga');
    const admin = await buildRegisteredUser({ displayName: 'Synced Participant Root Admin' });
    await promoteToRootAdmin(admin);
    const create = (body: { name: string; feedId?: string; isTestData?: boolean }) => createParticipant({
      throwOnError: false,
      client: admin.client, body: { sportLeagueId, participantType: 'INDIVIDUAL', ...body },
    });

    const mapped = await create({ name: `FAPI Mapped ${randomUUID()}`, feedId: `fapi-${randomUUID()}` });
    const test = await create({ name: `FAPI Test ${randomUUID()}`, isTestData: true });
    const unmapped = await create({ name: `FAPI Unmapped ${randomUUID()}` });
    const slotId = await testSlotId(getFunctionalPrisma(), sportLeagueId, new Date('2087-04-10T12:00:00.000Z'));
    const removed = await deleteTestSlot({ throwOnError: false, client: admin.client, path: { sportLeagueId, seasonSlotId: slotId } });

    expect(mapped.response?.status).toBe(201);
    expect(test.response?.status).toBe(201);
    expectFunctionalError(unmapped, { status: 409, code: 'PARTICIPANT_FEED_ID_REQUIRED' });
    expect(removed.response?.status).toBe(204);
    await expect(getFunctionalPrisma().sportLeagueSeasonCompetitionSlot.count({ where: { id: slotId } })).resolves.toBe(0);
    // The removal takes only test participants from the slot's own field; this one was on no field, so it stays.
    await expect(getFunctionalPrisma().participant.count({ where: { id: test.data?.participant.id } })).resolves.toBe(1);
  });

  it('ignores an injury status a client still sends on a participant update, saving the rest and answering no injury status', async () => {
    const sportLeagueId = await golfTourId();
    const admin = await buildRegisteredUser({ displayName: 'Participant Update Root Admin' });
    await promoteToRootAdmin(admin);

    const created = await createParticipant({
      client: admin.client,
      body: { sportLeagueId, name: `FAPI Injury ${randomUUID()}`, participantType: 'INDIVIDUAL' },
    });
    const participantId = created.data.participant.id;
    createdParticipantIds.push(participantId);

    // A client built before #2121 still sends the retired field, which the SDK's types no longer have,
    // so the request goes through the client the SDK wraps.
    const updated = await admin.client.patch<UpdateParticipantResponses>({ throwOnError: false,
      security: [{ scheme: 'bearer', type: 'http' }],
      url: '/api/v1/participants/{id}',
      path: { id: participantId },
      headers: { 'Content-Type': 'application/json' },
      body: { shortName: 'F. Injury', injuryStatus: { status: 'OUT' } },
    });

    expect(updated.response?.status).toBe(200);
    expect(updated.data?.participant).toMatchObject({ shortName: 'F. Injury' });
    expect(updated.data?.participant).not.toHaveProperty('injuryStatus');
  });
});
