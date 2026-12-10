/**
 * CRUD-style integration coverage for roster picks.
 *
 * This suite stays close to the database because roster picks are now the
 * durable selection record for a contest entry. We create a real contest,
 * real entry, and real sport-event participant, then verify the row can be
 * created, updated, read back, rejected on uniqueness, and deleted.
 */
import { randomUUID } from 'node:crypto';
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

    const participant = await prisma.participant.create({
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

  it('creates, reads, updates, rejects duplicates, and deletes a roster pick', async () => {
    const prisma = getPrisma();

    // poolmaster-allow-computed-write: the table's own create, read, update and unique key are the subject, not the pick service's numbering
    const createdPick = await prisma.contestEntryPick.create({ data: { entryId, sportEventParticipantId, lineupSlot: 1, pickSequence: 1, pickedAt: new Date('2026-04-10T12:05:00.000Z'), isAutoPicked: false } });

    expect(createdPick.entryId).toBe(entryId);
    expect(createdPick.sportEventParticipantId).toBe(sportEventParticipantId);
    expect(createdPick.isAutoPicked).toBe(false);

    const readBack = await prisma.contestEntryPick.findUniqueOrThrow({
      where: { id: createdPick.id },
    });
    expect(readBack.id).toBe(createdPick.id);
    expect(await prisma.contestEntryPick.findMany({ where: { entryId } })).toHaveLength(1);

    // poolmaster-allow-computed-write: the table's own update is the subject
    const updatedPick = await prisma.contestEntryPick.update({ where: { id: createdPick.id }, data: { lineupSlot: 2, pickSequence: 3, isAutoPicked: true } });

    expect(updatedPick.lineupSlot).toBe(2);
    expect(updatedPick.pickSequence).toBe(3);
    expect(updatedPick.isAutoPicked).toBe(true);

    await expect(
      // poolmaster-allow-computed-write: a second pick of the same golfer, which the table's unique key refuses
      prisma.contestEntryPick.create({ data: { entryId, sportEventParticipantId, lineupSlot: 3, pickSequence: 4, pickedAt: new Date('2026-04-10T12:06:00.000Z'), isAutoPicked: false } }),
    ).rejects.toMatchObject({
      code: 'P2002',
    });

    await prisma.contestEntryPick.delete({ where: { id: createdPick.id } });
    expect(await prisma.contestEntryPick.findUnique({ where: { id: createdPick.id } })).toBeNull();
    expect(await prisma.contestEntryPick.findMany({ where: { entryId } })).toHaveLength(0);
  });

  it('withdraws the member\'s entry with its roster picks before the entry cutoff, answering 200', async () => {
    const prisma = getPrisma();
    // poolmaster-allow-computed-write: a saved pick for the withdrawal to remove; how it was numbered is not the subject
    await prisma.contestEntryPick.create({ data: { entryId, sportEventParticipantId, lineupSlot: 1, pickSequence: 1, pickedAt: new Date('2026-04-10T12:05:00.000Z'), isAutoPicked: false } });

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
