/**
 * A contest's settlement and the permanent delete of its inactive league, at the same moment.
 * Settlement takes its entered teams' key-share locks, then the contest (#3547); the league delete
 * takes the league's row, then its teams `FOR UPDATE` in id order, then its contests
 * (`architecture-rules.md` §5: league, team, contest), so the two take turns (#3556). Before, the
 * delete took the contests first and the teams only in its `squad.deleteMany`, the opposite order
 * to settlement's, and the two could deadlock. A holder on its own connection holds the contest,
 * so each test fixes which of them waits first.
 */
import { randomUUID } from 'node:crypto';
import { Sport } from '@poolmaster/shared/domain';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { unitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAdapters,
  integrationSettlementWiring,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { holdContestLocks, holdTransaction, waitUntilBlockedThrough } from '../contest-lock';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { sportRowKeys } from '../../support/sport-rows';
import { freshEventEdition } from '../../support/event-edition';
import { createSlottedEvent, createEventRounds } from '../../support/slotted-events';
import { participantLeagueId } from '../../support/participant-league';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { TEST_SCORING, newScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { enterGolfRound } from '../golf-rounds';
import { JOB_UNIT_OF_WORK } from '../../support/system-config';

const EVENT_END = new Date('2026-05-31T22:00:00.000Z');

const settlementService = () => calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
/** The settle job's one unit of work, as the runner opens it. */
const settleAsJob = (contestId: string) => viaJobHandler(() => unitOfWork(getAppPrisma(), () => settlementService().settleContest(contestId, { settleAt: EVENT_END }), JOB_UNIT_OF_WORK));
/** The commissioner's permanent delete of the league, through the real route. */
const deleteLeague = (leagueId: string, leagueCode: string, headers: Record<string, string>) =>
  getApp().inject({ method: 'DELETE', url: `/api/v1/leagues/${leagueId}`, headers, payload: { leagueCode } });
beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/**
 * An inactive league with a finished golf event, an ACTIVE contest on it still to settle, and two
 * teams with a submitted, scored entry in it each. Its commissioner deletes the league.
 */
async function settleableContestInInactiveLeague() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `League Delete ${suffix}` });
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `LDR${suffix.toUpperCase()}`, name: `League Delete ${suffix}`, status: 'INACTIVE' } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
  const team = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `First Team ${suffix}` } });
  const stays = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Second Team ${suffix}` } });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Settle Delete Open ${suffix}`, status: 'COMPLETED', slots: [{ startsAt: new Date('2026-05-28T12:00:00.000Z'), endsAt: EVENT_END }] });
  await createEventRounds(prisma, event.id, 1);
  const golfers = [];
  for (const [index, scoreToPar] of [-4, 1].entries()) {
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Golfer ${String(index)} ${suffix}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' } });
    golfers.push(await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } }));
    await enterGolfRound(event.id, 1, [{ participantId: participant.id, strokes: 72 + scoreToPar, scoreToPar }]);
  }
  const contest = await prisma.contest.create({ data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Settle Delete Contest ${suffix}`, status: 'ACTIVE', contestType: 'TIERED' } });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, TEST_SCORING),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
    },
  });
  for (const [entryNumber, squad] of [team, stays].entries()) {
    const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: entryNumber + 1, name: `${squad.name} Entry`, slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) } });
    await prisma.contestEntryPick.createMany({ data: golfers.map((golfer) => ({ entryId: entry.id, sportEventParticipantId: golfer.id })) });
  }
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  const seasonSlotIds = (await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } })).map((slot) => slot.sportLeagueSeasonCompetitionSlotId);
  await setSlotStatusByHand(prisma, seasonSlotIds, 'COMPLETED', rootAdmin.user.id);
  return { league, teams: [team, stays], contest, owner };
}

describe('A contest\'s settlement and the delete of its inactive league, at the same moment (#3556)', () => {
  it('deletes the league with its contest and teams, and the settlement behind it answers nothing settled without failing, when the delete waits for the contest first (#3574)', async () => {
    const { league, teams, contest, owner } = await settleableContestInInactiveLeague();
    // Another writer holds the contest, so both make every read they make before it.
    const holder = holdContestLocks(getPrisma(), [contest.id]);
    const holderPid = await holder.ready;

    const deletion = deleteLeague(league.id, league.leagueCode, owner.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const settled = settleAsJob(contest.id);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [deleteOutcome, settleOutcome] = await Promise.allSettled([deletion, settled]);

    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    // The contest went with the league while the settlement waited: nothing was left to settle.
    expect(settleOutcome).toMatchObject({ status: 'fulfilled', value: { contestId: contest.id, slotsSettled: 0, standingsUpserted: 0 } });
    await expect(getPrisma().league.findUnique({ where: { id: league.id }, select: { id: true } })).resolves.toBeNull();
    await expect(getPrisma().squad.count({ where: { id: { in: teams.map((team) => team.id) } } })).resolves.toBe(0);
    await expect(getPrisma().contest.findUnique({ where: { id: contest.id }, select: { id: true } })).resolves.toBeNull();
  });

  it('settles the contest and then deletes the league with it, never a deadlock, when the settlement waits for the contest first', async () => {
    const { league, teams, contest, owner } = await settleableContestInInactiveLeague();
    const holder = holdContestLocks(getPrisma(), [contest.id]);
    const holderPid = await holder.ready;

    const settled = settleAsJob(contest.id);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const deletion = deleteLeague(league.id, league.leagueCode, owner.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [settleOutcome, deleteOutcome] = await Promise.allSettled([settled, deletion]);

    expect(settleOutcome).toMatchObject({ status: 'fulfilled', value: { completed: true } });
    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    await expect(getPrisma().league.findUnique({ where: { id: league.id }, select: { id: true } })).resolves.toBeNull();
    await expect(getPrisma().squad.count({ where: { id: { in: teams.map((team) => team.id) } } })).resolves.toBe(0);
  });

  it('settles the contest without waiting while a seat write or status move holds its teams and a join holds its league, the league taken only by key share', async () => {
    const { league, teams, contest } = await settleableContestInInactiveLeague();
    // A team's seat writes and status moves hold it FOR NO KEY UPDATE (squadForSeats); a join holds the league the same way.
    const holder = holdTransaction(getPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${league.id}::uuid FOR NO KEY UPDATE`;
      for (const team of [...teams].sort((left, right) => left.id.localeCompare(right.id))) {
        await tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${team.id}::uuid FOR NO KEY UPDATE`;
      }
    });
    await holder.ready;

    try {
      await expect(settleAsJob(contest.id)).resolves.toMatchObject({ completed: true });
    } finally {
      await holder.release();
    }
  });
});
