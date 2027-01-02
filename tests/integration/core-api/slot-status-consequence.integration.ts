/**
 * What a root admin's move of a slot will do, against Postgres through the app's own routes and
 * job runner (#3300, `rules/service-rules.md` §4 *A root admin action answers its consequence
 * before it is taken*): the read that offers each move says what it reaches, the move answers the
 * same consequence, and the jobs that follow reach exactly that.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { SportEventResponseSchema, type SetSlotStatusResponse, type SlotStatusMoveConsequenceDto, type SlotStatusMovesResponse } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { BackgroundJobType, CONTEST_GOES_LIVE_FROM, CONTEST_SETTLES_FROM, ContestStatus, ContestType, EmailTemplateKey, SeasonSlotStatus, SportEventStatus, type AdminSlotStatusTarget } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { integrationAdapters, cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { get, okBody, seedLeagueWithTeams } from '../list-route-seeds';
import { expectFixedQueries } from '../query-scaling';
import { recordStatements } from '../statement-log';
import { seasonPlayed, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NONE = { contests: 0, leagues: 0 };
const ONE = { contests: 1, leagues: 1 };

type Season = Awaited<ReturnType<typeof seedSeasonOfTwoWeeks>>;

/** The Season slot of one of the season's weeks. */
function slotOf(season: Season, week: Season['week1']): string {
  return expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === week.input.contestSeasonSlotId)).seasonSlotId;
}

const movesUrl = (eventId: string, seasonSlotId: string) => `/api/v1/events/${eventId}/slots/${seasonSlotId}/status-moves`;

/** The moves the read offers for the slot. */
async function offered(admin: TestUserResult, eventId: string, seasonSlotId: string): Promise<SlotStatusMoveConsequenceDto[]> {
  const res = await get(movesUrl(eventId, seasonSlotId), admin);
  expect(res.statusCode).toBe(200);
  const body = res.json<SlotStatusMovesResponse>();
  expect(body.seasonSlotId).toBe(seasonSlotId);
  return body.moves;
}

/** The event's status as its own read answers it. */
async function eventStatus(admin: TestUserResult, eventId: string) {
  return okBody(await get(`/api/v1/events/${eventId}`, admin), SportEventResponseSchema).event.status;
}

/** The move made through its route, answering what it says it did. */
async function move(admin: TestUserResult, eventId: string, seasonSlotId: string, toStatus: AdminSlotStatusTarget) {
  const res = await getApp().inject({ method: 'POST', url: `/api/v1/events/${eventId}/slots/${seasonSlotId}/status`, headers: admin.headers, payload: { toStatus } });
  expect(res.statusCode).toBe(200);
  return res.json<SetSlotStatusResponse>();
}

/** A contest of another league covering only these slots of the season's Season, written straight to the database. */
async function contestOnSlots(season: Season, seasonSlotIds: readonly string[], overrides: { status?: ContestStatus; leagueId?: string; squaresGameId?: string } = {}) {
  const leagueId = overrides.leagueId ?? (await seedLeagueWithTeams(0)).league.id;
  const { sportLeagueSeasonId, championshipYear } = season.contest;
  const row = await getPrisma().contest.create({
    data: {
      leagueId,
      sportLeagueSeasonId,
      championshipYear,
      seasonSlots: { create: seasonSlotIds.map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) },
      name: `Reach ${randomUUID().slice(0, 8)}`,
      status: overrides.status ?? ContestStatus.OPEN,
      contestType: overrides.squaresGameId === undefined ? ContestType.PICK_EM : ContestType.SQUARES,
      ...(overrides.squaresGameId !== undefined && { squaresGame: { create: { sportEventRoundMatchGameId: overrides.squaresGameId } } }),
    },
    select: { id: true, leagueId: true },
  });
  return row;
}

