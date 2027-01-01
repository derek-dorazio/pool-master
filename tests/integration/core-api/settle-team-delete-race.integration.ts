/**
 * A contest's settlement and a root admin's delete of a team entered in it, at the same moment.
 * Settlement writes the contest's standings and finishes, whose foreign keys take key-share locks
 * on the contest and on each finishing team; the delete takes the team `FOR UPDATE`, then the
 * contest (`architecture-rules.md` §5). Settlement takes its teams' key-share locks first, so the
 * two take turns (#3547). A holder on its own connection holds a row both need, so each test fixes
 * which of them waits first.
 */
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { Sport } from '@poolmaster/shared/domain';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { statusOf } from '../../support/api-error-definitions';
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
  withoutJsonBodyHeaders,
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
const deleteTeam = (leagueId: string, squadId: string, headers: Record<string, string>) =>
  getApp().inject({ method: 'DELETE', url: API_ROUTES.squads.detail(leagueId, squadId), headers: withoutJsonBodyHeaders(headers) });
/** Each team's championship finish in the contest, by team. */
const finishesOf = async (contestId: string) => Object.fromEntries((await getPrisma().contestSquadFinish.findMany({ where: { contestId }, select: { squadId: true, place: true } }))
  .map(({ squadId, place }) => [squadId, place]));

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/**
 * A finished golf event, an ACTIVE contest on it, and two teams with a submitted, scored entry in
 * it each: one inactive, which the root admin deletes, and one that stays.
 */
async function settleableContestWithInactiveTeam() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Settle Delete ${suffix}` });
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `SDR${suffix.toUpperCase()}`, name: `Settle Delete League ${suffix}` } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
  const team = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Gone Team ${suffix}`, status: 'INACTIVE' } });
  const stays = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Staying Team ${suffix}` } });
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
  return { league, team, stays, contest, rootAdmin };
}

describe('A contest\'s settlement and the delete of a team entered in it, at the same moment (#3547)', () => {
  it('settles the contest and refuses the delete with SQUAD_DELETE_HAS_RESULTS, never a deadlock, when the settlement waits first', async () => {
    const { league, team, stays, contest, rootAdmin } = await settleableContestWithInactiveTeam();
    // Another writer holds the contest, so both make every read they make before it.
    const holder = holdContestLocks(getPrisma(), [contest.id]);
    const holderPid = await holder.ready;

    const settled = settleAsJob(contest.id);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const deletion = deleteTeam(league.id, team.id, rootAdmin.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [settleOutcome, deleteOutcome] = await Promise.allSettled([settled, deletion]);

    expect(settleOutcome).toMatchObject({ status: 'fulfilled', value: { completed: true } });
    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: statusOf('SQUAD_DELETE_HAS_RESULTS') } });
    expect(deleteOutcome.status === 'fulfilled' && deleteOutcome.value.json<{ error: { code: string } }>().error.code).toBe('SQUAD_DELETE_HAS_RESULTS');
    await expect(getPrisma().squad.findUnique({ where: { id: team.id }, select: { id: true } })).resolves.not.toBeNull();
    await expect(finishesOf(contest.id)).resolves.toEqual({ [team.id]: 1, [stays.id]: 1 });
  });

  it('deletes the team, and settles the contest without it as if it had been deleted before, when the delete takes the team first', async () => {
    const { league, team, stays, contest, rootAdmin } = await settleableContestWithInactiveTeam();
    // Another writer holds the team, so both make every read they make before it.
    const holder = holdTransaction(getPrisma(), (tx) => tx.$queryRaw`SELECT id FROM "squads" WHERE id = ${team.id}::uuid FOR UPDATE`);
    const holderPid = await holder.ready;

    const deletion = deleteTeam(league.id, team.id, rootAdmin.headers);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 1);
    const settled = settleAsJob(contest.id);
    await waitUntilBlockedThrough(getPrisma(), holderPid, 2);
    await holder.release();
    const [deleteOutcome, settleOutcome] = await Promise.allSettled([deletion, settled]);

    expect(deleteOutcome).toMatchObject({ status: 'fulfilled', value: { statusCode: 200 } });
    expect(settleOutcome).toMatchObject({ status: 'fulfilled', value: { completed: true, standingsUpserted: 1 } });
    await expect(getPrisma().squad.findUnique({ where: { id: team.id }, select: { id: true } })).resolves.toBeNull();
    await expect(finishesOf(contest.id)).resolves.toEqual({ [stays.id]: 1 });
  });

  it('settles a contest whose team was deleted just before exactly as the delete-first race does: the staying team alone, first', async () => {
    const { league, team, stays, contest, rootAdmin } = await settleableContestWithInactiveTeam();

    expect((await deleteTeam(league.id, team.id, rootAdmin.headers)).statusCode).toBe(200);

    await expect(settleAsJob(contest.id)).resolves.toMatchObject({ completed: true, standingsUpserted: 1 });
    await expect(finishesOf(contest.id)).resolves.toEqual({ [stays.id]: 1 });
  });
});
