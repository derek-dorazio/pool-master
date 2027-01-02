import { refusedFieldOf } from '@poolmaster/contract/error-details';
import { deleteTestSportLeagues, testSlotId } from '../support/test-slots';
import { randomUUID } from 'node:crypto';
import { SportLeagueParticipantResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { deleteTestSlot, listEventParticipants, updateParticipant, type Client, type UpdateParticipantResponses } from '@poolmaster/contract/sdk';
import { expectDefined } from '../support/expect-defined';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedRaces } from './loaded-race';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';

// #235 — participant writes are root-admin only (A10: authority from the token claim). Before
// this slice any authenticated user could create or rename a shared catalog participant.

const createdParticipantIds: string[] = [];
const createdSportLeagueIds: string[] = [];

/**
 * One of a race's drivers, loaded as test data documents into a series of the test's own (#3290):
 * a participant the feed writes, which a root admin corrects over it.
 */
async function loadedDriver(client: Client, label: string): Promise<{ participantId: string; name: string }> {
  const suffix = `${label} ${randomUUID().slice(0, 8)}`;
  const { eventIds: [eventId] } = await loadedRaces(client, getFunctionalPrisma(), { leagueName: `FAPI ${suffix} Series`, suffix, races: [{ externalId: 'opener', name: `Opener ${suffix}`, day: 0 }] });
  const [row] = expectDefined((await listEventParticipants({ client, path: { eventId: expectDefined(eventId) } })).data).participants;
  return { participantId: expectDefined(row).participant.id, name: expectDefined(row).participant.name };
}

afterEach(async () => {
  const database = getFunctionalPrisma();
  // A participant's overrides of its own facts restrict its delete (#3285): they go first.
  await database.adminOverride.deleteMany({ where: { participant: { OR: [{ id: { in: createdParticipantIds } }, { sportLeagueId: { in: createdSportLeagueIds } }] } } });
  await database.sportLeagueParticipantProviderMapping.deleteMany({ where: { sportLeagueId: { in: createdSportLeagueIds } } });
  await database.sportLeagueParticipant.deleteMany({ where: { OR: [{ id: { in: createdParticipantIds.splice(0) } }, { sportLeagueId: { in: createdSportLeagueIds } }] } });
  await deleteTestSportLeagues(database, createdSportLeagueIds.splice(0));
  await cleanupFunctionalData();
});

afterAll(async () => {
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Participants', () => {
  it('refuses a participant update to a user without the root-admin claim, leaving its name', async () => {
    const loader = await buildRegisteredUser({ displayName: 'Participant Loader Root Admin' });
    await promoteToRootAdmin(loader);
    const fed = await loadedDriver(loader.client, 'Denial');
    const existing = { id: fed.participantId, name: fed.name };
    const user = await buildRegisteredUser({ displayName: 'Participant Write Denial User' });

    const updated = await updateParticipant({
      throwOnError: false,
      client: user.client,
      path: { id: existing.id },
      body: { name: 'Renamed By Anyone' },
    });
    expectFunctionalError(updated, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });

    const unchanged = await getFunctionalPrisma().sportLeagueParticipant.findUniqueOrThrow({ where: { id: existing.id } });
    expect(unchanged.name).toBe(existing.name);
  });

  it('lets a root admin correct a fed participant\'s name with a note, opening a standing correction in the admin\'s name (#3285)', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Participant Write Root Admin' });
    await promoteToRootAdmin(admin);
    const { participantId, name } = await loadedDriver(admin.client, 'Write');

    const updated = await updateParticipant({
      throwOnError: false,
      client: admin.client,
      path: { id: participantId },
      body: { name: `${name} (renamed)`, note: 'The tour spells it so.' },
    });
    expect(updated.response?.status).toBe(200);
    expect(expectMatchesSchema(SportLeagueParticipantResponseSchema, updated.data).participant.name).toBe(`${name} (renamed)`);
    await expect(getFunctionalPrisma().adminOverride.findMany({ where: { participantId }, select: { fact: true, kind: true, status: true, enteredByUserId: true, note: true } })).resolves.toEqual([
      { fact: 'PARTICIPANT_NAME', kind: 'CORRECTION', status: 'OPEN', enteredByUserId: admin.userId, note: 'The tour spells it so.' },
    ]);
  });

  it('refuses a root admin\'s correction of a fed participant\'s name, nationality or status with no note with 422, and one that changes nothing with 409, writing nothing either time, and leaves a held name out of an edit that changes the short name (#3285)', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Participant Correction Root Admin' });
    await promoteToRootAdmin(admin);
    const { participantId, name } = await loadedDriver(admin.client, 'Correct');
    const update = (body: { name?: string; shortName?: string; nationality?: string; status?: 'ACTIVE' | 'INACTIVE'; note?: string }) => updateParticipant({ throwOnError: false, client: admin.client, path: { id: participantId }, body });

    const unnoted = await update({ nationality: 'USA' });
    expectFunctionalError(unnoted, { status: 422, code: 'ADMIN_OVERRIDE_NOTE_REQUIRED' });
    expect(refusedFieldOf(unnoted.error?.error)).toBe('note');
    expectFunctionalError(await update({ name, status: 'ACTIVE', note: 'No change.' }), { status: 409, code: 'ADMIN_OVERRIDE_SAME_AS_FEED' });
    // A held name beside another field's change is left out: the short name is written, needing no note.
    const beside = await update({ name, shortName: 'Short' });
    expect([beside.response?.status, beside.data?.participant.shortName]).toEqual([200, 'Short']);
    await expect(getFunctionalPrisma().sportLeagueParticipant.findUniqueOrThrow({ where: { id: participantId }, select: { name: true, nationality: true, status: true } })).resolves.toEqual({ name, nationality: null, status: 'ACTIVE' });
    await expect(getFunctionalPrisma().adminOverride.count({ where: { participantId } })).resolves.toBe(0);
  });

  it('in a provider-synced league, removes a test slot with 204, keeping the league\'s participants', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Synced Participant Root Admin' });
    await promoteToRootAdmin(admin);
    // A driver the feed loaded into a series of the test's own, which syncs from the test data provider.
    const { participantId } = await loadedDriver(admin.client, 'Slot');
    const test = { id: participantId };
    const { sportLeagueId } = await getFunctionalPrisma().sportLeagueParticipant.findUniqueOrThrow({ where: { id: participantId }, select: { sportLeagueId: true } });
    const slotId = await testSlotId(getFunctionalPrisma(), sportLeagueId, new Date('2087-04-10T12:00:00.000Z'));
    const removed = await deleteTestSlot({ throwOnError: false, client: admin.client, path: { sportLeagueId, seasonSlotId: slotId } });

    expect(removed.response?.status).toBe(204);
    await expect(getFunctionalPrisma().sportLeagueSeasonCompetitionSlot.count({ where: { id: slotId } })).resolves.toBe(0);
    // The removal takes no participant (#3871).
    await expect(getFunctionalPrisma().sportLeagueParticipant.count({ where: { id: test.id } })).resolves.toBe(1);
  });

  it('ignores an injury status a client still sends on a participant update, saving the rest and answering no injury status', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Participant Update Root Admin' });
    await promoteToRootAdmin(admin);
    const { participantId } = await loadedDriver(admin.client, 'Injury');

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
