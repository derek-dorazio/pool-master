import {
  createContest,
  deleteContest,
  enterContest,
  getContest,
  getContestEntry,
  getContestConfiguration,
  getSportLeague,
  withdrawContestEntry,
  listContestEntries,
  listContestConfigTemplates,
  listMyContestEntries,
  listContests,
  listSportLeagues,
  openContest,
  updateContestEntry,
  selectContestPick,
} from '@poolmaster/shared/generated/hey-api';
import { ContestEntryDeletionResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import {
  ContestStatus,

  ParticipantType,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import { attachContestEvent, buildLeagueWithCommissioner, buildRegisteredUser, rootAdminUserId, seedContestFixture, placedTemplate } from './builders';
import { setEventSlotsStatusByHand } from '../support/slot-status-by-hand';
import { refreshEventLockRows } from '../support/lock-rows';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
  getSdkClient,
} from './setup';
import { randomUUID } from 'node:crypto';
import { freshEventEdition } from '../support/event-edition';
import { seededSportLeagueId } from '../support/contest-setups';
import { expectDefined } from '../support/expect-defined';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { participantLeagueId } from '../support/participant-league';
import { sportRowKeys } from '../support/sport-rows';
import { defineTiersByHand, valueByHand, tierSetSlot } from '../support/event-tier-sets';
import { createSlottedEvent } from '../support/slotted-events';

const createdParticipantIds: string[] = [];
const createdSportEventIds: string[] = [];
const createdSportEventParticipantIds: string[] = [];

async function cleanupContestArtifacts(): Promise<void> {
  const prisma = getFunctionalPrisma();

  if (createdSportEventParticipantIds.length > 0) {
    await prisma.contestEntryPick.deleteMany({
      where: {
        sportEventParticipantId: {
          in: createdSportEventParticipantIds,
        },
      },
    });
    await prisma.sportEventParticipantStanding.deleteMany({
      where: {
        sportEventParticipantId: {
          in: createdSportEventParticipantIds,
        },
      },
    });
    await prisma.sportEventSlotParticipantValuation.deleteMany({
      where: {
        sportEventParticipantId: {
          in: createdSportEventParticipantIds,
        },
      },
    });
    await prisma.sportEventParticipant.deleteMany({
      where: {
        id: {
          in: createdSportEventParticipantIds,
        },
      },
    });
    createdSportEventParticipantIds.length = 0;
  }

  if (createdSportEventIds.length > 0) {
    // A slot's tiers (SportEventSlotTier) and the rounds must clear
    // before the SportEvent delete below.
    await prisma.sportEventSlotTier.deleteMany({
      where: {
        slot: { sportEventId: {
          in: createdSportEventIds,
        } },
      },
    });
    await prisma.sportEventRound.deleteMany({
      where: {
        sportEventId: {
          in: createdSportEventIds,
        },
      },
    });
    await unlinkContestsFromSportEvents(prisma, createdSportEventIds);
    await prisma.sportEvent.deleteMany({
      where: {
        id: {
          in: createdSportEventIds,
        },
      },
    });
    createdSportEventIds.length = 0;
  }

  if (createdParticipantIds.length > 0) {
    await prisma.participant.deleteMany({
      where: {
        id: {
          in: createdParticipantIds,
        },
      },
    });
    createdParticipantIds.length = 0;
  }

}

async function seedImportedGolfEvent(options: {
  eventName: string;
  participantCount: number;
  /** How many tiers the field is split across, round-robin. Defaults to one tier. */
  tierCount?: number;
}) {
  const prisma = getFunctionalPrisma();
  const now = new Date();
  const startDate = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
  const sport = await prisma.sport.upsert({
    where: { sport: 'GOLF' },
    create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
    update: {},
  });

  const sportEvent = await createSlottedEvent(prisma, {
    ...(await freshEventEdition(prisma, { onPgaTour: true })),
    name: options.eventName,
    slots: [{ startsAt: startDate }],
    status: 'SCHEDULED',
  });
  createdSportEventIds.push(sportEvent.id);

  // Tiers are event-owned now (plans/124 §4.5/§4.6) — a tiered contest's
  // draft/pick flow requires every selectable golfer to have a real tier
  // assignment (TIER_MISSING otherwise), so this fixture needs one covering
  // the whole field, not just the SportEventParticipant rows.
  const tierCount = options.tierCount ?? 1;
  const tierKeyOf = (tierIndex: number) => String.fromCharCode(65 + tierIndex);
  const slot = await tierSetSlot(prisma, sportEvent.id);
  await defineTiersByHand(prisma, slot, Array.from({ length: tierCount }, (_, tierIndex) => ({ tierKey: tierKeyOf(tierIndex), tierNumber: tierIndex + 1 })));

  const seededParticipants: Array<{
    participantId: string;
    sportEventParticipantId: string;
    participantName: string;
  }> = [];

  for (let index = 0; index < options.participantCount; index += 1) {
    const participant = await prisma.participant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: `Managed Contest Golfer ${index + 1}-${randomUUID().slice(0, 8)}`,
        participantType: ParticipantType.INDIVIDUAL,
      },
    });
    createdParticipantIds.push(participant.id);

    const sportEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId: sportEvent.id,
        participantId: participant.id,
      },
    });
    createdSportEventParticipantIds.push(sportEventParticipant.id);
    await valueByHand(prisma, slot, [{ sportEventParticipantId: sportEventParticipant.id, tierKey: tierKeyOf(index % tierCount), tierOrderIndex: Math.floor(index / tierCount) + 1 }]);

    seededParticipants.push({
      participantId: participant.id,
      sportEventParticipantId: sportEventParticipant.id,
      participantName: participant.name,
    });
  }

  return {
    sportEventId: sportEvent.id,
    participants: seededParticipants,
  };
}