describe('a root admin is told what a slot\'s move will do before making it (#3300)', () => {
  it('offers the statuses the slot\'s allowedStatusMoves names, in their order, and none once the slot is over', async () => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Slot Moves Admin', isRootAdmin: true });
    const seasonSlotId = slotOf(season, season.week1);
    const allowed = async () => {
      const event = okBody(await get(`/api/v1/events/${season.event.id}`, admin), SportEventResponseSchema).event;
      return expectDefined(event.slots.find((slot) => slot.id === seasonSlotId)).allowedStatusMoves;
    };

    expect((await offered(admin, season.event.id, seasonSlotId)).map((each) => each.toStatus)).toEqual(await allowed());
    expect(await allowed()).toEqual([SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]);

    await move(admin, season.event.id, seasonSlotId, SeasonSlotStatus.IN_PROGRESS);
    expect((await offered(admin, season.event.id, seasonSlotId)).map((each) => each.toStatus)).toEqual(await allowed());
    expect(await allowed()).toEqual([SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]);

    await move(admin, season.event.id, seasonSlotId, SeasonSlotStatus.CANCELLED);
    expect(await offered(admin, season.event.id, seasonSlotId)).toEqual([]);
    expect(await allowed()).toEqual([]);
  });

  it.each<[AdminSlotStatusTarget, SlotStatusMoveConsequenceDto]>([
    [SeasonSlotStatus.IN_PROGRESS, { toStatus: SeasonSlotStatus.IN_PROGRESS, startsNow: true, goesLive: ONE, eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false }],
    [SeasonSlotStatus.COMPLETED, { toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: false, matches: 2, matchesNotDecided: 2, settles: ONE, finishes: NONE, eventMayStillBeMade: false, eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false }],
    [SeasonSlotStatus.CANCELLED, { toStatus: SeasonSlotStatus.CANCELLED, settles: ONE, finishes: NONE, eventMayStillBeMade: false, eventBecomes: null, undoable: false }],
  ])('the move to %s answers the consequence the read offered for it, on a test week of two games not played yet that one open two-week contest covers', async (toStatus, expected) => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Slot Consequence Admin', isRootAdmin: true });
    const seasonSlotId = slotOf(season, season.week1);

    const before = expectDefined((await offered(admin, season.event.id, seasonSlotId)).find((each) => each.toStatus === toStatus));
    expect(before).toEqual(expected);

    const answered = await move(admin, season.event.id, seasonSlotId, toStatus);
    expect(answered.consequence).toEqual(before);
    // The event went where the consequence said it would.
    expect(await eventStatus(admin, season.event.id)).toBe(expected.eventBecomes ?? SportEventStatus.SCHEDULED);
    // A test week started by hand, or completed before it started, locks now, so its open contest
    // goes live; a cancelled week takes nothing live.
    await drainBackgroundJobs();
    const { status } = await getPrisma().contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { status: true } });
    expect(status).toBe(toStatus === SeasonSlotStatus.CANCELLED ? ContestStatus.OPEN : ContestStatus.ACTIVE);
  });

  it('completing a played week settles its contest without finishing it and emails nobody, and completing the last week finishes it and emails its league, each as its consequence said', async () => {
    const season = await seasonPlayed();
    const admin = await createTestUser({ displayName: 'Slot Settle Admin', isRootAdmin: true });
    const prisma = getPrisma();
    const settleItems = () => prisma.jobItem.count({ where: { job: { type: BackgroundJobType.SETTLE_SLOT_CONTESTS }, subjectId: season.contest.id } });
    const resultsEmails = () => prisma.emailMessage.count({ where: { templateKey: EmailTemplateKey.CONTEST_RESULTS, contestId: season.contest.id } });
    const completed = (slotId: string) => offered(admin, season.event.id, slotId).then((moves) => expectDefined(moves.find((each) => each.toStatus === SeasonSlotStatus.COMPLETED)));

    const week1 = slotOf(season, season.week1);
    const first = await completed(week1);
    expect(first).toEqual({ toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: true, matches: 2, matchesNotDecided: 0, settles: ONE, finishes: NONE, eventMayStillBeMade: false, eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false });
    expect((await move(admin, season.event.id, week1, SeasonSlotStatus.COMPLETED)).consequence).toEqual(first);
    await drainBackgroundJobs();
    expect(await settleItems()).toBe(first.settles.contests);
    expect((await season.settled()).contestStatus).toBe(ContestStatus.ACTIVE);
    expect(await resultsEmails()).toBe(0);

    const week2 = slotOf(season, season.week2);
    const last = await completed(week2);
    expect(last).toEqual({ toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: true, matches: 2, matchesNotDecided: 0, settles: ONE, finishes: ONE, eventMayStillBeMade: false, eventBecomes: SportEventStatus.COMPLETED, undoable: false });
    const answered = await move(admin, season.event.id, week2, SeasonSlotStatus.COMPLETED);
    expect(answered.consequence).toEqual(last);
    expect(await eventStatus(admin, season.event.id)).toBe(SportEventStatus.COMPLETED);
    await drainBackgroundJobs();
    expect((await season.settled()).contestStatus).toBe(ContestStatus.COMPLETED);
    expect(await resultsEmails()).toBeGreaterThan(0);
  });

  it('setting the status the slot already has answers no consequence, and an unknown event or a slot the event does not cover answers 404 from the read', async () => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Slot Same Status Admin', isRootAdmin: true });
    const seasonSlotId = slotOf(season, season.week1);
    await move(admin, season.event.id, seasonSlotId, SeasonSlotStatus.IN_PROGRESS);

    expect((await move(admin, season.event.id, seasonSlotId, SeasonSlotStatus.IN_PROGRESS)).consequence).toBeNull();

    const noSlot = await get(movesUrl(season.event.id, randomUUID()), admin);
    expect(noSlot.statusCode).toBe(404);
    expect(zErrorEnvelope.parse(noSlot.json()).error.code).toBe('SEASON_SLOT_NOT_FOUND');
    const noEvent = await get(movesUrl(randomUUID(), seasonSlotId), admin);
    expect(noEvent.statusCode).toBe(404);
    expect(zErrorEnvelope.parse(noEvent.json()).error.code).toBe('EVENT_NOT_FOUND');
  });

  it('GET a slot\'s status moves: the event, its slots with their Matches, and the counts of the contests a finish reaches, the same statements however many contests cover the slot', async () => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Slot Moves Scaling Admin', isRootAdmin: true });
    const seasonSlotId = slotOf(season, season.week1);
    for (let index = 0; index < 5; index += 1) await contestOnSlots(season, [seasonSlotId]);

    await expectFixedQueries({
      route: 'GET /api/v1/events/{eventId}/slots/{seasonSlotId}/status-moves',
      fixedBy: 'the statuses a root admin may set a slot to (adminSlotStatusMoves)',
      call: () => get(movesUrl(season.event.id, seasonSlotId), admin),
      rowsShown: (response) => {
        expect(response.statusCode).toBe(200);
        const { moves } = response.json<SlotStatusMovesResponse>();
        expect(moves).toEqual(expect.arrayContaining([expect.objectContaining({ toStatus: SeasonSlotStatus.COMPLETED, settles: { contests: 6, leagues: 6 }, finishes: { contests: 5, leagues: 5 } })]));
        return moves.length;
      },
      // The event's league is read with its sync rows per kind (#3288), in the event's one joined
      // read (#3290 P1b).
      // One is whether the event's championship year still takes a change (#4017).
      statements: 12,
    });
  });
});

