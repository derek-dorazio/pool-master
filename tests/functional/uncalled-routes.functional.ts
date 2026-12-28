import { autoAssignEventSlotPrices, autoAssignEventSlotTiers, getEvent, getProviderSyncRun, previewEventSlotPrices, previewGamePicks, previewRosterPicks, refreshEventParticipants, releaseEvent, replaceEventSlotTiers, updateEvent, type Client } from '@poolmaster/contract/sdk';
import { ContestType, Sport } from '@poolmaster/shared/domain';
import { awaitJobsIdle } from '@poolmaster/test-data-documents';
import { GamePickPreviewResponseSchema, ProviderManualSyncSubmissionResponseSchema, RosterPickPreviewResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, type RegisteredUserContext } from './builders';
import { awaitEventJobsStopped, cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { unmappedSlotFor } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekOfGames } from '../support/test-data-league';
import { loadedRaces, releaseRace } from './loaded-race';
import { tierSetSlotPath } from './tier-set-slot';
import { standardPricingFor } from './standard-pricing';
import { loadedGolfTournament } from './loaded-golf';

// Routes no API test called (#2687), each called once through the generated SDK with its answer
// checked against its schema: a commissioner's pick screen previews, a root admin's field refresh
// and price preview. The races and the week load as test data documents into leagues of the
// test's own (#3290).

const RUN = `uncalled-routes-${Date.now()}`;
const created = { sportEventIds: new Set<string>() };

afterAll(async () => {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  // The field refresh a test queued writes the event's field: it stops before the field is deleted.
  await awaitEventJobsStopped(eventIds);
  if (eventIds.length) await unlinkContestsFromSportEvents(db, eventIds);
  await cleanupFunctionalData();
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

async function rootAdmin(): Promise<RegisteredUserContext> {
  const admin = await buildRegisteredUser({ displayName: 'Uncalled Routes Admin' });
  await promoteToRootAdmin(admin);
  return admin;
}

let races = 0;

/** A released race of six drivers, one a tier and priced by the Standard profile. */
async function pricedRace(client: Client): Promise<string> {
  const suffix = `${String(++races)} ${RUN}`;
  const { eventIds: [eventId] } = await loadedRaces(client, getFunctionalPrisma(), { leagueName: `Preview Series ${suffix}`, suffix, races: [{ externalId: 'preview-race', name: `Preview Race ${suffix}`, day: 0 }] });
  created.sportEventIds.add(eventId);
  await releaseRace(client, eventId);
  return eventId;
}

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
    const db = getFunctionalPrisma();
    const conference = await testDataLeague(db, { sport: Sport.FOOTBALL, name: `Preview League ${RUN}` });
    const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: conference.sportLeagueId, seasonIds: [conference.seasonId] });
    const calendar = testDataCalendar();
    const week = weekOfGames({ externalId: 'preview-week', name: `Preview Week ${RUN}`, slotKey, teams: ['Owls', 'Hawks'], kickoffs: [calendar.at(0, 17)] });
    await headToHeadSeason(conference, calendar, { teams: ['Owls', 'Hawks'].map((team) => ({ externalId: team, name: `${team} ${RUN}` })), events: [week] }).load(admin.client);
    const eventId = await loadedEventId(admin.client, conference, week.externalId);
    created.sportEventIds.add(eventId);
    // Released as a root admin releases a week: its lifecycle held, set to two tiers on its Tiers card for its two teams, one team a tier, and priced.
    expect((await updateEvent({ throwOnError: false, client: admin.client, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
    const slotPath = await tierSetSlotPath(admin.client, eventId);
    expect((await replaceEventSlotTiers({ throwOnError: false, client: admin.client, path: slotPath, body: { tiers: [1, 2].map((n) => ({ tierKey: `tier-${String(n)}`, tierNumber: n })) } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: admin.client, path: slotPath, body: { tierSize: 1 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: admin.client, path: slotPath, body: await standardPricingFor(admin.client) })).response?.status).toBe(200);
    await releaseEvent({ client: admin.client, path: { eventId } });
    expect((await getEvent({ client: admin.client, path: { eventId } })).data.event.status).toBe('SCHEDULED');
    const match = await db.sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: eventId }, select: { id: true, sides: { where: { sideNumber: 1 }, select: { sportEventParticipantId: true } } } });
    const rows = [expectDefined(match.sides[0]?.sportEventParticipantId ?? undefined)];
    const { league, commissioner } = await buildLeagueWithCommissioner();

    const preview = await previewGamePicks({
      client: commissioner.client,
      path: { id: league.id },
      body: { sportEventId: eventId, rules: { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null }, picks: [{ sportEventRoundMatchId: match.id, sportEventParticipantId: rows[0] }] },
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

  // The route's refusal of an event no provider reads (409 EVENT_NOT_LINKED) is held by the
  // service's unit tests and the root admin contract verification. Every event arrives from a
  // provider; the refusal is reached when the league's field sync is turned off afterwards, or
  // when the sync moves to a provider league that did not match the event, neither of which a
  // functional run can do to the shared test leagues (#3925).
  it('queues a field refresh of a loaded event at the provider that loaded it, answering 202 with one FIELD sync run', async () => {
    const admin = await rootAdmin();
    const tournament = await loadedGolfTournament({ eventName: `Refresh ${RUN}`, golferNames: [`Refresh Golfer ${RUN}`] });
    const eventId = tournament.sportEventId;
    created.sportEventIds.add(eventId);

    const refreshed = await refreshEventParticipants({ throwOnError: false, client: admin.client, path: { eventId } });

    expect(refreshed.response?.status).toBe(202);
    const submission = expectMatchesSchema(ProviderManualSyncSubmissionResponseSchema, refreshed.data);
    expect(submission.syncRuns.map((run) => ({ kind: run.kind, sportEventId: run.sportEventId, providerName: run.providerName }))).toEqual([{ kind: 'FIELD', sportEventId: eventId, providerName: 'Test data' }]);
    // The refresh runs after the answer and writes the field again: it ends before the suite's clean-up deletes that field (#3950).
    await awaitJobsIdle(admin.client, tournament.sportLeagueId, new Date(submission.submittedAt), 150_000);
    const [{ id: syncRunId }] = submission.syncRuns;
    expect((await getProviderSyncRun({ client: admin.client, path: { syncRunId } })).data.status).toBe('COMPLETED');
  });
});