afterEach(async () => {
  await cleanupContestArtifacts();
  await cleanupFunctionalData();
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
        sportLeagueId: await seededSportLeagueId(getFunctionalPrisma(), 'GOLF', 'PGA TOUR'),
      },
    });

    expect(templatesResponse.data?.templates.length).toBeGreaterThan(0);
    const defaultTemplate = templatesResponse.data?.templates.find(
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

    expect(configurationResponse.data?.contest.id).toBe(contestId);
    expect(configurationResponse.data?.contest.templateId).toBe(defaultTemplate?.id);
    // A draft on an event still to start, picking from a loaded field, has nothing holding Open back (#2015).
    expect(configurationResponse.data?.contest.openBlockedBy).toBeNull();
    // A draft that is not squares can still move to another start (#2634).
    expect(configurationResponse.data?.contest.canChangeCoverage).toBe(true);
    // A draft's rules can still be edited (#2873).
    expect(configurationResponse.data?.contest.canEditRules).toBe(true);
    const templateRules = expectDefined(defaultTemplate).configuration;
    if (templateRules.contestType === ContestType.PICK_EM || templateRules.contestType === ContestType.BRACKET || templateRules.contestType === ContestType.SURVIVOR
      || templateRules.contestType === ContestType.SQUARES) {
      throw new Error('the default golf template is a roster template');
    }
    expect(configurationResponse.data?.contest.configuration).toMatchObject({
      contestType: templateRules.contestType,
      countedScores: templateRules.countedScores,
    });
    expect(configurationResponse.data?.contest.sportEvents.map((event) => event.sportEventId)).toEqual([
      importedEvent.sportEventId,
    ]);
    // pool-master-41t — the commissioner detail echoes the linked event's
    // effective tiers read-only (plans/124 §4.6/§5.3). seedImportedGolfEvent
    // splits the 80-golfer field across six tiers.
    const echoedTiers = configurationResponse.data?.contest.sportEvents[0]?.effectiveTiers ?? [];
    expect(echoedTiers).toHaveLength(6);
    expect(echoedTiers[0]).toMatchObject({
      tierKey: 'A',
      tierNumber: 1,
    });
    expect(echoedTiers.reduce((total, tier) => total + tier.assignments.length, 0)).toBe(80);

    // #117 — a draft takes no entries until the commissioner opens it to the league.
    const draftEntryResponse = await enterContest({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId,
      },
    });
    expectFunctionalError(draftEntryResponse, { status: 400, code: 'CONTEST_ENTRY_LOCKED' });

    const openResponse = await openContest({
      client: commissioner.client,
      path: { id: league.id, contestId },
    });
    expect(openResponse.data?.contest.status).toBe(ContestStatus.OPEN);

    const entryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(entryResponse.data?.contestId).toBe(contestId);
    expect(entryResponse.data?.entry.entryNumber).toBe(1);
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
        sportLeagueId: await seededSportLeagueId(getFunctionalPrisma(), 'GOLF', 'PGA TOUR'),
      },
    });
    const defaultTemplate = templatesResponse.data?.templates.find(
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

    const contestId = createResponse.data?.contest.id as string;
    const openResponse = await openContest({
      client: commissioner.client,
      path: { id: league.id, contestId },
    });
    expect(openResponse.data?.contest.status).toBe(ContestStatus.OPEN);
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
        entryId: firstEntryResponse.data?.entry.id as string,
        sportEventParticipantId: selectedParticipant.sportEventParticipantId,
      },
    });

    expect(selectionResponse.data?.contestId).toBe(contestId);
    expect(selectionResponse.data?.picks).toHaveLength(1);
    expect(selectionResponse.data?.picks[0]?.participantId).toBe(
      selectedParticipant.sportEventParticipantId,
    );
    expect(selectionResponse.data?.entryStatus).toBe('DRAFT');

    const entryDetailResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: firstEntryResponse.data?.entry.id as string,
      },
    });

    expect(entryDetailResponse.data?.entry.participants).toEqual([
      expect.objectContaining({
        participantId: selectedParticipant.participantId,
        participantName: selectedParticipant.participantName,
        participantStatus: 'ACTIVE',
      }),
    ]);

    const outsiderSelectionResponse = await selectContestPick({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId,
        entryId: secondEntryResponse.data?.entry.id as string,
        sportEventParticipantId: outsiderParticipant.sportEventParticipantId,
      },
    });

    expectFunctionalError(outsiderSelectionResponse, {
      status: 400,
      code: 'PARTICIPANT_NOT_IN_EVENT',
    });
  });

  it('lets a signed-out visitor read the active contest templates, each with its name and description, for the How to Play page', async () => {
    const response = await listContestConfigTemplates({ throwOnError: false, client: getSdkClient(), query: { active: true } });

    expect(response.response?.status).toBe(200);
    const templates = expectDefined(response.data).templates;
    const sportLeagues = expectDefined((await listSportLeagues({ client: getSdkClient() })).data).sportLeagues;
    const sportOf = new Map(sportLeagues.map((sportLeague) => [sportLeague.id, sportLeague.sport]));
    expect(new Set(templates.map((template) => sportOf.get(template.sportLeagueId)))).toEqual(new Set(Object.values(Sport)));
    expect(templates.every((template) => template.active && template.name.length > 0 && template.description.length > 0)).toBe(true);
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

  it('still refuses a signed-out visitor one sport league\'s own read with 401', async () => {
    const list = expectDefined((await listSportLeagues({ client: getSdkClient() })).data).sportLeagues;
    const response = await getSportLeague({ throwOnError: false, client: getSdkClient(), path: { sportLeagueId: expectDefined(list[0]).id } });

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
        sportLeagueId: await seededSportLeagueId(getFunctionalPrisma(), 'GOLF', 'PGA TOUR'),
      },
    });
    const defaultTemplate = templatesResponse.data?.templates.find(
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

    const listResponse = await listContests({
      client: commissioner.client,
      path: {
        id: league.id,
      },
    });

    expect(listResponse.data).toBeDefined();
    const listedContest = listResponse.data?.contests.find((contest) => contest.id === contestId);
    expect(listedContest).toBeDefined();
    expect(listedContest?.name).toBe('Functional Contest');
    expect(listedContest?.status).toBe('DRAFT');
    expect(listedContest?.sportEvents).toEqual([]);

    const detailResponse = await getContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(detailResponse.data).toBeDefined();
    expect(detailResponse.data?.contest.id).toBe(contestId);
    expect(detailResponse.data?.contest.name).toBe('Functional Contest');
    expect(detailResponse.data?.contest.status).toBe('DRAFT');
    expect(detailResponse.data?.contest.leagueId).toBe(league.id);
    expect(detailResponse.data?.contest.contestType).toBe('BUDGET_PICK');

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

    // A team with no entry yet can enter, on the single read and the league's list alike (#2633).
    expect((await getContest({ client: commissioner.client, path: { contestId } })).data?.contest.canEnter).toBe(true);
    expect((await listContests({ client: commissioner.client, path: { id: league.id } })).data?.contests.find((contest) => contest.id === contestId)?.canEnter).toBe(true);
    // And it takes entries, on both reads (#2881).
    expect((await getContest({ client: commissioner.client, path: { contestId } })).data?.contest.entriesOpen).toBe(true);
    expect((await listContests({ client: commissioner.client, path: { id: league.id } })).data?.contests.find((contest) => contest.id === contestId)?.entriesOpen).toBe(true);

    const enterResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(enterResponse.data).toBeDefined();
    expect(enterResponse.data?.contestId).toBe(contestId);
    // The fixture contest covers no slot yet, so the entry holds no slot status.
    expect(enterResponse.data?.entry.slots).toEqual([]);
    expect(enterResponse.data?.entry.entryNumber).toBe(1);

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
    expect(entriesResponse.data?.contestId).toBe(contestId);
    expect(entriesResponse.data?.entries).toHaveLength(1);

    // The contest read names the viewer's entry and counts it among every entry, drafts
    // included, but not among submitted ones (#1197).
    const contestWithEntry = await getContest({ client: commissioner.client, path: { contestId } });
    // At its one entry the team is at its limit, so no read offers another, as the create refuses one (#2633).
    expect(contestWithEntry.data?.contest).toMatchObject({
      myEntryIds: [enterResponse.data?.entry.id],
      entryCount: 0,
      enteredSquadCount: 0,
      allEntryCount: 1,
      canEnter: false,
    });
    // The league-wide read lists it among the viewer's entries in current contests (#1197).
    const myEntriesWithEntry = await listMyContestEntries({ client: commissioner.client, path: { id: league.id } });
    expect(myEntriesWithEntry.data?.entries.map((entry) => entry.id)).toEqual([enterResponse.data?.entry.id]);

    // The league's contest list counts submitted entries only (#481): this one is still an
    // unsubmitted draft with no picks, so it is listed above but not counted.
    const listedWithEntry = await listContests({
      client: commissioner.client,
      path: { id: league.id },
    });
    expect(listedWithEntry.data?.contests.find((contest) => contest.id === contestId)?.entryCount).toBe(0);
    expect(listedWithEntry.data?.contests.find((contest) => contest.id === contestId)?.canEnter).toBe(false);

    const leaveResponse = await withdrawContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: expectDefined(enterResponse.data).entry.id,
      },
    });

    expectMatchesSchema(ContestEntryDeletionResponseSchema, leaveResponse.data);
    expect(leaveResponse.data?.contestId).toBe(contestId);
    expect(leaveResponse.data?.deleted).toBe(true);

    const afterLeaveEntries = await listContestEntries({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(afterLeaveEntries.data).toBeDefined();
    expect(afterLeaveEntries.data?.entries).toHaveLength(0);

    const contestAfterLeave = await getContest({ client: commissioner.client, path: { contestId } });
    expect(contestAfterLeave.data?.contest).toMatchObject({ myEntryIds: [], allEntryCount: 0 });
    const myEntriesAfterLeave = await listMyContestEntries({ client: commissioner.client, path: { id: league.id } });
    expect(myEntriesAfterLeave.data?.entries).toEqual([]);

    const listedAfterLeave = await listContests({
      client: commissioner.client,
      path: { id: league.id },
    });
    expect(listedAfterLeave.data?.contests.find((contest) => contest.id === contestId)?.entryCount).toBe(0);

    const reenterResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(reenterResponse.data).toBeDefined();
    expect(reenterResponse.data?.contestId).toBe(contestId);
    expect(reenterResponse.data?.entry.slots).toEqual([]);
    expect(reenterResponse.data?.entry.entryNumber).toBe(1);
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
    expect((await listContestEntries({ client: commissioner.client, path: { contestId } })).data?.entries.map((entry) => entry.id)).toEqual([second.id]);

    const reenterResponse = await enterContest({ throwOnError: false, client: commissioner.client, path: { contestId } });

    expect(reenterResponse.response?.status).toBe(201);
    expect(reenterResponse.data?.entry.entryNumber).toBe(3);
    const entries = await listContestEntries({ client: commissioner.client, path: { contestId } });
    expect(entries.data?.entries.map((entry) => entry.entryNumber).sort()).toEqual([2, 3]);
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

    expect(enterResponse.data?.entry.id).toBeTruthy();

    const secondEntry = await prisma.contestEntry.create({
      data: {
        contestId,
        squadId: enterResponse.data?.entry.squadId as string,
        entryNumber: 2,
        name: 'Rename Functional League Entry 2',
      },
    });

    const renameResponse = await updateContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: enterResponse.data?.entry.id as string,
      },
      body: {
        name: 'Sunday Charge',
      },
    });

    expect(renameResponse.data).toBeDefined();
    expect(renameResponse.data?.entry.id).toBe(enterResponse.data?.entry.id);
    expect(renameResponse.data?.entry.name).toBe('Sunday Charge');

    const entriesResponse = await listContestEntries({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    expect(entriesResponse.data?.entries.find((entry) => entry.id === enterResponse.data?.entry.id)?.name)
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
      status: 400,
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

    expect(entryResponse.data?.entry.id).toBeTruthy();
    expect(entryResponse.data?.entry.tiebreakerValue ?? null).toBeNull();
    // The tiebreaker is kept on the entry's row for the contest's event (#2016), so it covers one.
    const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Tiebreaker Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-04-10T12:00:00.000Z') }] });
    createdSportEventIds.push(sportEvent.id);
    await attachContestEvent(contestId, sportEvent.id);

    const updateResponse = await updateContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: entryResponse.data?.entry.id as string,
      },
      body: {
        tiebreakerValue: -12,
      },
    });

    expect(updateResponse.data?.entry.id).toBe(entryResponse.data?.entry.id);
    expect(updateResponse.data?.entry.tiebreakerValue).toBe(-12);

    const refreshedEntryResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: entryResponse.data?.entry.id as string,
      },
    });

    expect(refreshedEntryResponse.data?.entry.tiebreakerValue).toBe(-12);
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

    const sport = await prisma.sport.upsert({
      where: { sport: 'GOLF' },
      create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
      update: {},
    });

    const participant = await prisma.participant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: `Entry Detail Golfer ${randomUUID().slice(0, 8)}`,
        participantType: ParticipantType.INDIVIDUAL,
      },
    });
    createdParticipantIds.push(participant.id);

    const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Entry Detail Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-04-10T12:00:00.000Z') }] });
    createdSportEventIds.push(sportEvent.id);

    const sportEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId: sportEvent.id,
        participantId: participant.id,
      },
    });
    createdSportEventParticipantIds.push(sportEventParticipant.id);

    await attachContestEvent(contestId, sportEvent.id);


    const entryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId,
      },
    });

    const entryId = entryResponse.data?.entry.id;
    expect(entryId).toBeTruthy();

    await prisma.contestEntryPick.create({
      data: {
        entryId: entryId as string,
        sportEventParticipantId: sportEventParticipant.id,
        isAutoPicked: false,
      },
    });

    const detailResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: entryId as string,
      },
    });

    expect(detailResponse.data?.entry.id).toBe(entryId);
    expect(detailResponse.data?.entry.participants).toEqual([
      expect.objectContaining({
        participantId: participant.id,
        participantName: participant.name,
        participantStatus: 'ACTIVE',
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

    const { acceptInvitation, generateInviteLink } = await import('@poolmaster/shared/generated/hey-api');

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
        inviteCode: inviteLinkResponse.data?.invitation.inviteCode as string,
      },
    });
    expect(acceptResponse.data?.membership.userId).toBe(member.userId);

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

    const sport = await prisma.sport.upsert({
      where: { sport: 'GOLF' },
      create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
      update: {},
    });

    const participant = await prisma.participant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: `Functional Contest Player ${randomUUID().slice(0, 8)}`,
        participantType: ParticipantType.INDIVIDUAL,
      },
    });
    createdParticipantIds.push(participant.id);

    const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Functional Contest Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-04-10T12:00:00.000Z') }] });
    createdSportEventIds.push(sportEvent.id);

    const sportEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId: sportEvent.id,
        participantId: participant.id,
      },
    });
    createdSportEventParticipantIds.push(sportEventParticipant.id);

    // Tiers are event-owned (plans/124 §4.5/§4.6): the pick-submission flow requires a real
    // tier assignment (TIER_MISSING otherwise), so this fixture needs a SportEventSlotTier.
    const slot = await tierSetSlot(prisma, sportEvent.id);
    await defineTiersByHand(prisma, slot, [{ tierKey: 'tier-1', tierNumber: 1 }]);
    await valueByHand(prisma, slot, [{ sportEventParticipantId: sportEventParticipant.id, tierKey: 'tier-1', tierOrderIndex: 1, price: 1000 }]);

    await attachContestEvent(selectableContestId, sportEvent.id);


    const lockedEntryResponse = await enterContest({
      throwOnError: false,
      client: member.client,
      path: {
        contestId: lockedContestId,
      },
    });

    expectFunctionalError(lockedEntryResponse, {
      status: 400,
      code: 'CONTEST_ENTRY_LOCKED',
    });

    const entryResponse = await enterContest({
      client: commissioner.client,
      path: {
        contestId: selectableContestId,
      },
    });

    expect(entryResponse.data?.entry.id).toBeTruthy();

    const selectionResponse = await selectContestPick({
      client: commissioner.client,
      path: {
        contestId: selectableContestId,
        entryId: entryResponse.data?.entry.id as string,
        sportEventParticipantId: sportEventParticipant.id,
      },
    });

    expect(selectionResponse.data).toBeDefined();
    // The team's entry takes changes until the entry cutoff, and its commissioner manages the contest (#2873).
    const contestWithEntry = await getContest({ client: commissioner.client, path: { contestId: selectableContestId } });
    expect(contestWithEntry.data?.contest).toMatchObject({ canEditPicks: true, canManage: true });

    const leaveAfterSelectionResponse = await withdrawContestEntry({
      throwOnError: false,
      client: commissioner.client,
      path: {
        contestId: selectableContestId,
        entryId: entryResponse.data?.entry.id as string,
      },
    });

    // Withdrawing goes until the entry cutoff, picks made or not (#2673): the entry goes with its pick.
    expect(leaveAfterSelectionResponse.response?.status).toBe(200);
    const contestAfterLeave = await getContest({ client: commissioner.client, path: { contestId: selectableContestId } });
    expect(contestAfterLeave.data?.contest).toMatchObject({ myEntryIds: [], canWithdraw: false, canEditPicks: false, canEnter: true });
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

    const { acceptInvitation, generateInviteLink } = await import('@poolmaster/shared/generated/hey-api');

    const inviteLinkResponse = await generateInviteLink({
      client: commissioner.client,
      path: { id: league.id },
      body: { maxUses: 1 },
    });
    const acceptResponse = await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: inviteLinkResponse.data?.invitation.inviteCode as string,
      },
    });
    expect(acceptResponse.data?.membership.userId).toBe(member.userId);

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

    const sport = await prisma.sport.upsert({
      where: { sport: 'GOLF' },
      create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
      update: {},
    });

    const participant = await prisma.participant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: `Visibility Golfer ${randomUUID().slice(0, 8)}`,
        participantType: ParticipantType.INDIVIDUAL,
      },
    });
    createdParticipantIds.push(participant.id);

    const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Visibility Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-04-10T12:00:00.000Z') }] });
    createdSportEventIds.push(sportEvent.id);

    const sportEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId: sportEvent.id,
        participantId: participant.id,
      },
    });
    createdSportEventParticipantIds.push(sportEventParticipant.id);

    await attachContestEvent(contestId, sportEvent.id);


    // Member enters and adds a roster pick.
    const memberEntryResponse = await enterContest({
      client: member.client,
      path: { contestId },
    });
    const memberEntryId = memberEntryResponse.data?.entry.id;
    expect(memberEntryId).toBeTruthy();

    await prisma.contestEntryPick.create({
      data: {
        entryId: memberEntryId as string,
        sportEventParticipantId: sportEventParticipant.id,
        isAutoPicked: false,
      },
    });

    // 1) Commissioner viewing the member's entry while contest is OPEN
    //    must NOT receive participant picks. Defect this test catches:
    //    pre-event-start picks were visible to anyone in the league.
    const preEventNonOwnerResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: memberEntryId as string,
      },
    });
    expect(preEventNonOwnerResponse.data?.picksRevealed).toBe(false);
    expect(preEventNonOwnerResponse.data?.entry.id).toBe(memberEntryId);
    expect(preEventNonOwnerResponse.data?.entry.picksCount).toBe(1);
    expect(preEventNonOwnerResponse.data?.entry.participants).toBeUndefined();

    // 2) Member viewing their OWN entry while contest is OPEN must see picks.
    const preEventOwnerResponse = await getContestEntry({
      client: member.client,
      path: {
        contestId,
        entryId: memberEntryId as string,
      },
    });
    expect(preEventOwnerResponse.data?.picksRevealed).toBe(false);
    expect(preEventOwnerResponse.data?.entry.picksCount).toBe(1);
    expect(preEventOwnerResponse.data?.entry.participants?.length).toBe(1);
    expect(preEventOwnerResponse.data?.entry.participants?.[0]?.participantId).toBe(participant.id);

    // 3) Start the event and move the contest past OPEN, as going live does; non-owners now
    //    see picks (an event's picks are revealed when it starts, #713).
    // A contest's window starts with the slot it covers (#2013), at its posted start (#3010): the slot is under way with its event.
    await prisma.sportEvent.update({ where: { id: sportEvent.id }, data: { status: 'IN_PROGRESS' } });
    await setEventSlotsStatusByHand(prisma, sportEvent.id, 'IN_PROGRESS', await rootAdminUserId());
    // poolmaster-allow-computed-write: the slot's posted start passing is what starts it (#3010); its status alone no longer does
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: sportEvent.id } }, data: { startsAt: new Date(Date.now() - 60_000) } });
    // Picks show once the slot's lock passes (#3078), which the lock-time job works out from that start.
    await refreshEventLockRows(prisma, [sportEvent.id]);
    await prisma.contest.update({
      where: { id: contestId },
      data: { status: ContestStatus.ACTIVE },
    });
    const postEventNonOwnerResponse = await getContestEntry({
      client: commissioner.client,
      path: {
        contestId,
        entryId: memberEntryId as string,
      },
    });
    expect(postEventNonOwnerResponse.data?.picksRevealed).toBe(true);
    expect(postEventNonOwnerResponse.data?.entry.picksCount).toBe(1);
    expect(postEventNonOwnerResponse.data?.entry.participants?.length).toBe(1);
    expect(postEventNonOwnerResponse.data?.entry.participants?.[0]?.participantId).toBe(participant.id);
  });

  // pool-master-dxd.13 — listContestEntries must mirror the same redaction
  // contract: pre-event-start the response carries picksRevealed=false,
  // entries[].participants is omitted for non-owning entries, and the
  // requester's own entries still bundle participants. Post-event-start
  // every entry includes participants[].
  it('listContestEntries redacts non-owner picks pre-event and reveals all picks once contest moves past OPEN', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'List Visibility Commissioner',
      leagueName: 'List Visibility Functional League',
    });
    const member = await buildRegisteredUser({
      displayName: 'List Visibility Member',
    });

    const { acceptInvitation, generateInviteLink, listContestEntries: listContestEntriesOp } = await import('@poolmaster/shared/generated/hey-api');

    const inviteLinkResponse = await generateInviteLink({
      client: commissioner.client,
      path: { id: league.id },
      body: { maxUses: 1 },
    });
    await acceptInvitation({
      client: member.client,
      body: {
        inviteCode: inviteLinkResponse.data?.invitation.inviteCode as string,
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

    const sport = await prisma.sport.upsert({
      where: { sport: 'GOLF' },
      create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
      update: {},
    });

    const participant = await prisma.participant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: `List Visibility Golfer ${randomUUID().slice(0, 8)}`,
        participantType: ParticipantType.INDIVIDUAL,
      },
    });
    createdParticipantIds.push(participant.id);

    const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'List Visibility Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-04-10T12:00:00.000Z') }] });
    createdSportEventIds.push(sportEvent.id);

    const sportEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId: sportEvent.id,
        participantId: participant.id,
      },
    });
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
    const commissionerEntryId = commissionerEntryResponse.data?.entry.id as string;
    const memberEntryId = memberEntryResponse.data?.entry.id as string;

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

    // Pre-event-start, member's perspective:
    // - picksRevealed=false at the response level.
    // - the member's own entry has participants[].
    // - the commissioner's entry has picksCount but no participants[].
    const preEventListResponse = await listContestEntriesOp({
      client: member.client,
      path: { contestId },
    });
    expect(preEventListResponse.data?.picksRevealed).toBe(false);
    const preEntries = preEventListResponse.data?.entries ?? [];
    const preMemberEntry = preEntries.find((entry) => entry.id === memberEntryId);
    const preCommissionerEntry = preEntries.find((entry) => entry.id === commissionerEntryId);
    expect(preMemberEntry?.picksCount).toBe(1);
    expect(preMemberEntry?.participants?.length).toBe(1);
    expect(preCommissionerEntry?.picksCount).toBe(1);
    expect(preCommissionerEntry?.participants).toBeUndefined();

    // Start the event and move the contest past OPEN, as going live does. Now member's
    // perspective sees both squads' picks.
    // A contest's window starts with the slot it covers (#2013), at its posted start (#3010): the slot is under way with its event.
    await prisma.sportEvent.update({ where: { id: sportEvent.id }, data: { status: 'IN_PROGRESS' } });
    await setEventSlotsStatusByHand(prisma, sportEvent.id, 'IN_PROGRESS', await rootAdminUserId());
    // poolmaster-allow-computed-write: the slot's posted start passing is what starts it (#3010); its status alone no longer does
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: sportEvent.id } }, data: { startsAt: new Date(Date.now() - 60_000) } });
    // Picks show once the slot's lock passes (#3078), which the lock-time job works out from that start.
    await refreshEventLockRows(prisma, [sportEvent.id]);
    await prisma.contest.update({
      where: { id: contestId },
      data: { status: ContestStatus.ACTIVE },
    });
    const postEventListResponse = await listContestEntriesOp({
      client: member.client,
      path: { contestId },
    });
    expect(postEventListResponse.data?.picksRevealed).toBe(true);
    const postEntries = postEventListResponse.data?.entries ?? [];
    expect(postEntries.find((entry) => entry.id === memberEntryId)?.participants?.length).toBe(1);
    expect(postEntries.find((entry) => entry.id === commissionerEntryId)?.participants?.length).toBe(1);
  });
});
