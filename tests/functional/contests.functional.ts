import {
  createContest,
  deleteContest,
  enterContest,
  getContest,
  getContestEntry,
  getContestConfiguration,
  getSportLeagueSettings,
  withdrawContestEntry,
  listContestEntries,
  getContestTypesCatalog,
  getHowToPlayCatalog,
  listContestConfigTemplates,
  listMyContestEntries,
  getLeagueHomeContests,
  listCurrentContests,
  listSportLeagues,
  openContest,
  updateContestEntry,
  selectContestPick,
} from '@poolmaster/contract/sdk';
import { ContestEntryDeletionResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { leagueHomeContestsSchema } from '../support/registered-schema';
import {
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import { attachContestEvent, buildLeagueWithCommissioner, buildRegisteredUser, seedContestFixture, placedTemplate } from './builders';
import { copyOfDefaultTemplate, loadedGolfTournament, releaseTournament, tierByHand } from './loaded-golf';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
  getSdkClient,
} from './setup';
import { randomUUID } from 'node:crypto';
import { seededSportLeagueId } from '../support/contest-setups';
import { expectDefined } from '../support/expect-defined';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { deleteTestDataLeagues } from '../support/test-data-league';

// The suite's events are loaded into tours of the run's own (#3291): `deleteTestDataLeagues` takes
// them with their fields, once the contests and picks on them have gone.
const createdSportEventIds: string[] = [];
const createdSportEventParticipantIds: string[] = [];

async function cleanupContestArtifacts(): Promise<void> {
  const prisma = getFunctionalPrisma();
  if (createdSportEventParticipantIds.length > 0) {
    await prisma.contestEntryPick.deleteMany({ where: { sportEventParticipantId: { in: createdSportEventParticipantIds } } });
    createdSportEventParticipantIds.length = 0;
  }
  await unlinkContestsFromSportEvents(prisma, createdSportEventIds);
  createdSportEventIds.length = 0;
}

async function seedImportedGolfEvent(options: {
  eventName: string;
  participantCount: number;
  /** How many tiers the field is split across, round-robin. Defaults to one tier. */
  tierCount?: number;
}) {
  // The tournament and its field are loaded as test data documents into a tour of the run's
  // own (#3291), which takes a copy of the PGA TOUR's default tiered setup, as a migration seeds one.
  const tournament = await loadedGolfTournament({
    eventName: options.eventName,
    golferNames: Array.from({ length: options.participantCount }, (_, index) => `Managed Contest Golfer ${index + 1}-${randomUUID().slice(0, 8)}`),
  });
  createdSportEventIds.push(tournament.sportEventId);
  await copyOfDefaultTemplate(tournament, await seededSportLeagueId(getFunctionalPrisma(), 'GOLF', 'PGA TOUR'), ContestType.TIERED);

  // Tiers are event-owned now (plans/124 §4.5/§4.6) — a tiered contest's
  // draft/pick flow requires every selectable golfer to have a real tier
  // assignment (TIER_MISSING otherwise), so the field is tiered by hand, round-robin.
  const tierCount = options.tierCount ?? 1;
  const tierKeyOf = (tierIndex: number) => String.fromCharCode(65 + tierIndex);
  await tierByHand(
    tournament,
    Array.from({ length: tierCount }, (_, tierIndex) => ({ tierKey: tierKeyOf(tierIndex), tierNumber: tierIndex + 1 })),
    tournament.participants.map((golfer, index) => ({ sportEventParticipantId: golfer.sportEventParticipantId, tierKey: tierKeyOf(index % tierCount), tierOrderIndex: Math.floor(index / tierCount) + 1 })),
  );
  // A contest is created only on a released event.
  await releaseTournament(tournament);

  return {
    sportEventId: tournament.sportEventId,
    sportLeagueId: tournament.sportLeagueId,
    participants: tournament.participants,
  };
}

afterEach(async () => {
  await cleanupContestArtifacts();
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});


describe('SDK Functional: Contests and Entries', () => {
  it('creates a template-first managed contest as a draft that becomes entry-ready once the commissioner opens it', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Managed Contest Commissioner',
      leagueName: 'Managed Contest Functional League',
    });
    const importedEvent = await seedImportedGolfEvent({
      eventName: 'Managed Masters Functional Event',
      participantCount: 80,
      // Six tiers, so the default template's one pick per tier makes a roster of 6.
      tierCount: 6,
    });

    const templatesResponse = await listContestConfigTemplates({
      client: commissioner.client,
      query: {
        sportLeagueId: importedEvent.sportLeagueId,
      },
    });

    expect(templatesResponse.data.templates.length).toBeGreaterThan(0);
    const defaultTemplate = templatesResponse.data.templates.find(
      (template) => template.isDefault,
    );
    expect(defaultTemplate).toBeDefined();

    const createResponse = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: {
        id: league.id,
      },
      body: {
        name: `${league.name} Managed Masters Functional Event`,
        sportEventIds: [importedEvent.sportEventId],
        contestType: ContestType.TIERED,
        templateId: await placedTemplate([importedEvent.sportEventId], defaultTemplate?.id),
      },
    });

    // #245 — create answers with the canonical contest read; the template's configuration is the
    // contest's when none is supplied.
    expect(createResponse.response?.status).toBe(201);
    expect(createResponse.data?.contest.id).toBeTruthy();
    expect(createResponse.data?.contest.status).toBe(ContestStatus.DRAFT);
    expect(createResponse.data?.contest.contestType).toBe(ContestType.TIERED);

    const contestId = createResponse.data?.contest.id as string;
    const configurationResponse = await getContestConfiguration({
      client: commissioner.client,
      path: {
        id: league.id,
        contestId,
      },
    });

    expect(configurationResponse.data.contest.id).toBe(contestId);
    expect(configurationResponse.data.contest.templateId).toBe(defaultTemplate?.id);
    // A draft on an event still to start, picking from a loaded field, has nothing holding Open back (#2015).
    expect(configurationResponse.data.contest.openBlockedBy).toBeNull();
    // And its picks, by tier from a tiered field, can be previewed (#4376).
    expect(configurationResponse.data.contest.previewRefusal).toBeNull();
    // A draft that is not squares can still move to another start (#2634).
    expect(configurationResponse.data.contest.canChangeCoverage).toBe(true);
    // A draft's rules can still be edited (#2873).
    expect(configurationResponse.data.contest.canEditRules).toBe(true);
    const templateRules = expectDefined(defaultTemplate).configuration;
    if (templateRules.contestType === ContestType.PICK_EM || templateRules.contestType === ContestType.BRACKET || templateRules.contestType === ContestType.SURVIVOR
      || templateRules.contestType === ContestType.SQUARES) {
      throw new Error('the default golf template is a roster template');
    }
    expect(configurationResponse.data.contest.configuration).toMatchObject({
      contestType: templateRules.contestType,
      countedScores: templateRules.countedScores,
    });
    expect(configurationResponse.data.contest.sportEvents.map((event) => event.sportEventId)).toEqual([
      importedEvent.sportEventId,
    ]);
    // pool-master-41t — the commissioner detail echoes the linked event's
    // effective tiers read-only (plans/124 §4.6/§5.3). seedImportedGolfEvent
    // splits the 80-golfer field across six tiers.
    const echoedTiers = configurationResponse.data.contest.sportEvents[0]?.effectiveTiers ?? [];
    expect(echoedTiers).toHaveLength(6);
    expect(echoedTiers[0]).toMatchObject({
      tierKey: 'A',
      tierNumber: 1,
    });
    expect(echoedTiers.reduce((total, tier) => total + tier.assignments.length, 0)).toBe(80);
    // The contest's tiers are its event's six, and its roster one pick from each (the default golf template).
    expect(configurationResponse.data.contest).toMatchObject({ tierCount: 6, rosterSize: 6 });

    // #117 — a draft takes no entries until the commissioner opens it to the league.
    const draftEntryResponse = await enterContest({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId,
      },
    });
    expectFunctionalError(draftEntryResponse, { status: 409, code: 'CONTEST_ENTRY_LOCKED' });

    const openResponse = await openContest({
      client: commissioner.client,
      path: { id: league.id, contestId },
    });
    expect(openResponse.data.contest.status).toBe(ContestStatus.OPEN);

    const entryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(entryResponse.data.contestId).toBe(contestId);
  });

  it('runs managed contest entry lifecycle against an imported event-backed field and rejects participants from another event', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Managed Selection Commissioner',
      leagueName: 'Managed Selection Functional League',
    });
    const importedEvent = await seedImportedGolfEvent({
      eventName: 'Managed Selection Event',
      participantCount: 1,
    });
    const outsiderEvent = await seedImportedGolfEvent({
      eventName: 'Managed Outsider Event',
      participantCount: 1,
    });

    const templatesResponse = await listContestConfigTemplates({
      client: commissioner.client,
      query: {
        sportLeagueId: importedEvent.sportLeagueId,
      },
    });
    const defaultTemplate = templatesResponse.data.templates.find(
      (template) => template.isDefault,
    );
    expect(defaultTemplate).toBeDefined();

    const createResponse = await createContest({
      client: commissioner.client,
      path: {
        id: league.id,
      },
      body: {
        name: `${league.name} Managed Selection Event`,
        sportEventIds: [importedEvent.sportEventId],
        contestType: ContestType.TIERED,
        templateId: await placedTemplate([importedEvent.sportEventId], defaultTemplate?.id),
        configuration: {
          maxEntriesPerSquad: 3,
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 1,
        },
      },
    });

    const contestId = createResponse.data.contest.id;
    const openResponse = await openContest({
      client: commissioner.client,
      path: { id: league.id, contestId },
    });
    expect(openResponse.data.contest.status).toBe(ContestStatus.OPEN);
    const firstEntryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });
    const secondEntryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    const selectedParticipant = importedEvent.participants[0];
    const outsiderParticipant = outsiderEvent.participants[0];

    const selectionResponse = await selectContestPick({
      client: commissioner.client,
      path: {
        contestId,
        entryId: firstEntryResponse.data.entry.id,
        sportEventParticipantId: selectedParticipant.sportEventParticipantId,
      },
    });

    expect(selectionResponse.data.contestId).toBe(contestId);
    expect(selectionResponse.data.picks).toHaveLength(1);
    expect(selectionResponse.data.picks[0]?.participantId).toBe(
      selectedParticipant.sportEventParticipantId,
    );
    expect(selectionResponse.data.entryStatus).toBe('DRAFT');

    const entryDetailResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: firstEntryResponse.data.entry.id,
      },
    });

    expect(entryDetailResponse.data.entry.lineups.flatMap(({ picks }) => picks)).toEqual([
      expect.objectContaining({
        participantId: selectedParticipant.participantId,
        participantName: selectedParticipant.participantName,
      }),
    ]);

    const outsiderSelectionResponse = await selectContestPick({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId,
        entryId: secondEntryResponse.data.entry.id,
        sportEventParticipantId: outsiderParticipant.sportEventParticipantId,
      },
    });

    expectFunctionalError(outsiderSelectionResponse, {
      status: 422,
      code: 'PARTICIPANT_NOT_IN_EVENT',
    });
  });

  it('lets a signed-out visitor read the Contest types page\'s setups: each sport once with its switched-on leagues, each setup with its name, description and league and no rules', async () => {
    const response = await getContestTypesCatalog({ throwOnError: false, client: getSdkClient() });

    expect(response.response?.status).toBe(200);
    const sports = expectDefined(response.data).sports;
    expect(new Set(sports.map((sport) => sport.sport)).size).toBe(sports.length);
    expect(sports.map((sport) => sport.sport)).toEqual(expect.arrayContaining([Sport.FOOTBALL, Sport.GOLF]));
    expect(sports.every((sport) => sport.leagues.length > 0 && sport.leagues.every((league) => league.tiles.length > 0))).toBe(true);
    const setups = sports.flatMap((sport) => sport.leagues.flatMap((league) => league.tiles.flatMap((tile) => [tile.featured, ...tile.variations].map((setup) => ({ setup, league: league.sportLeagueId })))));
    expect(setups.every(({ setup, league }) => setup.name.length > 0 && setup.description.length > 0 && setup.sportLeagueId === league)).toBe(true);
    expect(setups.every(({ setup }) => !('configuration' in setup) && !('slots' in setup))).toBe(true);
  });

  it('lets a signed-out visitor read How to Play\'s contest types: the same sports and leagues as Contest types, one setup per format', async () => {
    const [howToPlay, contestTypes] = await Promise.all([
      getHowToPlayCatalog({ throwOnError: false, client: getSdkClient() }),
      getContestTypesCatalog({ throwOnError: false, client: getSdkClient() }),
    ]);

    expect(howToPlay.response?.status).toBe(200);
    const formatsOf = (sports: readonly { leagues: readonly { sportLeagueId: string; tiles: readonly { contestType: string; featured: { id: string } }[] }[] }[]) => sports
      .flatMap((sport) => sport.leagues.map((league) => [league.sportLeagueId, league.tiles.map((tile) => [tile.contestType, tile.featured.id])]));
    expect(formatsOf(expectDefined(howToPlay.data).sports)).toEqual(formatsOf(expectDefined(contestTypes.data).sports));
    expect(expectDefined(howToPlay.data).sports.every((sport) => sport.tiles.length > 0)).toBe(true);
  });

  it('lets a signed-out visitor list the sport leagues, each named with its sport and carrying no second display name', async () => {
    const response = await listSportLeagues({ throwOnError: false, client: getSdkClient() });

    expect(response.response?.status).toBe(200);
    const sportLeagues = expectDefined(response.data).sportLeagues;
    const named = (sport: Sport, name: string) => sportLeagues.find((sportLeague) => sportLeague.sport === sport && sportLeague.name === name);
    for (const sportLeague of [named(Sport.FOOTBALL, 'NFL'), named(Sport.BASKETBALL, 'NCAA Women\'s Basketball'), named(Sport.HOCKEY, 'NCAA Men\'s Hockey')]) {
      expect(sportLeague).toBeDefined();
      expect(sportLeague).not.toHaveProperty('displayName');
    }
  });

  it('still refuses a signed-out visitor one sport league\'s settings with 401', async () => {
    const list = expectDefined((await listSportLeagues({ client: getSdkClient() })).data).sportLeagues;
    const response = await getSportLeagueSettings({ throwOnError: false, client: getSdkClient(), path: { sportLeagueId: expectDefined(list[0]).id } });

    expect(response.response?.status).toBe(401);
  });

  it('rejects invalid contest creation requests through the generated SDK', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Managed Invalid Commissioner',
      leagueName: 'Managed Invalid Functional League',
    });
    const importedEvent = await seedImportedGolfEvent({
      eventName: 'Managed Invalid Event',
      participantCount: 1,
    });
    const templatesResponse = await listContestConfigTemplates({
      client: commissioner.client,
      query: {
        sportLeagueId: importedEvent.sportLeagueId,
      },
    });
    const defaultTemplate = templatesResponse.data.templates.find(
      (template) => template.isDefault,
    );
    expect(defaultTemplate).toBeDefined();

    const missingTemplateResponse = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: {
        id: league.id,
      },
      body: {
        name: 'Missing Template Contest',
        sportEventIds: [importedEvent.sportEventId],
        contestType: ContestType.TIERED,
        templateId: '00000000-0000-4000-8000-000000000000',
      },
    });

    expectFunctionalError(missingTemplateResponse, {
      status: 422,
      code: 'CONTEST_CONFIGURATION_INVALID',
    });

    // #245 — neither a template nor a configuration: the documented 400, not a generic one.
    const emptyCreateResponse = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: {
        id: league.id,
      },
      body: {
        name: 'Empty Create Contest',
        sportEventIds: [importedEvent.sportEventId],
        contestType: ContestType.TIERED,
      },
    });

    expectFunctionalError(emptyCreateResponse, {
      status: 400,
      code: 'CONTEST_CONFIGURATION_REQUIRED',
    });
  });

  it('lists, reads, updates, and deletes a contest through the generated SDK', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Contest Commissioner',
      leagueName: 'Contest Functional League',
    });

    const { contestId } = await seedContestFixture(league.id, {
      name: 'Functional Contest',
      contestType: ContestType.BUDGET_PICK,
      status: 'DRAFT',
    });

    const listResponse = await listCurrentContests({
      client: commissioner.client,
      path: {
        id: league.id,
      },
    });

    expect(listResponse.data).toBeDefined();
    // League Home shows the same contests in its two lists: one in Set up never leads.
    const home = expectMatchesSchema(leagueHomeContestsSchema, (await getLeagueHomeContests({ client: commissioner.client, path: { id: league.id } })).data);
    expect([home.leading, home.others]).toEqual([[], listResponse.data.contests]);

    const listedContest = listResponse.data.contests.find((contest) => contest.id === contestId);
    expect(listedContest).toBeDefined();
    expect(listedContest?.name).toBe('Functional Contest');
    expect(listedContest?.status).toBe('DRAFT');
    // A contest list row names no event or covered slot (#3980): those are the contest's own read's.
    expect(listedContest).not.toHaveProperty('sportEvents');
    expect(listedContest).not.toHaveProperty('coveredSlots');

    const detailResponse = await getContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(detailResponse.data).toBeDefined();
    expect(detailResponse.data.contest.id).toBe(contestId);
    expect(detailResponse.data.contest.name).toBe('Functional Contest');
    expect(detailResponse.data.contest.status).toBe('DRAFT');
    expect(detailResponse.data.contest.leagueId).toBe(league.id);
    expect(detailResponse.data.contest.contestType).toBe('BUDGET_PICK');

    const deleteResponse = await deleteContest({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(deleteResponse.response?.status).toBe(204);

    const deletedContest = await getContest({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expectFunctionalError(deletedContest, {
      status: 404,
      code: 'CONTEST_NOT_FOUND',
    });
  });

  it('enters, lists, leaves, and re-enters a contest through the generated SDK, each read saying the team can enter only while it is under its entry limit', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Entry Commissioner',
      leagueName: 'Entry Functional League',
    });

    const { contestId } = await seedContestFixture(league.id, {
      name: 'Entry Lifecycle Contest',
      contestType: ContestType.BUDGET_PICK,
    });

    // A team with no entry yet can enter, as the contest's own read says, with no reason against (#2633, #3980).
    expect((await getContest({ client: commissioner.client, path: { contestId } })).data.contest).toMatchObject({ entryRefusal: null });
    // And it takes entries, on both reads (#2881).
    expect((await getContest({ client: commissioner.client, path: { contestId } })).data.contest.entriesOpen).toBe(true);
    expect((await listCurrentContests({ client: commissioner.client, path: { id: league.id } })).data.contests.find((contest) => contest.id === contestId)?.entriesOpen).toBe(true);

    const enterResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(enterResponse.data).toBeDefined();
    expect(enterResponse.data.contestId).toBe(contestId);
    // The fixture contest covers no slot yet, so the entry holds no slot status.
    expect(enterResponse.data.entry.slots).toEqual([]);

    const secondEnterResponse = await enterContest({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expectFunctionalError(secondEnterResponse, {
      status: 409,
      code: 'CONTEST_ENTRY_LIMIT_REACHED',
    });

    const entriesResponse = await listContestEntries({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(entriesResponse.data).toBeDefined();
    // The team's own draft is listed to it, and it has not entered yet: one team in the league, none in.
    expect(entriesResponse.data).toMatchObject({ entries: [{ id: enterResponse.data.entry.id }], enteredTeamCount: 0, leagueTeamCount: 1 });

    // The contest read names the viewer's entry (#1197), and counts no entry and no team (#4108).
    const contestWithEntry = await getContest({ client: commissioner.client, path: { contestId } });
    // At its one entry the team is at its limit, so no read offers another, as the create refuses one (#2633).
    expect(contestWithEntry.data.contest).toMatchObject({
      myEntryIds: [enterResponse.data.entry.id],
      entryRefusal: 'TEAM_ENTRIES_USED',
    });
    expect(contestWithEntry.data.contest).not.toHaveProperty('entryCount');
    // The league-wide read lists it among the viewer's entries in current contests (#1197).
    const myEntriesWithEntry = await listMyContestEntries({ client: commissioner.client, path: { id: league.id } });
    expect(myEntriesWithEntry.data.entries).toEqual([{
      id: enterResponse.data.entry.id, name: enterResponse.data.entry.name, contestId: enterResponse.data.contestId,
      status: 'DRAFT', openPickSlot: null, addEntryRefusal: 'TEAM_ENTRIES_USED',
    }]);

    // The league's contest list counts no entries and says nothing of this viewer (#3980): the row
    // still says the contest takes entries, and the viewer's entry row says the team may add no more.
    const listedWithEntry = await listCurrentContests({
      client: commissioner.client,
      path: { id: league.id },
    });
    const listedRow = listedWithEntry.data.contests.find((contest) => contest.id === contestId);
    expect(listedRow?.entriesOpen).toBe(true);
    expect(listedRow).not.toHaveProperty('entryCount');
    expect(listedRow).not.toHaveProperty('entryRefusal');

    const leaveResponse = await withdrawContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: expectDefined(enterResponse.data).entry.id,
      },
    });

    expectMatchesSchema(ContestEntryDeletionResponseSchema, leaveResponse.data);
    expect(leaveResponse.data.contestId).toBe(contestId);
    expect(leaveResponse.data.deleted).toBe(true);

    const afterLeaveEntries = await listContestEntries({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(afterLeaveEntries.data).toBeDefined();
    expect(afterLeaveEntries.data.entries).toHaveLength(0);

    const contestAfterLeave = await getContest({ client: commissioner.client, path: { contestId } });
    expect(contestAfterLeave.data.contest).toMatchObject({ myEntryIds: [] });
    const myEntriesAfterLeave = await listMyContestEntries({ client: commissioner.client, path: { id: league.id } });
    expect(myEntriesAfterLeave.data.entries).toEqual([]);

    const reenterResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(reenterResponse.data).toBeDefined();
    expect(reenterResponse.data.contestId).toBe(contestId);
    expect(reenterResponse.data.entry.slots).toEqual([]);
  });

  it('re-enters a multi-entry contest after leaving it, numbering the new entry past the one the team still holds', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Multi Entry Commissioner',
      leagueName: 'Multi Entry Functional League',
    });
    const { contestId } = await seedContestFixture(league.id, {
      name: 'Multi Entry Contest',
      contestType: ContestType.BUDGET_PICK,
      configuration: { maxEntriesPerSquad: 2 },
    });
    const first = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry;
    const second = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry;
    // Withdrawing entry 1 by name keeps entry 2 (#2673).
    await withdrawContestEntry({ client: commissioner.client, path: { contestId, entryId: first.id } });
    expect((await listContestEntries({ client: commissioner.client, path: { contestId } })).data.entries.map((entry) => entry.id)).toEqual([second.id]);

    const reenterResponse = await enterContest({ throwOnError: false, client: commissioner.client, path: { contestId } });

    expect(reenterResponse.response?.status).toBe(201);
    const entries = await listContestEntries({ client: commissioner.client, path: { contestId } });
    // A default entry name is the team's name and the entry's number.
    expect(entries.data.entries.map((entry) => entry.name.slice(entry.squad.name.length + 1)).sort()).toEqual(['2', '3']);
  });

  it('renames a team-owned contest entry and rejects duplicate names through the generated SDK', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Rename Commissioner',
      leagueName: 'Rename Functional League',
    });

    const { contestId } = await seedContestFixture(league.id, {
      name: 'Rename Contest',
      contestType: ContestType.BUDGET_PICK,
    });

    expect(contestId).toBeTruthy();

    const prisma = getFunctionalPrisma();
    await prisma.contest.update({
      where: {
        id: contestId,
      },
      data: {
        status: ContestStatus.OPEN,
      },
    });

    const enterResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(enterResponse.data.entry.id).toBeTruthy();

    const secondEntry = await prisma.contestEntry.create({
      data: {
        contestId,
        squadId: enterResponse.data.entry.squad.id,
        entryNumber: 2,
        name: 'Rename Functional League Entry 2',
      },
    });

    const renameResponse = await updateContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: enterResponse.data.entry.id,
      },
      body: {
        name: 'Sunday Charge',
      },
    });

    expect(renameResponse.data).toBeDefined();
    expect(renameResponse.data.entry.id).toBe(enterResponse.data.entry.id);
    expect(renameResponse.data.entry.name).toBe('Sunday Charge');

    const entriesResponse = await listContestEntries({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(entriesResponse.data.entries.find((entry) => entry.id === enterResponse.data.entry.id)?.name)
      .toBe('Sunday Charge');

    const duplicateRenameResponse = await updateContestEntry({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId,
        entryId: secondEntry.id,
      },
      body: {
        name: 'Sunday Charge',
      },
    });

    expectFunctionalError(duplicateRenameResponse, {
      status: 409,
      code: 'CONTEST_ENTRY_NAME_DUPLICATE',
    });
  });

  it('saves a golf contest entry\'s winning-score guess through the generated SDK and reads it back', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Tiebreaker Commissioner',
      leagueName: 'Tiebreaker Functional League',
    });

    const { contestId } = await seedContestFixture(league.id, {
      name: 'Tiebreaker Contest',
      contestType: ContestType.BUDGET_PICK,
    });

    expect(contestId).toBeTruthy();

    const prisma = getFunctionalPrisma();
    await prisma.contest.update({
      where: {
        id: contestId,
      },
      data: {
        status: ContestStatus.OPEN,
      },
    });
    // The contest guesses the winning score to par, as a stroke-play roster contest's template seeds it.
    const { scoringConfigurationId } = await prisma.contestConfiguration.findUniqueOrThrow({ where: { contestId }, select: { scoringConfigurationId: true } });
    const golfTiebreaker = { kind: 'WINNING_SCORE_TO_PAR' as const, min: -40, max: 10 };
    await prisma.contestScoringTiebreaker.upsert({
      where: { configurationId: scoringConfigurationId },
      create: { configurationId: scoringConfigurationId, ...golfTiebreaker },
      update: golfTiebreaker,
    });

    const entryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(entryResponse.data.entry.id).toBeTruthy();
    expect(entryResponse.data.entry.tiebreakerValue ?? null).toBeNull();
    // The tiebreaker is kept on the entry's row for the contest's event (#2016), so it covers one.
    const sportEvent = { id: (await loadedGolfTournament({ eventName: 'Tiebreaker Event', golferNames: [`Tiebreaker Golfer ${randomUUID().slice(0, 8)}`] })).sportEventId };
    createdSportEventIds.push(sportEvent.id);
    await attachContestEvent(contestId, sportEvent.id);

    const updateResponse = await updateContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: entryResponse.data.entry.id,
      },
      body: {
        tiebreakerValue: -12,
      },
    });

    expect(updateResponse.data.entry.id).toBe(entryResponse.data.entry.id);
    expect(updateResponse.data.entry.tiebreakerValue).toBe(-12);

    const refreshedEntryResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: entryResponse.data.entry.id,
      },
    });

    expect(refreshedEntryResponse.data.entry.tiebreakerValue).toBe(-12);
  });

  // pool-master-eux.5: contest-entry detail keeps picks as pointers after legacy score fields are removed.
  it('pool-master-eux.5 returns expanded contest-entry detail with pick pointers only', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Entry Detail Commissioner',
      leagueName: 'Entry Detail Functional League',
    });

    const { contestId } = await seedContestFixture(league.id, {
      name: 'Entry Detail Contest',
      contestType: ContestType.TIERED,
    });

    expect(contestId).toBeTruthy();

    const prisma = getFunctionalPrisma();
    await prisma.contest.update({
      where: {
        id: contestId,
      },
      data: {
        status: ContestStatus.OPEN,
      },
    });

    // The event and its one golfer are loaded as test data documents (#3291).
    const tournament = await loadedGolfTournament({ eventName: 'Entry Detail Event', golferNames: [`Entry Detail Golfer ${randomUUID().slice(0, 8)}`] });
    const sportEvent = { id: tournament.sportEventId };
    createdSportEventIds.push(sportEvent.id);
    const [golfer] = tournament.participants;
    const participant = { id: golfer.participantId, name: golfer.participantName };
    const sportEventParticipant = { id: golfer.sportEventParticipantId };
    createdSportEventParticipantIds.push(sportEventParticipant.id);

    await attachContestEvent(contestId, sportEvent.id);


    const entryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    const entryId = entryResponse.data.entry.id;
    expect(entryId).toBeTruthy();

    await prisma.contestEntryPick.create({
      data: {
        entryId: entryId,
        sportEventParticipantId: sportEventParticipant.id,
        isAutoPicked: false,
      },
    });

    const detailResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: entryId,
      },
    });

    expect(detailResponse.data.entry.id).toBe(entryId);
    expect(detailResponse.data.entry.lineups.flatMap(({ picks }) => picks)).toEqual([
      expect.objectContaining({
        participantId: participant.id,
        participantName: participant.name,
      }),
    ]);
  });

  it('rejects a league outsider from entering a contest', async () => {
    const { league } = await buildLeagueWithCommissioner({
      displayName: 'Outsider Commissioner',
      leagueName: 'Outsider Functional League',
    });
    const outsider = await buildRegisteredUser({
      displayName: 'Contest Outsider',
    });

    const { contestId } = await seedContestFixture(league.id, {
      name: 'Outsider Contest',
      contestType: ContestType.BUDGET_PICK,
    });

    expect(contestId).toBeTruthy();

    const enterResponse = await enterContest({
      throwOnError: false,
      client: outsider.client,
      path: {
        contestId,
      },
    });

    // #291 — a membership refusal is an authorization failure: 403, as the league pre-checks answer.
    expectFunctionalError(enterResponse, {
      status: 403,
      code: 'LEAGUE_MEMBERSHIP_REQUIRED',
    });
  });

  it('rejects locked contest entry creation, and withdraws an entry with a pick before the entry cutoff', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Negative Contest Commissioner',
      leagueName: 'Negative Contest League',
    });
    const member = await buildRegisteredUser({
      displayName: 'Negative Contest Member',
    });

    const { acceptInvitation, generateInviteLink } = await import('@poolmaster/contract/sdk');

    const inviteLinkResponse = await generateInviteLink({
      client: commissioner.client,
      path: {
        id: league.id,
      },
      body: {
        maxUses: 1,
      },
    });

    const acceptResponse = await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: inviteLinkResponse.data.invitation.inviteCode,
      },
    });
    expect(acceptResponse.data.membership.userId).toBe(member.userId);

    const { contestId: lockedContestId } = await seedContestFixture(league.id, {
      name: 'Locked Contest',
      contestType: ContestType.TIERED,
    });

    const { contestId: selectableContestId } = await seedContestFixture(league.id, {
      name: 'Selection Contest',
      contestType: ContestType.TIERED,
      configuration: {
        rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
      },
    });

    expect(lockedContestId).toBeTruthy();
    expect(selectableContestId).toBeTruthy();

    const prisma = getFunctionalPrisma();
    await prisma.contest.update({
      where: {
        id: lockedContestId,
      },
      data: {
        status: ContestStatus.ACTIVE,
      },
    });

    // The event and its one golfer are loaded as test data documents (#3291).
    const tournament = await loadedGolfTournament({ eventName: 'Functional Contest Event', golferNames: [`Functional Contest Player ${randomUUID().slice(0, 8)}`] });
    const sportEvent = { id: tournament.sportEventId };
    createdSportEventIds.push(sportEvent.id);
    const [golfer] = tournament.participants;
    const sportEventParticipant = { id: golfer.sportEventParticipantId };
    createdSportEventParticipantIds.push(sportEventParticipant.id);

    // Tiers are event-owned (plans/124 §4.5/§4.6): the pick-submission flow requires a real
    // tier assignment (TIER_MISSING otherwise), so this fixture needs a SportEventSlotTier.
    await tierByHand(tournament, [{ tierKey: 'tier-1', tierNumber: 1 }], [{ sportEventParticipantId: sportEventParticipant.id, tierKey: 'tier-1', tierOrderIndex: 1 }]);

    await attachContestEvent(selectableContestId, sportEvent.id);


    const lockedEntryResponse = await enterContest({
      throwOnError: false,
      client: member.client,
      path: {
        contestId: lockedContestId,
      },
    });

    expectFunctionalError(lockedEntryResponse, {
      status: 409,
      code: 'CONTEST_ENTRY_LOCKED',
    });

    const entryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId: selectableContestId,
      },
    });

    expect(entryResponse.data.entry.id).toBeTruthy();

    const selectionResponse = await selectContestPick({
      client: commissioner.client,
      path: {
        contestId: selectableContestId,
        entryId: entryResponse.data.entry.id,
        sportEventParticipantId: sportEventParticipant.id,
      },
    });

    expect(selectionResponse.data).toBeDefined();
    // The team's entry takes changes until the entry cutoff, and its commissioner manages the contest (#2873).
    const contestWithEntry = await getContest({ client: commissioner.client, path: { contestId: selectableContestId } });
    expect(contestWithEntry.data.contest).toMatchObject({ canWithdraw: true, canManage: true });

    const leaveAfterSelectionResponse = await withdrawContestEntry({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId: selectableContestId,
        entryId: entryResponse.data.entry.id,
      },
    });

    // Withdrawing goes until the entry cutoff, picks made or not (#2673): the entry goes with its pick.
    expect(leaveAfterSelectionResponse.response?.status).toBe(200);
    const contestAfterLeave = await getContest({ client: commissioner.client, path: { contestId: selectableContestId } });
    expect(contestAfterLeave.data.contest).toMatchObject({ myEntryIds: [], canWithdraw: false, entryRefusal: null });
  });

  // pool-master-dxd.13 — pre-event-start, non-owning squad members must not
  // see another team's roster picks via getContestEntry. Owners still see
  // their own picks. Once the contest progresses past the joinable phase,
  // picks become visible to every league member.
  it('redacts contest-entry picks from non-owners while contest is OPEN, reveals after status moves past OPEN', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Visibility Commissioner',
      leagueName: 'Visibility Functional League',
    });
    const member = await buildRegisteredUser({
      displayName: 'Visibility Member',
    });

    const { acceptInvitation, generateInviteLink } = await import('@poolmaster/contract/sdk');

    const inviteLinkResponse = await generateInviteLink({
      client: commissioner.client,
      path: { id: league.id },
      body: { maxUses: 1 },
    });
    const acceptResponse = await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: inviteLinkResponse.data.invitation.inviteCode,
      },
    });
    expect(acceptResponse.data.membership.userId).toBe(member.userId);

    const { contestId } = await seedContestFixture(league.id, {
      name: 'Visibility Contest',
      contestType: ContestType.TIERED,
    });

    expect(contestId).toBeTruthy();

    const prisma = getFunctionalPrisma();
    await prisma.contest.update({
      where: { id: contestId },
      data: { status: ContestStatus.OPEN },
    });

    // The event and its one golfer are loaded as test data documents (#3291).
    const tournament = await loadedGolfTournament({ eventName: 'Visibility Event', golferNames: [`Visibility Golfer ${randomUUID().slice(0, 8)}`] });
    const sportEvent = { id: tournament.sportEventId };
    createdSportEventIds.push(sportEvent.id);
    const [golfer] = tournament.participants;
    const participant = { id: golfer.participantId, name: golfer.participantName };
    const sportEventParticipant = { id: golfer.sportEventParticipantId };
    createdSportEventParticipantIds.push(sportEventParticipant.id);

    await attachContestEvent(contestId, sportEvent.id);


    // Member enters and adds a roster pick.
    const memberEntryResponse = await enterContest({
      client: member.client,
      path: { contestId },
    });
    const memberEntryId = memberEntryResponse.data.entry.id;
    expect(memberEntryId).toBeTruthy();

    await prisma.contestEntryPick.create({
      data: {
        entryId: memberEntryId,
        sportEventParticipantId: sportEventParticipant.id,
        isAutoPicked: false,
      },
    });

    // 1) Commissioner viewing the member's entry while contest is OPEN gets a 404 while it is a
    //    draft (#4263), and once it is submitted must NOT receive participant picks. Defect this test catches:
    //    pre-event-start picks were visible to anyone in the league.
    const draftResponse = await getContestEntry({ throwOnError: false, client: commissioner.client, path: { contestId, entryId: memberEntryId } });
    expect(draftResponse.response?.status).toBe(404);
    await prisma.contestEntrySlot.updateMany({ where: { contestEntryId: memberEntryId }, data: { status: ContestEntryStatus.SUBMITTED, submittedAt: new Date() } });
    const preEventNonOwnerResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: memberEntryId,
      },
    });
    expect(preEventNonOwnerResponse.data.entry.id).toBe(memberEntryId);
    expect(preEventNonOwnerResponse.data.entry.picksCount).toBe(1);
    expect(preEventNonOwnerResponse.data.entry.lineups).toEqual([]);

    // 2) Member viewing their OWN entry while contest is OPEN must see picks.
    const preEventOwnerResponse = await getContestEntry({
      client: member.client,
      path: {
        contestId,
        entryId: memberEntryId,
      },
    });
    expect(preEventOwnerResponse.data.entry.picksCount).toBe(1);
    expect(preEventOwnerResponse.data.entry.lineups.flatMap(({ picks }) => picks).length).toBe(1);
    expect(preEventOwnerResponse.data.entry.lineups.flatMap(({ picks }) => picks)[0]?.participantId).toBe(participant.id);

    // 3) Start the event and move the contest past OPEN, as going live does; non-owners now
    //    see picks (an event's picks are revealed when it starts, #713).
    // A contest's window starts with the slot it covers (#2013), at its posted start (#3010): the feed
    // states the tournament begun, its start just past, and picks show once the slot's lock passes
    // (#3078), which the lock-time writer works out from that start.
    await tournament.start();
    await prisma.contest.update({
      where: { id: contestId },
      data: { status: ContestStatus.ACTIVE },
    });
    const postEventNonOwnerResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: memberEntryId,
      },
    });
    expect(postEventNonOwnerResponse.data.entry.picksCount).toBe(1);
    expect(postEventNonOwnerResponse.data.entry.lineups.flatMap(({ picks }) => picks).length).toBe(1);
    expect(postEventNonOwnerResponse.data.entry.lineups.flatMap(({ picks }) => picks)[0]?.participantId).toBe(participant.id);
  });

  // pool-master-dxd.13 — listContestEntries must mirror the same redaction
  // contract: pre-event-start entries[].participants is omitted for non-owning entries, and the
  // requester's own entries still bundle participants. Post-event-start
  // every entry includes participants[].
  it('listContestEntries answers each listed entry\'s id, name and team, before picks are revealed and after, and no pick on any row of a contest without one pick a slot', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'List Visibility Commissioner',
      leagueName: 'List Visibility Functional League',
    });
    const member = await buildRegisteredUser({
      displayName: 'List Visibility Member',
    });

    const { acceptInvitation, generateInviteLink, listContestEntries: listContestEntriesOp } = await import('@poolmaster/contract/sdk');

    const inviteLinkResponse = await generateInviteLink({
      client: commissioner.client,
      path: { id: league.id },
      body: { maxUses: 1 },
    });
    await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: inviteLinkResponse.data.invitation.inviteCode,
      },
    });

    const { contestId } = await seedContestFixture(league.id, {
      name: 'List Visibility Contest',
      contestType: ContestType.TIERED,
    });
    expect(contestId).toBeTruthy();

    const prisma = getFunctionalPrisma();
    await prisma.contest.update({
      where: { id: contestId },
      data: { status: ContestStatus.OPEN },
    });

    // The event and its one golfer are loaded as test data documents (#3291).
    const tournament = await loadedGolfTournament({ eventName: 'List Visibility Event', golferNames: [`List Visibility Golfer ${randomUUID().slice(0, 8)}`] });
    const sportEvent = { id: tournament.sportEventId };
    createdSportEventIds.push(sportEvent.id);
    const [golfer] = tournament.participants;
    const sportEventParticipant = { id: golfer.sportEventParticipantId };
    createdSportEventParticipantIds.push(sportEventParticipant.id);

    await attachContestEvent(contestId, sportEvent.id);

    // Both squads enter and pick.
    const commissionerEntryResponse = await enterContest({
      client: commissioner.client,
      path: { contestId },
    });
    const memberEntryResponse = await enterContest({
      client: member.client,
      path: { contestId },
    });
    const commissionerEntryId = commissionerEntryResponse.data.entry.id;
    const memberEntryId = memberEntryResponse.data.entry.id;

    await prisma.contestEntryPick.create({
      data: {
        entryId: commissionerEntryId,
        sportEventParticipantId: sportEventParticipant.id,
        isAutoPicked: false,
      },
    });
    await prisma.contestEntryPick.create({
      data: {
        entryId: memberEntryId,
        sportEventParticipantId: sportEventParticipant.id,
        isAutoPicked: false,
      },
    });

    // Another team's entry is listed only once submitted (#1739): the commissioner's is.
    // A roster entry keeps one slot row (#2016).
    const submitted = await prisma.contestEntrySlot.updateMany({
      where: { contestEntryId: commissionerEntryId },
      data: { status: 'SUBMITTED', submittedAt: new Date() },
    });
    expect(submitted.count).toBe(1);

    // Before the event starts, the member sees both entries as rows with no picks: their own
    // and the commissioner's submitted one. One entry's picks are read by getContestEntry.
    const rowKeys = (rows: readonly object[]) => rows.map((row) => Object.keys(row).sort());
    const preEventListResponse = await listContestEntriesOp({
      client: member.client,
      path: { contestId },
    });
    const preEntries = preEventListResponse.data.entries;
    expect(preEntries.map((entry) => entry.id).sort()).toEqual([memberEntryId, commissionerEntryId].sort());
    expect(rowKeys(preEntries)).toEqual([['currentPick', 'currentSlotStatus', 'id', 'name', 'squad'], ['currentPick', 'currentSlotStatus', 'id', 'name', 'squad']]);
    expect(preEntries.map((entry) => entry.currentPick)).toEqual([null, null]);
    // Only the member's own row says whether its picks are in.
    expect(Object.fromEntries(preEntries.map((entry) => [entry.id, entry.currentSlotStatus]))).toEqual({ [memberEntryId]: 'DRAFT', [commissionerEntryId]: null });

    // Start the event and move the contest past OPEN, as going live does: picks are revealed,
    // and the list still answers rows alone.
    await tournament.start();
    await prisma.contest.update({
      where: { id: contestId },
      data: { status: ContestStatus.ACTIVE },
    });
    const postEventListResponse = await listContestEntriesOp({
      client: member.client,
      path: { contestId },
    });
    expect(rowKeys(postEventListResponse.data.entries)).toEqual([['currentPick', 'currentSlotStatus', 'id', 'name', 'squad'], ['currentPick', 'currentSlotStatus', 'id', 'name', 'squad']]);
    expect(postEventListResponse.data.entries.map((entry) => entry.currentPick)).toEqual([null, null]);
  });
});