describe('PrismaContestRepository: the contests a Season slot runs (#3300)', () => {
  const contests = () => integrationAdapters().contests;

  /**
   * Week 1 is covered by the season's own two-week OPEN contest, a one-week OPEN contest and a
   * one-week ACTIVE contest of a second league, and a third league's DRAFT, COMPLETED and squares
   * contests, which a slot never runs. Week 2 is covered by the two-week contest and one more.
   */
  async function reach() {
    const season = await seedSeasonOfTwoWeeks();
    const week1 = slotOf(season, season.week1);
    const week2 = slotOf(season, season.week2);
    const second = (await seedLeagueWithTeams(0)).league.id;
    const third = (await seedLeagueWithTeams(0)).league.id;
    const open = await contestOnSlots(season, [week1], { leagueId: second });
    const active = await contestOnSlots(season, [week1], { leagueId: second, status: ContestStatus.ACTIVE });
    await contestOnSlots(season, [week1], { leagueId: third, status: ContestStatus.DRAFT });
    await contestOnSlots(season, [week1], { leagueId: third, status: ContestStatus.COMPLETED });
    const game = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: expectDefined(season.week1.games[0]).id }, select: { id: true } });
    await contestOnSlots(season, [week1], { leagueId: third, squaresGameId: game.id });
    const otherWeek = await contestOnSlots(season, [week2]);
    return { season, week1, week2, open, active, otherWeek };
  }

  /** Marks the contest as having taken the slot in at this results revision, as its settle saves it. */
  const takenInAt = (contestId: string, seasonSlotId: string, settledResultsRevision: number) => getPrisma().contestSeasonSlot.updateMany({
    where: { contestId, sportLeagueSeasonCompetitionSlotId: seasonSlotId },
    data: { settledResultsRevision },
  });

  it('[finished] ContestRepository.findDueOnSeasonSlot lists, oldest first by id and name, the contests past DRAFT that never took the finished slot in or took it in at a lower revision, and countDueOnSeasonSlot counts them, each in one statement, leaving out a DRAFT contest, one taken in at the revision, another slot\'s, and a squares contest that never took it in', async () => {
    const { season, week1, open, active } = await reach();
    const completed = await getPrisma().contest.findFirstOrThrow({ where: { status: ContestStatus.COMPLETED, seasonSlots: { some: { sportLeagueSeasonCompetitionSlotId: week1 } } }, select: { id: true } });
    const slot = { seasonSlotId: week1, resultsRevision: 2, finished: true };
    // Taken in at the slot's revision: not due. Taken in below it: due again.
    await takenInAt(active.id, week1, 2);
    await takenInAt(open.id, week1, 1);

    const { result: listed, statements } = await recordStatements(() => contests().findDueOnSeasonSlot(slot));
    const { result: counted, statements: countStatements } = await recordStatements(() => contests().countDueOnSeasonSlot(slot));

    expect(listed).toEqual([season.contest.id, open.id, completed.id].map((id) => ({ id, name: expect.any(String) })));
    expect(counted).toBe(3);
    expect([statements.length, countStatements.length]).toEqual([1, 1]);
    await expect(contests().findDueOnSeasonSlot({ ...slot, seasonSlotId: randomUUID() })).resolves.toEqual([]);
    await expect(contests().countDueOnSeasonSlot({ ...slot, seasonSlotId: randomUUID() })).resolves.toBe(0);
  });

  it('[ended-early] ContestRepository.findDueOnSeasonSlot and countDueOnSeasonSlot leave out a contest that ended early on a finished slot after its end that it never took in, and answer it once it took that slot in below the slot\'s revision (#4625)', async () => {
    const { season, week1, week2, otherWeek } = await reach();
    const ended = await contestOnSlots(season, [week1, week2], { status: ContestStatus.COMPLETED });
    const endSlot = await getPrisma().contestSeasonSlot.findFirstOrThrow({ where: { contestId: ended.id, sportLeagueSeasonCompetitionSlotId: week1 }, select: { id: true } });
    await getPrisma().contest.update({ where: { id: ended.id }, data: { endedEarlyOnContestSeasonSlotId: endSlot.id } });
    const slot = { seasonSlotId: week2, resultsRevision: 1, finished: true };
    const due = async () => [(await contests().findDueOnSeasonSlot(slot)).map((contest) => contest.id), await contests().countDueOnSeasonSlot(slot)];

    // Week 2 is covered, finished and never taken in, but comes after the week the contest ended on.
    expect(await due()).toEqual([[season.contest.id, otherWeek.id], 2]);

    await takenInAt(ended.id, week2, 0);
    expect(await due()).toEqual([[season.contest.id, otherWeek.id, ended.id], 3]);
  });

  it('[in-play] ContestRepository.findDueOnSeasonSlot lists only the contests that took the slot in at a lower revision while the slot is still played, a squares contest on one of its Games among them, and countDueOnSeasonSlot counts them, leaving out every contest that never took it in', async () => {
    const { week1, open, active } = await reach();
    const squares = await getPrisma().contest.findFirstOrThrow({ where: { contestType: ContestType.SQUARES, seasonSlots: { some: { sportLeagueSeasonCompetitionSlotId: week1 } } }, select: { id: true } });
    const slot = { seasonSlotId: week1, resultsRevision: 1, finished: false };
    await takenInAt(squares.id, week1, 0);
    await takenInAt(active.id, week1, 1);

    await expect(contests().findDueOnSeasonSlot(slot)).resolves.toEqual([{ id: squares.id, name: expect.any(String) }]);
    await expect(contests().countDueOnSeasonSlot(slot)).resolves.toBe(1);
    // Once finished, the ones that never took it in are due too, but not a squares contest that never did.
    await getPrisma().contestSeasonSlot.updateMany({ where: { contestId: squares.id }, data: { settledResultsRevision: null } });
    expect((await contests().findDueOnSeasonSlot({ ...slot, finished: true })).map((contest) => contest.id)).toEqual(expect.arrayContaining([open.id]));
    expect((await contests().findDueOnSeasonSlot({ ...slot, finished: true })).map((contest) => contest.id)).not.toContain(squares.id);
  });

  it('countCoveringSeasonSlot counts the slot\'s contests in the named statuses and the leagues they are in, two contests of one league counting it once, and nothing for an unknown slot', async () => {
    const { week1, week2 } = await reach();

    await expect(contests().countCoveringSeasonSlot(week1, CONTEST_SETTLES_FROM)).resolves.toEqual({ contests: 3, leagues: 2 });
    await expect(contests().countCoveringSeasonSlot(week1, CONTEST_GOES_LIVE_FROM)).resolves.toEqual({ contests: 2, leagues: 2 });
    await expect(contests().countCoveringSeasonSlot(week2, CONTEST_SETTLES_FROM)).resolves.toEqual({ contests: 2, leagues: 2 });
    await expect(contests().countCoveringSeasonSlot(randomUUID(), CONTEST_SETTLES_FROM)).resolves.toEqual(NONE);
  });

  it('countOnEvent counts the contests in the named statuses covering a slot played in the event and the leagues they are in, and nothing for an unknown event', async () => {
    const { week1 } = await reach();
    const { sportEventId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: week1 }, select: { sportEventId: true } });

    await expect(contests().countOnEvent(sportEventId, [ContestStatus.ACTIVE])).resolves.toEqual(ONE);
    await expect(contests().countOnEvent(sportEventId, [ContestStatus.DRAFT, ContestStatus.COMPLETED])).resolves.toEqual({ contests: 2, leagues: 1 });
    await expect(contests().countOnEvent(randomUUID(), [ContestStatus.ACTIVE])).resolves.toEqual(NONE);
  });

  it('countFinishingWithSeasonSlot counts as finishing only the contests with no other covered slot still to finish: the one-week contests while the other week is open, and the two-week contest too once it is over', async () => {
    const { season, week1, week2 } = await reach();
    const admin = await createTestUser({ displayName: 'Slot Reach Admin', isRootAdmin: true });

    await expect(contests().countFinishingWithSeasonSlot(week1, CONTEST_SETTLES_FROM)).resolves.toEqual({ settles: { contests: 3, leagues: 2 }, finishes: { contests: 2, leagues: 1 } });
    await expect(contests().countFinishingWithSeasonSlot(randomUUID(), CONTEST_SETTLES_FROM)).resolves.toEqual({ settles: NONE, finishes: NONE });

    await move(admin, season.event.id, week2, SeasonSlotStatus.CANCELLED);
    await expect(contests().countFinishingWithSeasonSlot(week1, CONTEST_SETTLES_FROM)).resolves.toEqual({ settles: { contests: 3, leagues: 2 }, finishes: { contests: 3, leagues: 2 } });
  });
});
