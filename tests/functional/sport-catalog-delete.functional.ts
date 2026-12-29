import { z } from 'zod';
import { deleteTestSportLeagues, testSlotDefinitionId, uniqueTestSlotLabel } from '../support/test-slots';
import { withCurrentSeason } from '../support/event-edition';
import { createTestSlot, deleteEvent, deleteParticipant, deleteSportLeague, getLeagueFavoriteSportLeagues, getParticipant, getSportLeagueSettings, updateLeagueEventEmailSettings, type Client } from '@poolmaster/contract/sdk';
import { StartPrecision } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, type RegisteredUserContext } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { sportRowKeys } from '../support/sport-rows';
import { Sport } from '@poolmaster/shared/domain';
import { insertTestSportLeague } from '../support/test-sport-league';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedRaces } from './loaded-race';

// #1400 — a root admin deletes a sport league (a tour) or a participant (a player) that nothing
// uses any more, and is refused while something still does. The e2e teardown could only make
// them inactive before, so every QA smoke run left its tour and players behind.

const RUN = `del-${Date.now()}`;
const ANY_UUID = '00000000-0000-4000-8000-000000000000';

const created = {
  sportLeagueIds: new Set<string>(),
  userIds: new Set<string>(),
};

// What a failed case leaves behind, child first. The cases delete most of it themselves.
afterAll(async () => {
  const db = getFunctionalPrisma();
  await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  await deleteTestDataLeagues(db);
  await db.refreshToken.deleteMany({ where: { userId: { in: [...created.userIds] } } });
  await db.user.deleteMany({ where: { id: { in: [...created.userIds] } } });
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

async function ensureGolfSportRow(): Promise<void> {
  await getFunctionalPrisma().sport.upsert({
    where: { sport: 'GOLF' },
    create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
    update: {},
  });
}

async function rootAdmin(): Promise<RegisteredUserContext> {
  const admin = await buildRegisteredUser({ displayName: 'Catalog Delete Admin' });
  created.userIds.add(admin.userId);
  await promoteToRootAdmin(admin);
  return admin;
}

async function newTour(name: string): Promise<string> {
  const { id } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.GOLF, name: `${name} ${RUN}` });
  created.sportLeagueIds.add(id);
  return id;
}

/**
 * A race loaded as test data documents into a series of the test's own (#3290), its drivers on
 * its field: answers the series, the race and one of its drivers.
 */
async function loadedRace(client: Client, name: string): Promise<{ sportLeagueId: string; eventId: string; participantId: string }> {
  const { season, eventIds: [eventId] } = await loadedRaces(client, getFunctionalPrisma(), { leagueName: `${name} ${RUN}`, suffix: `${name} ${RUN}`, races: [{ externalId: 'opener', name: `${name} Opener ${RUN}`, day: 0 }] });
  const { participantId } = await getFunctionalPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId: expectDefined(eventId) }, select: { participantId: true } });
  return { sportLeagueId: season.league.sportLeagueId, eventId: expectDefined(eventId), participantId };
}

/**
 * Takes away the contest setup the load gave the series (its covering template), so the series is
 * used only by what the case names.
 */
async function withoutContestSetup(sportLeagueId: string): Promise<void> {
  const db = getFunctionalPrisma();
  await db.contestConfigTemplateSlot.deleteMany({ where: { sportLeagueId } });
  await db.contestConfigTemplate.deleteMany({ where: { sportLeagueId } });
}

/** The words of a refused delete: what the API says still uses the series. */
function refusalMessage(result: { error: unknown }): string | undefined {
  return z.object({ error: z.object({ message: z.string() }) }).safeParse(result.error).data?.error.message;
}

/** A loaded race's driver once the root admin has deleted the race: a participant on no event field. */
async function fieldlessDriver(client: Client, name: string): Promise<{ sportLeagueId: string; participantId: string }> {
  const { sportLeagueId, eventId, participantId } = await loadedRace(client, name);
  expect((await deleteEvent({ throwOnError: false, client, path: { eventId } })).response?.status).toBe(204);
  return { sportLeagueId, participantId };
}

beforeAll(() => ensureGolfSportRow());

