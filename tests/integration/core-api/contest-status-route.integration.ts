/**
 * The contest status check (#4095), GET /api/v1/contests/:contestId/status, over the real app and
 * Postgres: who may ask, that viewers share one read of the contest while each is let in on their
 * own, that it loads no event and no entry, and that its lock is the one the contest read shows.
 * No mocks.
 */
import { ContestStatus, ContestType, MatchStatus, PredictionVoidReason, SportEventStatus } from '@poolmaster/shared/domain';
import { ContestResponseSchema, ContestStatusResponseSchema } from '@poolmaster/shared/dto';
import { asWriteRoute, cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, get, okBody, seedEventWithField, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { recordStatements, statementTarget } from '../statement-log';
import { contestOnEvents, withFixtureConfiguration } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';

type Viewer = Awaited<ReturnType<typeof createTestUser>>;

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A contest on a golf event a month out, its league's commissioner, a member, and someone in no league. */
async function seedContest(status: ContestStatus) {
  const prisma = getPrisma();
  const { league, commissioner, suffix } = await seedLeagueWithTeams(0);
  const { event } = await seedEventWithField(2);
  const contest = await prisma.contest.create({
    data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Watched ${suffix}`, status, contestType: ContestType.TIERED },
  });
  await asWriteRoute(() => withFixtureConfiguration(prisma, contest));
  const member = await createTestUser();
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' } });
  return { contestId: contest.id, commissioner, member, outsider: await createTestUser() };
}

const checkStatus = (contestId: string, viewer: Viewer) => get(`/api/v1/contests/${contestId}/status`, viewer);

describe('GET /api/v1/contests/:contestId/status', () => {
  it('the contest status read loads no event and no entry, and answers the lock and first start the contest read shows', async () => {
    const { contestId, member } = await seedContest(ContestStatus.OPEN);

    const { result, statements } = await recordStatements(() => checkStatus(contestId, member));

    const checked = okBody(result, ContestStatusResponseSchema).contestStatus;
    expect(statements.map(({ sql }) => sql).join()).not.toMatch(/"sport_events"|"contest_entries"|"contest_entry_/);
    const { contest } = okBody(await get(`/api/v1/contests/${contestId}`, member), ContestResponseSchema);
    expect(checked).toMatchObject({ contestId, status: ContestStatus.OPEN, locksAt: expectDefined(contest.locksAt), startsAt: expectDefined(contest.startsAt), drawnAt: null, updatedAt: contest.updatedAt });
  });

  it('reads the contest once for two viewers in the same half minute, each let in on their own membership', async () => {
    const { contestId, commissioner, member, outsider } = await seedContest(ContestStatus.OPEN);
    // The joined status read is the one that reads the covered slots; the access check reads contests alone.
    const readsBy = async (viewer: Viewer) => {
      const { result, statements } = await recordStatements(() => checkStatus(contestId, viewer));
      return { status: result.statusCode, reads: statements.filter((statement) => statementTarget(statement) === 'SELECT contests' && statement.sql.includes('"contest_season_slots"')).length };
    };

    await expect(readsBy(member)).resolves.toEqual({ status: 200, reads: 1 });
    await expect(readsBy(commissioner)).resolves.toEqual({ status: 200, reads: 0 });
    // Kept for the league's members, it is still refused to anyone else.
    await expect(readsBy(outsider)).resolves.toEqual({ status: 403, reads: 0 });
  });

  it('says the game a contest closed at is postponed once it has locked, the same on the contest read and its status check, and says nothing of it before (#3440)', async () => {
    const prisma = getPrisma();
    const { league, commissioner, suffix } = await seedLeagueWithTeams(0);
    const seedOn = async (startDate: Date) => {
      const { event, games } = await seedFootballWeek({ games: 2, startDate, status: SportEventStatus.SCHEDULED });
      const opener = expectDefined(games[0]);
      await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: opener.id }, data: { status: MatchStatus.POSTPONED } });
      await prisma.sportEventRoundMatch.update({ where: { id: opener.id }, data: { status: MatchStatus.POSTPONED } });
      const contest = await prisma.contest.create({
        data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Postponed ${suffix} ${startDate.toISOString()}`, status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
      });
      await asWriteRoute(() => withFixtureConfiguration(prisma, contest));
      return contest.id;
    };
    const answersOf = async (contestId: string) => [
      okBody(await get(`/api/v1/contests/${contestId}`, commissioner), ContestResponseSchema).contest,
      okBody(await checkStatus(contestId, commissioner), ContestStatusResponseSchema).contestStatus,
    ].map((answer) => answer.openingGameOff);

    expect(await answersOf(await seedOn(new Date(Date.now() - 60_000)))).toEqual([PredictionVoidReason.GAME_POSTPONED, PredictionVoidReason.GAME_POSTPONED]);
    expect(await answersOf(await seedOn(new Date(Date.now() + DAY)))).toEqual([null, null]);
  });

  it.each([
    ['nothing, when a game moved out before its lock and the one the contest closed at is on', { leaves: 'moved', closedAt: MatchStatus.SCHEDULED }, null],
    ['that the game it closed at is postponed, when an earlier one was cancelled before its lock', { leaves: 'cancelled', closedAt: MatchStatus.POSTPONED }, PredictionVoidReason.GAME_POSTPONED],
  ] as const)('takes no game that left the slot before its lock for the one the contest closed at: it says %s (#3440)', async (_says, { leaves, closedAt }, reason) => {
    const prisma = getPrisma();
    const { league, commissioner, suffix } = await seedLeagueWithTeams(0);
    const { event, games } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() - 60_000), status: SportEventStatus.SCHEDULED });
    const [left, closing] = await Promise.all([games[0], games[1]].map((match) => prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: expectDefined(match).id } })));
    // The game that left keeps the lock it had, two days before the one the slot closed at.
    await prisma.sportEventRoundMatchGame.update({
      where: { id: expectDefined(left).id },
      data: { locksAt: new Date(Date.now() - 2 * DAY), ...(leaves === 'moved' ? { movedToGameId: expectDefined(closing).id } : { status: MatchStatus.CANCELLED }) },
    });
    const slot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { eventSlot: { sportEventId: event.id } }, select: { locksAt: true } });
    await prisma.sportEventRoundMatchGame.update({ where: { id: expectDefined(closing).id }, data: { status: closedAt, locksAt: expectDefined(slot.locksAt) } });
    const contest = await prisma.contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Left ${suffix}`, status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
    });
    await asWriteRoute(() => withFixtureConfiguration(prisma, contest));

    expect(okBody(await checkStatus(contest.id, commissioner), ContestStatusResponseSchema).contestStatus.openingGameOff).toBe(reason);
  });

  it('answers a contest still in Set up to its commissioner, and as missing to a member', async () => {
    const { contestId, commissioner, member } = await seedContest(ContestStatus.DRAFT);

    const asCommissioner = await checkStatus(contestId, commissioner);
    const asMember = await checkStatus(contestId, member);

    expect(okBody(asCommissioner, ContestStatusResponseSchema).contestStatus.status).toBe(ContestStatus.DRAFT);
    expect([asMember.statusCode, asMember.json<{ error: { code: string } }>().error.code]).toEqual([404, 'CONTEST_NOT_FOUND']);
  });
});
