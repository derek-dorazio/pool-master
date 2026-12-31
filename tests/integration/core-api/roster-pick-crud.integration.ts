/**
 * Integration coverage for roster picks, the durable selection record of a contest entry. On a
 * real contest, entry and sport-event participant, the pick writer adds a member's pick, the
 * table's unique key refuses a second pick of the same golfer, and the pick is removed; a
 * withdrawal takes the entry's picks with it.
 */
import { randomUUID } from 'node:crypto';
import { RosterPickPool } from '@poolmaster/shared/db';
import {
  buildContestEligibleEventTiming,
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { ParticipantType, ContestType } from '@poolmaster/shared/domain';
import type {
  ContestEntryResponse,
  ContestResponse,
  LeagueContextResponse,
} from '@poolmaster/shared/dto';
import { freshEventEdition } from '../../support/event-edition';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { templateForEvent } from '../../support/contest-rows';
import { createSlottedEvent } from '../../support/slotted-events';
import { tierWholeField } from '../../support/event-tier-sets';
import { adaptersOver, seedUnit } from '../../support/adapters-over';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('RosterPick CRUD integration', () => {
  let ownerHeaders: Record<string, string>;
  let leagueId: string;
  let contestId: string;
  let entryId: string;
  let sportEventParticipantId: string;

  beforeAll(async () => {
    const eventTiming = buildContestEligibleEventTiming();
    const owner = await createTestUser({ displayName: 'Roster Pick CRUD Owner' });
    ownerHeaders = owner.headers;

    const leagueRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.create,
      headers: ownerHeaders,
      payload: buildCreateLeaguePayload('Roster Pick CRUD League'),
    });

    expect(leagueRes.statusCode).toBe(201);
    leagueId = leagueRes.json<LeagueContextResponse>().league.id;

    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({
      where: { sport: 'GOLF' },
      create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
      update: {},
    });

    const participant = await prisma.sportLeagueParticipant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: `Tiger Roster Pick CRUD ${randomUUID().slice(0, 8)}`,
        participantType: ParticipantType.INDIVIDUAL,
      },
    });

    const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { onPgaTour: true })), name: 'Roster Pick CRUD Event', status: 'SCHEDULED', slots: [{ startsAt: eventTiming.startDate }] });

    const sportEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId: sportEvent.id,
        participantId: participant.id,
      },
    });
    sportEventParticipantId = sportEventParticipant.id;
    const templateId = await templateForEvent(prisma, sportEvent.id, ContestType.TIERED);
    await tierWholeField(prisma, sportEvent.id, 1);

    const contestRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: ownerHeaders,
      payload: {
        name: 'Roster Pick CRUD Contest',
        sportEventIds: [sportEvent.id],
        contestType: 'TIERED',
        templateId,
        configuration: {
          maxEntriesPerSquad: 1,
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 1,
        },
      },
    });

    expect(contestRes.statusCode).toBe(201);
    contestId = contestRes.json<ContestResponse>().contest.id;

    // A new contest is a draft (#117); members enter only once it is opened to the league.
    const openRes = await getApp().inject({
      method: 'POST',
      url: `${API_ROUTES.contestManagement.detail(leagueId, contestId)}/open`,
      headers: withoutJsonBodyHeaders(ownerHeaders),
    });
    expect(openRes.statusCode).toBe(200);

    const entryRes = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.contests.myEntry(contestId),
      headers: withoutJsonBodyHeaders(ownerHeaders),
    });

    expect([200, 201]).toContain(entryRes.statusCode);
    entryId = entryRes.json<ContestEntryResponse>().entry.id;
  });

  it('adds a member\'s roster pick through the pick writer, refuses a second pick of the same golfer, and removes the pick', async () => {
    const prisma = getPrisma();
    const picks = adaptersOver(prisma).contestEntryPickWriter;

    const pickId = await seedUnit(prisma, async () => picks.addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId, pickedId: sportEventParticipantId, lineupSlot: 1 }));

    expect(await prisma.contestEntryPick.findUniqueOrThrow({ where: { id: pickId } })).toMatchObject({ entryId, sportEventParticipantId, lineupSlot: 1, isAutoPicked: false });
    await expect(seedUnit(prisma, () => picks.addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId, pickedId: sportEventParticipantId, lineupSlot: 3 }))).rejects.toMatchObject({ code: 'P2002' });

    await seedUnit(prisma, async () => picks.removePick({ pool: RosterPickPool.EVENT_FIELD, pickId }));
    expect(await prisma.contestEntryPick.findMany({ where: { entryId } })).toHaveLength(0);
  });

  it('withdraws the member\'s entry with its roster picks before the entry cutoff, answering 200', async () => {
    const prisma = getPrisma();
    // A saved pick for the withdrawal to remove, added as the pick writer adds a member's pick.
    await seedUnit(prisma, async () => adaptersOver(prisma).contestEntryPickWriter.addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId, pickedId: sportEventParticipantId, lineupSlot: 1 }));

    const withdrawRes = await getApp().inject({
      method: 'DELETE',
      url: `/api/v1/contests/${contestId}/entries/${entryId}`,
      headers: withoutJsonBodyHeaders(ownerHeaders),
    });

    expect(withdrawRes.statusCode).toBe(200);
    expect(await prisma.contestEntry.count({ where: { id: entryId } })).toBe(0);
    expect(await prisma.contestEntryPick.count({ where: { entryId } })).toBe(0);
  });
});