describe('SDK Functional: a root admin deletes a sport league or a participant nothing uses (#1400)', () => {
  it('deletes a sport league with no events and no participants, taking its test slot and Season phase with it', async () => {
    const { client } = await rootAdmin();
    const sportLeagueId = await newTour('Delete Tour');
    // A test slot a root admin added, which no event plays.
    const sportLeagueSeasonId = await withCurrentSeason(getFunctionalPrisma(), sportLeagueId, 2099);
    const slot = await createTestSlot({
      throwOnError: false,
      client,
      path: { sportLeagueId },
      body: { slotDefinitionId: await testSlotDefinitionId(getFunctionalPrisma(), sportLeagueId, sportLeagueSeasonId), label: uniqueTestSlotLabel(), start: { at: '2099-07-16T08:00:00.000Z', precision: StartPrecision.DATE_TIME } },
    });
    expect(slot.response?.status).toBe(201);

    const deleted = await deleteSportLeague({ throwOnError: false, client, path: { sportLeagueId } });

    expect(deleted.response?.status).toBe(204);
    expectFunctionalError(await getSportLeagueSettings({ throwOnError: false, client, path: { sportLeagueId } }), { status: 404, code: 'SPORT_LEAGUE_NOT_FOUND' });
    const db = getFunctionalPrisma();
    expect(await db.sportLeagueSeasonCompetitionSlot.count({ where: { sportLeagueId } })).toBe(0);
    expect(await db.sportLeagueSeasonPhase.count({ where: { sportLeagueId } })).toBe(0);
  });

  it('refuses to delete a sport league that still has a participant with 409 SPORT_LEAGUE_IN_USE, and keeps both (#1853)', async () => {
    const { client } = await rootAdmin();
    const { sportLeagueId, participantId } = await fieldlessDriver(client, 'Rostered Series');
    await withoutContestSetup(sportLeagueId);

    const refused = await deleteSportLeague({ throwOnError: false, client, path: { sportLeagueId } });
    expectFunctionalError(refused, { status: 409, code: 'SPORT_LEAGUE_IN_USE' });
    // Its drivers are all that use it.
    expect(refusalMessage(refused)).toBe(`Rostered Series ${RUN} still has 6 participants, so it cannot be deleted.`);

    expect((await getSportLeagueSettings({ throwOnError: false, client, path: { sportLeagueId } })).response?.status).toBe(200);
    expect((await getParticipant({ throwOnError: false, client, path: { id: participantId } })).response?.status).toBe(200);
    // With its drivers deleted, nothing holds it back.
    for (const { id } of await getFunctionalPrisma().sportLeagueParticipant.findMany({ where: { sportLeagueId }, select: { id: true } })) {
      expect((await deleteParticipant({ throwOnError: false, client, path: { id } })).response?.status).toBe(204);
    }
    expect((await deleteSportLeague({ throwOnError: false, client, path: { sportLeagueId } })).response?.status).toBe(204);
  });

  it('takes a deleted sport league out of every league\'s favorites, keeping its other favorites, so the league can still save its settings', async () => {
    const { client } = await rootAdmin();
    const sportLeagueId = await newTour('Favored Tour');
    const keptId = await newTour('Kept Favored Tour');
    const { league, commissionerClient } = await buildLeagueWithCommissioner({ leagueName: `Favoring League ${RUN}` });
    const favored = await updateLeagueEventEmailSettings({
      throwOnError: false,
      client: commissionerClient,
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [sportLeagueId, keptId], eventEmailDelivery: 'PER_EVENT' },
    });
    expect(favored.response?.status).toBe(200);

    expect((await deleteSportLeague({ throwOnError: false, client, path: { sportLeagueId } })).response?.status).toBe(204);

    const { favoriteSportLeagueIds } = expectDefined((await getLeagueFavoriteSportLeagues({ client: commissionerClient, path: { id: league.id } })).data);
    expect(favoriteSportLeagueIds).toEqual([keptId]);
    // The settings page sends the league's whole list back on save.
    const saved = await updateLeagueEventEmailSettings({
      throwOnError: false,
      client: commissionerClient,
      path: { id: league.id },
      body: { favoriteSportLeagueIds, eventEmailDelivery: 'PER_EVENT' },
    });
    expect(saved.response?.status).toBe(200);
  });

  it('refuses to delete a sport league that still has an event with 409 SPORT_LEAGUE_IN_USE, and keeps it', async () => {
    const { client } = await rootAdmin();
    const { sportLeagueId, eventId } = await loadedRace(client, 'Busy Series');
    await withoutContestSetup(sportLeagueId);

    const refused = await deleteSportLeague({ throwOnError: false, client, path: { sportLeagueId } });
    expectFunctionalError(refused, { status: 409, code: 'SPORT_LEAGUE_IN_USE' });
    // The race is named as what uses it, beside its drivers.
    expect(refusalMessage(refused)).toBe(`Busy Series ${RUN} still has 1 event, 6 participants, so it cannot be deleted.`);

    expect((await getSportLeagueSettings({ throwOnError: false, client, path: { sportLeagueId } })).response?.status).toBe(200);
    // With the race deleted, only its drivers are left to name.
    expect((await deleteEvent({ throwOnError: false, client, path: { eventId } })).response?.status).toBe(204);
    expect(refusalMessage(await deleteSportLeague({ throwOnError: false, client, path: { sportLeagueId } }))).toBe(`Busy Series ${RUN} still has 6 participants, so it cannot be deleted.`);
  });

  it('deletes a participant on no event field, taking its provider identities with it, and leaves its sport league', async () => {
    const { client } = await rootAdmin();
    const { sportLeagueId, participantId } = await fieldlessDriver(client, 'Roster Series');
    const db = getFunctionalPrisma();
    // The feed's identity for the driver, which the load wrote.
    expect(await db.sportLeagueParticipantProviderMapping.count({ where: { participantId } })).toBe(1);

    const deleted = await deleteParticipant({ throwOnError: false, client, path: { id: participantId } });

    expect(deleted.response?.status).toBe(204);
    expectFunctionalError(await getParticipant({ throwOnError: false, client, path: { id: participantId } }), { status: 404, code: 'PARTICIPANT_NOT_FOUND' });
    expect(await db.sportLeagueParticipantProviderMapping.count({ where: { participantId } })).toBe(0);
    expect((await getSportLeagueSettings({ throwOnError: false, client, path: { sportLeagueId } })).response?.status).toBe(200);
  });

  it('refuses to delete a participant on an event\'s field with 409 PARTICIPANT_IN_USE, and keeps them', async () => {
    const { client } = await rootAdmin();
    // A race loaded as test data documents puts its drivers on its field (#3290).
    const { eventIds: [eventId] } = await loadedRaces(client, getFunctionalPrisma(), { leagueName: `Field Tour ${RUN}`, suffix: RUN, races: [{ externalId: 'field-tour-open', name: `Field Tour Open ${RUN}`, day: 0 }] });
    const { participantId } = await getFunctionalPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId: eventId }, select: { participantId: true } });

    expectFunctionalError(await deleteParticipant({ throwOnError: false, client, path: { id: participantId } }), { status: 409, code: 'PARTICIPANT_IN_USE' });

    expect((await getParticipant({ throwOnError: false, client, path: { id: participantId } })).response?.status).toBe(200);
  });

  it('answers 404 for a sport league or participant that does not exist', async () => {
    const { client } = await rootAdmin();

    expectFunctionalError(await deleteSportLeague({ throwOnError: false, client, path: { sportLeagueId: ANY_UUID } }), { status: 404, code: 'SPORT_LEAGUE_NOT_FOUND' });
    expectFunctionalError(await deleteParticipant({ throwOnError: false, client, path: { id: ANY_UUID } }), { status: 404, code: 'PARTICIPANT_NOT_FOUND' });
  });

  it('refuses both deletes to a signed-in user who is not a root admin with 403, and deletes nothing', async () => {
    const { client: adminClient } = await rootAdmin();
    const { sportLeagueId, participantId } = await loadedRace(adminClient, 'Guarded Series');
    const member = await buildRegisteredUser({ displayName: 'Catalog Delete Member' });
    created.userIds.add(member.userId);
    const deny = { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' };

    expectFunctionalError(await deleteSportLeague({ throwOnError: false, client: member.client, path: { sportLeagueId } }), deny);
    expectFunctionalError(await deleteParticipant({ throwOnError: false, client: member.client, path: { id: participantId } }), deny);

    expect((await getSportLeagueSettings({ throwOnError: false, client: adminClient, path: { sportLeagueId } })).response?.status).toBe(200);
    expect((await getParticipant({ throwOnError: false, client: adminClient, path: { id: participantId } })).response?.status).toBe(200);
  });
});
