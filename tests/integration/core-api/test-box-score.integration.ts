/**
 * A test event's box score (#2031) against real Postgres, over HTTP as a root admin: the route
 * writes a decided Game's stat rows through the one box score writer, refuses a real event, a
 * Game outside the event, a player outside the league and a team that plays neither side, raises
 * the writer's own warning when a settled player-pick contest covers the Game, and reads the same
 * statements for 2 lines as for 20. Nothing is stood in for.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, ParticipantType, ProviderSyncFindingKind, Sport, SportStat } from '@poolmaster/shared/domain';
import { GameBoxScoreResponseSchema, type GameBoxScoreRequest } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { createContestRow } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { createMatchRow } from '../../support/match-rows';
import { playerPickTemplate } from '../../support/player-pick-template';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, holdingBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { createSlottedEvent } from '../../support/slotted-events';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A football league of the test's own with one event: the Patriots at the Broncos, decided 10-7,
 * with `players` Patriots players and one Broncos player as participants of the league. A test
 * event (on a test slot) unless told otherwise.
 */
async function decidedGame({ players = 2, testEvent = true }: { players?: number; testEvent?: boolean } = {}) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Test Box ${randomUUID().slice(0, 8)}` });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: league.id, championshipYear: 2026 });
  const event = await createSlottedEvent(prisma, { ...edition, name: `AFC Championship ${randomUUID().slice(0, 8)}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2026-01-25T20:00:00Z') }], isTestData: testEvent, rounds: 1 });
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  const { sportEventSlotId } = round;
  const [patriots, broncos] = await prisma.participant.createManyAndReturn({
    data: ['Patriots', 'Broncos'].map((name) => ({ sportLeagueId: league.id, name, participantType: ParticipantType.TEAM })),
  });
  const field = await prisma.sportEventParticipant.createManyAndReturn({ data: [patriots, broncos].map((team) => ({ sportEventId: event.id, participantId: team.id })) });
  const rowOf = (teamId: string) => field.find((row) => row.participantId === teamId)?.id ?? null;
  const match = await createMatchRow(prisma, {
    sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId, matchNumber: 1,
    teams: [rowOf(patriots.id), rowOf(broncos.id)], isNeutralSite: false, result: { winnerSideNumber: 1, scores: [10, 7] },
  });
  const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
  const patriotsPlayers = await prisma.participant.createManyAndReturn({
    data: Array.from({ length: players }, (_, index) => ({ sportLeagueId: league.id, name: `Patriot ${String(index)}`, participantType: ParticipantType.INDIVIDUAL })),
  });
  const broncosPlayer = await prisma.participant.create({ data: { sportLeagueId: league.id, name: 'Bronco 0', participantType: ParticipantType.INDIVIDUAL } });
  return { league, event, game, patriots, broncos, patriotsPlayers, broncosPlayer, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

function putBoxScore(eventId: string, gameId: string, body: GameBoxScoreRequest, viewer: TestUserResult) {
  return getApp().inject({ method: 'PUT', url: `/api/v1/events/${eventId}/games/${gameId}/box-score`, headers: viewer.headers, payload: body });
}

const line = (participantId: string, teamId: string, yards: number) => ({ participantId, teamId, stats: [{ stat: SportStat.RECEIVING_YARDS, value: yards }, { stat: SportStat.RECEPTIONS, value: 3 }] });

const statRows = (gameId: string) => getPrisma().sportEventRoundMatchGamePlayerStat.findMany({
  where: { sportEventRoundMatchGameId: gameId },
  select: { player: { select: { name: true } }, side: { select: { sideNumber: true } }, stat: true, value: true },
  orderBy: [{ player: { name: 'asc' } }, { stat: 'asc' }],
});

describe('PUT /events/:eventId/games/:gameId/box-score', () => {
  it('writes a test event\'s decided Game\'s stat rows, each player on the side their team plays, and changes nothing when sent again', async () => {
    const { event, game, patriots, broncos, patriotsPlayers: [maye], broncosPlayer, rootAdmin } = await decidedGame({ players: 1 });
    const body = { lines: [line(maye.id, patriots.id, 0), { ...line(broncosPlayer.id, broncos.id, -4), stats: [{ stat: SportStat.RUSHING_YARDS, value: -4 }] }] };

    const first = await putBoxScore(event.id, game.id, body, rootAdmin);
    const again = await putBoxScore(event.id, game.id, body, rootAdmin);

    expect(first.statusCode).toBe(200);
    expect(GameBoxScoreResponseSchema.parse(first.json())).toEqual({ changed: true, rowsWritten: 3 });
    expect(GameBoxScoreResponseSchema.parse(again.json())).toEqual({ changed: false, rowsWritten: 0 });
    expect(await statRows(game.id)).toEqual([
      { player: { name: 'Bronco 0' }, side: { sideNumber: 2 }, stat: SportStat.RUSHING_YARDS, value: -4 },
      { player: { name: 'Patriot 0' }, side: { sideNumber: 1 }, stat: SportStat.RECEPTIONS, value: 3 },
      { player: { name: 'Patriot 0' }, side: { sideNumber: 1 }, stat: SportStat.RECEIVING_YARDS, value: 0 },
    ]);
  });

  it('refuses a real event with 409, a Game of another event with 404, an outsider and an off-side team with 422, a stat named twice in a line with 400, and a member with 403, writing nothing', async () => {
    const { event, game, patriots, broncos, patriotsPlayers: [maye], rootAdmin } = await decidedGame({ players: 1 });
    const real = await decidedGame({ players: 1, testEvent: false });
    const elsewhere = await decidedGame({ players: 1 });
    const member = await createTestUser();
    const refusal = async (response: Awaited<ReturnType<typeof putBoxScore>>) => [response.statusCode, zErrorEnvelope.parse(response.json()).error.code];

    expect(await refusal(await putBoxScore(real.event.id, real.game.id, { lines: [line(real.patriotsPlayers[0].id, real.patriots.id, 50)] }, rootAdmin))).toEqual([409, 'SPORT_EVENT_NOT_TEST_DATA']);
    expect(await refusal(await putBoxScore(event.id, elsewhere.game.id, { lines: [line(maye.id, patriots.id, 50)] }, rootAdmin))).toEqual([404, 'BOX_SCORE_GAME_NOT_FOUND']);
    expect(await refusal(await putBoxScore(event.id, game.id, { lines: [line(elsewhere.patriotsPlayers[0].id, patriots.id, 50)] }, rootAdmin))).toEqual([422, 'BOX_SCORE_PLAYER_NOT_IN_LEAGUE']);
    const third = await getPrisma().participant.create({ data: { sportLeagueId: patriots.sportLeagueId, name: 'Chiefs', participantType: ParticipantType.TEAM } });
    expect(await refusal(await putBoxScore(event.id, game.id, { lines: [line(maye.id, broncos.id, 5), line(maye.id, third.id, 50)] }, rootAdmin))).toEqual([422, 'BOX_SCORE_TEAM_NOT_IN_GAME']);
    const twice = { participantId: maye.id, teamId: patriots.id, stats: [{ stat: SportStat.RECEPTIONS, value: 3 }, { stat: SportStat.RECEPTIONS, value: 4 }] };
    expect((await putBoxScore(event.id, game.id, { lines: [twice] }, rootAdmin)).statusCode).toBe(400);
    expect((await putBoxScore(event.id, game.id, { lines: [line(maye.id, patriots.id, 50)] }, member)).statusCode).toBe(403);
    expect(await getPrisma().sportEventRoundMatchGamePlayerStat.count({ where: { sportEventRoundMatchGameId: { in: [game.id, real.game.id, elsewhere.game.id] } } })).toBe(0);
  });

  it('writes a correction after a settled player-pick contest covering the Game and raises the writer\'s one STATS_CHANGED_AFTER_SETTLEMENT warning', async () => {
    const prisma = getPrisma();
    const { league, event, game, patriots, patriotsPlayers: [maye], rootAdmin } = await decidedGame({ players: 1 });
    expect((await putBoxScore(event.id, game.id, { lines: [line(maye.id, patriots.id, 40)] }, rootAdmin)).statusCode).toBe(200);
    await playerPickTemplate(prisma, league.id);
    const suffix = randomUUID().slice(0, 8);
    const pool = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `CLUTCH${suffix.toUpperCase()}`, name: `Clutch ${suffix}` } });
    await createContestRow(prisma, new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), { leagueId: pool.id, sportEventIds: [event.id], name: `Clutch ${suffix}`, status: ContestStatus.COMPLETED, contestType: ContestType.CLUTCH_CARD });

    const corrected = await putBoxScore(event.id, game.id, { lines: [line(maye.id, patriots.id, 52)] }, rootAdmin);

    expect(GameBoxScoreResponseSchema.parse(corrected.json())).toEqual({ changed: true, rowsWritten: 2 });
    expect(await prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id }, select: { kind: true, severity: true, providerId: true } })).toEqual([
      { kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, severity: 'WARNING', providerId: null },
    ]);
  });

  it('reads and writes the same statements for 2 lines as for 20', async () => {
    await expectSameStatementCount({
      seed: async (players) => {
        const fixture = await decidedGame({ players });
        return { ...fixture, body: { lines: fixture.patriotsPlayers.map((player, index) => line(player.id, fixture.patriots.id, index)) } };
      },
      // The scoring job it queues runs later, so only the request's own statements are counted.
      call: ({ event, game, body, rootAdmin }) => holdingBackgroundJobs(() => putBoxScore(event.id, game.id, body, rootAdmin)),
      rowsShown: (response) => GameBoxScoreResponseSchema.parse(response.json()).rowsWritten,
    });
  });
});
