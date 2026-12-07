import {
  getIngestionSchedule,
  importMembers,
  previewEventSlotPrices,
  previewGamePicks,
  previewRosterPicks,
  refreshEventParticipants,
  resetIngestionSchedule,
} from '@poolmaster/shared/generated/hey-api';
import type { Client } from '@poolmaster/shared/generated/hey-api/client';
import { ContestType, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { GamePickPreviewResponseSchema, IngestionScheduleSchema, LeagueBulkOperationResponseSchema, RosterPickPreviewResponseSchema } from '@poolmaster/shared/dto';
import { addRunSportLeague, buildLeagueWithCommissioner, buildRegisteredUser, createTestEvent, promoteToRootAdmin, type RegisteredUserContext } from './builders';
import { cleanupFunctionalData, createFunctionalEmail, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { createMatchRow } from '../support/match-rows';
import { deleteTestSportLeagues } from '../support/test-slots';
import { deleteRunParticipants } from './season-seats';
import { raceDrivers, releasedRace } from './released-race';
import { tierSetSlotPath } from './tier-set-slot';
import { standardPricingFor } from './standard-pricing';

// Routes no API test called (#2687), each called once through the generated SDK with its answer
// checked against its schema: a commissioner's member import and pick screen previews, a root
// admin's field refresh, price preview and schedule reset.

const RUN = `uncalled-routes-${Date.now()}`;
const YEAR = 2099;
const created = { sportLeagueIds: new Set<string>(), sportEventIds: new Set<string>(), participantIds: new Set<string>() };

afterAll(async () => {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await unlinkContestsFromSportEvents(db, eventIds);
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) await deleteRunParticipants(db, [...created.participantIds], { unfieldedOnly: false });
  await cleanupFunctionalData();
  if (created.sportLeagueIds.size) await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  await disconnectFunctionalPrisma();
});

async function rootAdmin(): Promise<RegisteredUserContext> {
  const admin = await buildRegisteredUser({ displayName: 'Uncalled Routes Admin' });
  await promoteToRootAdmin(admin);
  return admin;
}

/** A released race of six drivers, one a tier and priced by the Standard profile. */
async function pricedRace(client: Client): Promise<string> {
  const sportLeagueId = await addRunSportLeague(Sport.AUTO_RACING, `Preview Series ${created.sportLeagueIds.size} ${RUN}`);
  created.sportLeagueIds.add(sportLeagueId);
  const suffix = `${created.sportLeagueIds.size} ${RUN}`;
  const driverIds = await raceDrivers(client, sportLeagueId, suffix);
  for (const id of driverIds) created.participantIds.add(id);
  const eventId = await releasedRace(client, { sportLeagueId, championshipYear: YEAR, name: `Preview Race ${suffix}`, startDate: '2099-05-24T17:00:00.000Z', driverIds, suffix });
  created.sportEventIds.add(eventId);
  return eventId;
}

describe('A commissioner\'s member import (#2687)', () => {
  it('invites each new address once, counts a repeat as a duplicate and a malformed one as failed', async () => {
    const { league, commissioner } = await buildLeagueWithCommissioner();
    const email = createFunctionalEmail('imported');

    const imported = await importMembers({
      client: commissioner.client,
      path: { id: league.id },
      body: { rows: [{ email, firstName: 'Imported', lastName: 'Member' }, { email: email.toUpperCase() }, { email: 'not-an-address' }] },
    });

    expect(imported.response?.status).toBe(201);
    expect(expectMatchesSchema(LeagueBulkOperationResponseSchema, imported.data)).toEqual({ total: 3, sent: 1, failed: [{ email: 'not-an-address', reason: 'Invalid email format' }], duplicates: [email] });
    expect(await getFunctionalPrisma().leagueInvitation.count({ where: { leagueId: league.id, email } })).toBe(1);
  });
});

describe('A commissioner\'s pick screen previews (#2687)', () => {
  it('previews a tiered setup on a released race: one group a tier, the trial pick marked, an incomplete lineup, and writes nothing', async () => {
    const admin = await rootAdmin();
    const eventId = await pricedRace(admin.client);
    const { league, commissioner } = await buildLeagueWithCommissioner();
    const field = await getFunctionalPrisma().sportEventParticipant.findMany({ where: { sportEventId: eventId }, orderBy: { id: 'asc' }, select: { id: true } });
    const entriesBefore = await getFunctionalPrisma().contestEntry.count();

    const preview = await previewRosterPicks({
      client: commissioner.client,
      path: { id: league.id },
      body: { sportEventId: eventId, rules: { contestType: 'TIERED', picksPerTier: 1, countedScores: 6 }, sportEventParticipantIds: [expectDefined(field[0]).id] },
    });

    const screen = expectMatchesSchema(RosterPickPreviewResponseSchema, preview.data);
    expect(screen).toMatchObject({ sportEventId: eventId, contestType: ContestType.TIERED, rosterSize: 5, pickCount: 1, isComplete: false, lineupSummary: null });
    // The race's five tiers, its last holding the two drivers left, one pick from each.
    expect(screen.selectionGroups.map((group) => [group.groupNumber, group.picksFromGroup, group.participants.length])).toEqual([[1, 1, 1], [2, 1, 1], [3, 1, 1], [4, 1, 1], [5, 1, 2]]);
    expect(screen.selectionGroups.flatMap((group) => group.selectedParticipantIds)).toEqual([expectDefined(field[0]).id]);
    expect(await getFunctionalPrisma().contestEntry.count()).toBe(entriesBefore);
  });

  it('previews a pick\'em setup on a released week: its one game, the trial pick standing', async () => {
    const admin = await rootAdmin();
    const sportLeagueId = await addRunSportLeague(Sport.FOOTBALL, `Preview League ${RUN}`);
    created.sportLeagueIds.add(sportLeagueId);
    const made = await createTestEvent({ client: admin.client, body: { sportLeagueId, championshipYear: YEAR, name: `Preview Week ${RUN}`, startDate: '2099-09-10T17:00:00.000Z', rounds: 1, autoLifecycleEnabled: false } });
    const eventId = expectDefined(made.data).event.id;
    created.sportEventIds.add(eventId);
    const db = getFunctionalPrisma();
    const rows: string[] = [];
    for (const team of ['Owls', 'Hawks']) {
      const participant = await db.participant.create({ data: { sportLeagueId, name: `${team} ${RUN}`, participantType: 'TEAM' } });
      created.participantIds.add(participant.id);
      rows.push((await db.sportEventParticipant.create({ data: { sportEventId: eventId, participantId: participant.id } })).id);
    }
    await db.sportEvent.update({ where: { id: eventId }, data: { status: SportEventStatus.SCHEDULED } });
    const round = await db.sportEventRound.findFirstOrThrow({ where: { sportEventId: eventId }, select: { id: true, sportEventSlotId: true } });
    await createMatchRow(db, {
      sportEventId: eventId, sportEventRoundId: round.id, sportEventSlotId: expectDefined(round.sportEventSlotId), matchNumber: 1,
      teams: [expectDefined(rows[0]), expectDefined(rows[1])], isNeutralSite: false, scheduledDate: new Date('2099-09-10T17:00:00.000Z'),
    });
    const match = await db.sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: eventId }, select: { id: true } });
    const { league, commissioner } = await buildLeagueWithCommissioner();

    const preview = await previewGamePicks({
      client: commissioner.client,
      path: { id: league.id },
      body: { sportEventId: eventId, rules: { contestType: 'PICK_EM', mode: 'STRAIGHT_UP' }, picks: [{ sportEventRoundMatchId: match.id, sportEventParticipantId: rows[0] }] },
    });

    const screen = expectMatchesSchema(GamePickPreviewResponseSchema, preview.data);
    expect(screen).toMatchObject({ sportEventId: eventId, contestType: ContestType.PICK_EM, againstTheSpread: false, gameCount: 1, pickedCount: 1 });
  });
});

