/**
 * A test event's series Games (#2031, 27.2b) against real Postgres, over HTTP as a root admin: a
 * best-of series is one match whose Games 2 onward main never wrote for a test event. The route
 * creates or scores one Game of the series through the sync's own Game write, leaves the series
 * result to the match result route, and refuses a real event, a single-game match (whose Game 1
 * the result route writes), a game number past the slot's series length and a Game out of turn.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, HomeAway, MatchStatus, ParticipantType, SeriesFormat, Sport } from '@poolmaster/shared/domain';
import { type TestSeriesGameRequest, type TestSeriesGameResponse } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { freshEventEdition } from '../../support/event-edition';
import { createMatchRow } from '../../support/match-rows';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { cleanupTestData, createTestUser, getApp, getPrisma, holdingBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { createSlottedEvent } from '../../support/slotted-events';
import { resultsVersionsSince } from '../results-version';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A hockey league of the test's own with one event: the Hurricanes and the Canadiens in a match
 * of a slot played as a best of seven (or a single game), not yet decided, with its Game 1. A
 * test event (on a test slot) unless told otherwise.
 */
async function series({ seriesGames = 7, testEvent = true }: { seriesGames?: number; testEvent?: boolean } = {}) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.HOCKEY, name: `Test Series ${randomUUID().slice(0, 8)}` });
  const edition = await freshEventEdition(prisma, { sport: Sport.HOCKEY, sportLeagueId: league.id, championshipYear: 2026 });
  const event = await createSlottedEvent(prisma, { ...edition, name: `Eastern Conference Final ${randomUUID().slice(0, 8)}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2026-05-21T23:00:00Z') }], isTestData: testEvent, rounds: 1 });
  const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  await prisma.sportLeagueSeasonCompetitionSlot.update({
    where: { id: seasonSlotId },
    data: seriesGames === 1 ? { seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames } : { seriesFormat: SeriesFormat.BEST_OF, seriesGames },
  });
  const sportEventSlotId = (await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } })).id;
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  const teams = await prisma.participant.createManyAndReturn({
    data: ['Hurricanes', 'Canadiens'].map((name) => ({ sportLeagueId: league.id, name, participantType: ParticipantType.TEAM })),
  });
  const field = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })) });
  const match = await createMatchRow(prisma, {
    sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId, matchNumber: 1, teams: [field[0].id, field[1].id], isNeutralSite: false, scheduledDate: event.startDate,
  });
  return { event, match, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

function putGame(eventId: string, gameNumber: number, body: TestSeriesGameRequest, viewer: TestUserResult) {
  return getApp().inject({ method: 'PUT', url: `/api/v1/events/${eventId}/bracket/rounds/1/matches/1/games/${String(gameNumber)}`, headers: viewer.headers, payload: body });
}

const FINAL_AT = '2026-05-23T02:00:00.000Z';
/** Game 2 in Raleigh, the Canadiens winning 3-2. */
const gameTwo: TestSeriesGameRequest = {
  scheduledAt: '2026-05-23T23:00:00.000Z',
  status: MatchStatus.COMPLETED,
  completedAt: FINAL_AT,
  sides: [{ sideNumber: 1, score: 2, homeAway: HomeAway.HOME }, { sideNumber: 2, score: 3, homeAway: HomeAway.AWAY }],
};

const gamesOf = (matchId: string) => getPrisma().sportEventRoundMatchGame.findMany({
  where: { sportEventRoundMatchId: matchId },
  orderBy: { gameNumber: 'asc' },
  select: {
    gameNumber: true, scheduledDate: true, status: true, completedAt: true,
    sideResults: { orderBy: { side: { sideNumber: 'asc' } }, select: { score: true, homeAway: true, side: { select: { sideNumber: true } } } },
  },
});

describe('PUT /events/:eventId/bracket/rounds/:roundNumber/matches/:matchNumber/games/:gameNumber', () => {
  it('creates a test series\' Game 2 with its time, status and scores, leaves the series undecided, queues the decided Game\'s follow-ups, and corrects the same Game when sent again', async () => {
    const { event, match, rootAdmin } = await series();

    // Held, so the queued follow-ups can be read before they run.
    const created = await holdingBackgroundJobs(() => putGame(event.id, 2, gameTwo, rootAdmin));
    const corrected = await holdingBackgroundJobs(() => putGame(event.id, 2, { ...gameTwo, sides: [{ sideNumber: 1, score: 2, homeAway: HomeAway.HOME }, { sideNumber: 2, score: 4, homeAway: HomeAway.AWAY }] }, rootAdmin));

    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({ sportEventRoundMatchGameId: expect.any(String), created: true });
    const { sportEventRoundMatchGameId } = created.json<TestSeriesGameResponse>();
    expect(corrected.json()).toEqual({ sportEventRoundMatchGameId, created: false });
    expect((await gamesOf(match.id)).map(({ gameNumber, scheduledDate, status, completedAt, sideResults }) => ({ gameNumber, scheduledDate, status, completedAt, sideResults }))).toEqual([
      expect.objectContaining({ gameNumber: 1, status: MatchStatus.SCHEDULED }),
      {
        gameNumber: 2, scheduledDate: new Date(gameTwo.scheduledAt), status: MatchStatus.COMPLETED, completedAt: new Date(FINAL_AT),
        sideResults: [{ score: 2, homeAway: HomeAway.HOME, side: { sideNumber: 1 } }, { score: 4, homeAway: HomeAway.AWAY, side: { sideNumber: 2 } }],
      },
    ]);
    // The series' result is the match result route's alone.
    expect(await getPrisma().sportEventRoundMatch.findUniqueOrThrow({ where: { id: match.id }, select: { status: true } })).toEqual({ status: MatchStatus.SCHEDULED });
    // A decided Game settles the contests picking its players, as a fed one does.
    expect(await getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SETTLE_GAME_CONTESTS, payload: { path: ['sportEventRoundMatchGameId'], equals: sportEventRoundMatchGameId } } })).toBeGreaterThan(0);
  });

  it('gives the event a new results version with a Game it scores and with a corrected score, and none with the same Game sent again (#3113)', async () => {
    const { event, rootAdmin } = await series();
    const since = await resultsVersionsSince([event.id]);

    await holdingBackgroundJobs(() => putGame(event.id, 2, gameTwo, rootAdmin));
    const [scored] = await since();
    await holdingBackgroundJobs(() => putGame(event.id, 2, gameTwo, rootAdmin));
    const [repeated] = await since();
    await holdingBackgroundJobs(() => putGame(event.id, 2, { ...gameTwo, sides: [{ sideNumber: 1, score: 2, homeAway: HomeAway.HOME }, { sideNumber: 2, score: 4, homeAway: HomeAway.AWAY }] }, rootAdmin));

    expect(scored).toBeGreaterThan(0);
    expect(repeated).toBe(scored);
    expect((await since())[0]).toBeGreaterThan(scored);
  });

  it('refuses a real event with 409, a single-game match, a game past the series length and a Game out of turn with 422, a missing match with 404, and a member with 403, writing nothing', async () => {
    const { event, match, rootAdmin } = await series();
    const real = await series({ testEvent: false });
    const single = await series({ seriesGames: 1 });
    const member = await createTestUser();
    const refusal = async (response: Awaited<ReturnType<typeof putGame>>) => [response.statusCode, zErrorEnvelope.parse(response.json()).error.code];

    expect(await refusal(await putGame(real.event.id, 2, gameTwo, rootAdmin))).toEqual([409, 'SPORT_EVENT_NOT_TEST_DATA']);
    expect(await refusal(await putGame(single.event.id, 1, gameTwo, rootAdmin))).toEqual([422, 'TEST_SERIES_GAME_INVALID']);
    expect(await refusal(await putGame(event.id, 8, gameTwo, rootAdmin))).toEqual([422, 'TEST_SERIES_GAME_INVALID']);
    expect(await refusal(await putGame(event.id, 3, gameTwo, rootAdmin))).toEqual([422, 'TEST_SERIES_GAME_INVALID']);
    expect(await refusal(await putGame(event.id, 2, { ...gameTwo, completedAt: null }, rootAdmin))).toEqual([422, 'TEST_SERIES_GAME_INVALID']);
    expect(await refusal(await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/bracket/rounds/1/matches/2/games/2`, headers: rootAdmin.headers, payload: gameTwo }))).toEqual([404, 'BRACKET_MATCH_NOT_FOUND']);
    expect((await putGame(event.id, 2, gameTwo, member)).statusCode).toBe(403);
    expect(await getPrisma().sportEventRoundMatchGame.count({ where: { sportEventRoundMatchId: { in: [match.id, real.match.id, single.match.id] }, gameNumber: { gt: 1 } } })).toBe(0);
  });
});