describe('A root admin\'s event and schedule tools (#2687)', () => {
  it('previews a released race\'s prices under the Standard profile, writing no price', async () => {
    const admin = await rootAdmin();
    const eventId = await pricedRace(admin.client);
    const path = await tierSetSlotPath(admin.client, eventId);
    const pricing = await standardPricingFor(admin.client);
    const values = { salaryCap: pricing.salaryCap, unit: pricing.unit, topSharePercent: pricing.topSharePercent, floorSharePercent: pricing.floorSharePercent, steepness: pricing.steepness };
    const valuationsBefore = await getFunctionalPrisma().sportEventSlotParticipantValuation.findMany({ where: { sportEventParticipant: { sportEventId: eventId } }, select: { id: true, price: true }, orderBy: { id: 'asc' } });

    const preview = await previewEventSlotPrices({ client: admin.client, path, query: values });

    const prices = expectDefined(preview.data);
    expect(prices.activeParticipantCount).toBe(6);
    expect(expectDefined(prices.bestPrice)).toBeGreaterThan(expectDefined(prices.worstPrice));
    expect(await getFunctionalPrisma().sportEventSlotParticipantValuation.findMany({ where: { sportEventParticipant: { sportEventId: eventId } }, select: { id: true, price: true }, orderBy: { id: 'asc' } })).toEqual(valuationsBefore);
  });

  it('refuses a field refresh of a test event no provider reads with 409 EVENT_NOT_LINKED', async () => {
    const admin = await rootAdmin();
    const sportLeagueId = await addRunSportLeague(Sport.GOLF, `Refresh League ${RUN}`);
    created.sportLeagueIds.add(sportLeagueId);
    const made = await createTestEvent({ client: admin.client, body: { sportLeagueId, championshipYear: YEAR, name: `Refresh ${RUN}`, startDate: '2099-06-01T12:00:00.000Z' } });
    const eventId = expectDefined(made.data).event.id;
    created.sportEventIds.add(eventId);

    const refreshed = await refreshEventParticipants({ client: admin.client, path: { eventId } });

    expectFunctionalError(refreshed, { status: 409, code: 'EVENT_NOT_LINKED' });
  });

  it('resets the ingestion schedule to its defaults and answers it as the schedule read does', async () => {
    const admin = await rootAdmin();

    const reset = await resetIngestionSchedule({ client: admin.client });
    const read = await getIngestionSchedule({ client: admin.client });

    expect(expectMatchesSchema(IngestionScheduleSchema, reset.data)).toEqual(expectMatchesSchema(IngestionScheduleSchema, read.data));
  });
});

