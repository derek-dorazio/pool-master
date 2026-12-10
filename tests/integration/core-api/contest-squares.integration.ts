/**
 * Squares contests (#711) against Postgres: claiming and clearing boxes, recording the draw with
 * the entries it submits, freezing winners, and the guards that keep two claims off one box, an
 * entry within its box limit and the grid fixed once its digits are drawn.
 */
import { randomUUID } from 'node:crypto';
import {
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { BackgroundJobStatus, BackgroundJobType } from '@poolmaster/shared/domain';
import { SquaresAutoDrawScheduler } from '../../../packages/core-api/src/modules/selections/squares-auto-draw-scheduler';
import { holdContestLocks, waitUntilBlockedBy } from '../contest-lock';
import { ParticipantType, Sport } from '@poolmaster/shared/domain';
import {
  PrismaContestEntryRepository,
  PrismaContestRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSquaresRepository,
} from '../../../packages/core-api/src/adapters';
import { freshEventEdition } from '../../support/event-edition';
import { recordStatements } from '../statement-log';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { createMatchRow } from '../../support/match-rows';
import { PrismaContestResettleRepository } from '../../../packages/core-api/src/adapters/prisma-contest-resettle-repository';
import { contestOnEvents, entrySlotIdsOfRow, entrySlotsCreate } from '../../support/contest-rows';
import { createSlottedEvent } from '../../support/slotted-events';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A covered slot row, which every fixture contest has. */
function expectSlot<T>(row: T | null): T {
  if (row === null) throw new Error('The fixture contest covers no slot');
  return row;
}

const IN_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const DRAWN_AT = new Date('2030-02-01T12:00:00.000Z');

interface SquaresFixture {
  contestId: string;
  sportEventId: string;
  gameId: string;
  /** The match's Game 1, the contest's Game. */
  gameOneId: string;
  userId: string;
  entryIds: [string, string];
}

async function seedSquaresContest(): Promise<SquaresFixture> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);

  const user = await prisma.user.create({
    data: { email: `squares-${suffix}@integration.test`, username: `squares-${suffix}`, firstName: 'Squares', lastName: 'Commissioner', status: 'ACTIVE' },
  });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `SQR${suffix.toUpperCase()}`, name: `Squares League ${suffix}`, iconKey: 'TROPHY' },
  });
  const squads = await Promise.all([1, 2].map((number) => prisma.squad.create({
    data: { leagueId: league.id, name: `Squares Squad ${number} ${suffix}`, createdBy: user.id },
  })));
  const sport = await prisma.sport.upsert({
    where: { sport: 'FOOTBALL' },
    create: { sport: 'FOOTBALL', ...sportRowKeys('FOOTBALL') },
    update: {},
  });
  const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL })), name: `Squares Event ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2030-02-03T23:30:00.000Z') }], rounds: 1 });
  const [home, away] = await Promise.all(['Home', 'Away'].map(async (side) => {
    const participant = await prisma.participant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Squares ${side} ${suffix}`, participantType: ParticipantType.TEAM  },
    });
    return prisma.sportEventParticipant.create({ data: { sportEventId: sportEvent.id, participantId: participant.id } });
  }));
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: sportEvent.id, roundNumber: 1 } } });
  const game = await createMatchRow(prisma, {
    sportEventId: sportEvent.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, isNeutralSite: true,
    teams: [away.id, home.id],
  });
  const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: game.id, gameNumber: 1 } });
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, [sportEvent.id])),
      squaresGame: { create: { sportEventRoundMatchGameId: gameOne.id } },
      name: `Squares Contest ${suffix}`,
      status: 'OPEN',
      contestType: 'SQUARES',
    },
  });
  const slots = await entrySlotsCreate(prisma, contest.id);
  const entries = await Promise.all(squads.map((squad, index) => prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Squares Entry ${index} ${suffix}`, slots },
  })));
  const [first, second] = entries.map((entry) => entry.id);
  return { contestId: contest.id, sportEventId: sportEvent.id, gameId: game.id, gameOneId: gameOne.id, userId: user.id, entryIds: [first, second] as [string, string] };
}

const claimOf = (fixture: SquaresFixture, entryId: string, rowIndex: number, columnIndex: number, maxSquaresPerEntry = 10) => ({
  contestId: fixture.contestId, contestEntryId: entryId, rowIndex, columnIndex, claimedByUserId: fixture.userId, maxSquaresPerEntry,
});

const drawOf = (fixture: SquaresFixture) => ({
  contestId: fixture.contestId, seed: 'integration-seed', rowDigits: IN_ORDER, columnDigits: [...IN_ORDER].reverse(),
  drawnByUserId: fixture.userId, sportEventId: fixture.sportEventId, drawnAt: DRAWN_AT,
});

describe('PrismaContestRepository on a squares contest', () => {
  it('reads the contest\'s Game by its id alone, and reads it as drawn once its digits are drawn', async () => {
    const fixture = await seedSquaresContest();
    const contests = new PrismaContestRepository(getAppPrisma());

    expect((await contests.findById(fixture.contestId))?.squaresGame).toEqual({ sportEventRoundMatchGameId: fixture.gameOneId });
    expect((await contests.findById(fixture.contestId))?.drawnAt).toBeUndefined();

    await new PrismaSquaresRepository(getAppPrisma()).recordDraw(drawOf(fixture));

    expect((await contests.findById(fixture.contestId))?.drawnAt).toEqual(DRAWN_AT);
  });
});

describe('the slots squares are played on', () => {
  it('refuses a series slot or a regular-season week made squares-eligible in the database: squares are played on single postseason games only', async () => {
    const prisma = getPrisma();
    const series = await prisma.sportLeagueCompetitionSlot.findFirstOrThrow({ where: { seriesFormat: 'BEST_OF' }, select: { id: true } });
    const week = await prisma.sportLeagueCompetitionSlot.findFirstOrThrow({ where: { slotKind: 'WEEK', seriesFormat: 'SINGLE_GAME' }, select: { id: true } });

    for (const { id } of [series, week]) {
      // poolmaster-allow-query-in-loop: one refused write per slot shape
      await expect(prisma.sportLeagueCompetitionSlot.update({ where: { id }, data: { squaresEligible: true } }))
        .rejects.toThrow(/sport_league_competition_slots_squares_single_game_check/);
    }
  });

  it('offers squares on no regular-season week: no week is squares-eligible and no squares template covers one', async () => {
    const prisma = getPrisma();

    await expect(prisma.sportLeagueCompetitionSlot.count({ where: { slotKind: 'WEEK', squaresEligible: true } })).resolves.toBe(0);
    await expect(prisma.contestConfigTemplateSlot.count({ where: { template: { contestType: 'SQUARES' }, definition: { slotKind: 'WEEK' } } })).resolves.toBe(0);
  });
});

describe('the squares contests played on a Game', () => {
  it('finds the squares contests on the named Games, kept to the statuses asked for, and none on another Game', async () => {
    const open = await seedSquaresContest();
    const settled = await seedSquaresContest();
    const prisma = getPrisma();
    await prisma.contest.update({ where: { id: settled.contestId }, data: { status: 'COMPLETED' } });
    const contests = new PrismaContestRepository(getAppPrisma());
    const ids = async (gameIds: string[], filter?: Parameters<PrismaContestRepository['findSquaresOnGames']>[1]) =>
      (await contests.findSquaresOnGames(gameIds, filter)).map((contest) => contest.id).sort();

    expect(await ids([open.gameOneId, settled.gameOneId])).toEqual([open.contestId, settled.contestId].sort());
    expect(await ids([open.gameOneId, settled.gameOneId], { statuses: ['COMPLETED'] })).toEqual([settled.contestId]);
    expect(await ids([open.gameOneId, settled.gameOneId], { excludeStatuses: ['COMPLETED'] })).toEqual([open.contestId]);
    expect(await ids([randomUUID()])).toEqual([]);
  });

  it('narrows a slot\'s Re-settle candidates to its Final squares contests when asked, for a slot still being played', async () => {
    const settled = await seedSquaresContest();
    const prisma = getPrisma();
    await prisma.contest.update({ where: { id: settled.contestId }, data: { status: 'COMPLETED' } });
    const seasonSlotId = expectSlot(await prisma.contestSeasonSlot.findFirst({ where: { contestId: settled.contestId }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId;
    const resettles = new PrismaContestResettleRepository(getAppPrisma());

    expect((await resettles.findCandidates(seasonSlotId, { contestType: 'SQUARES', status: 'COMPLETED' })).map((candidate) => candidate.contestId)).toEqual([settled.contestId]);
    expect(await resettles.findCandidates(seasonSlotId, { contestType: 'PICK_EM', status: 'COMPLETED' })).toEqual([]);
  });

  it('reads a Game\'s match by the Game\'s id, and none for an id no Game has', async () => {
    const fixture = await seedSquaresContest();
    const matches = new PrismaSportEventRoundMatchRepository(getAppPrisma());

    expect((await matches.findByGameId(fixture.gameOneId))?.id).toBe(fixture.gameId);
    expect(await matches.findByGameId(randomUUID())).toBeNull();
  });
});

describe('PrismaSquaresRepository claiming and clearing', () => {
  it('claims empty boxes and reads them by row then column', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    const [first, second] = fixture.entryIds;

    expect(await squares.claim(claimOf(fixture, second, 3, 1))).toBe('claimed');
    expect(await squares.claim(claimOf(fixture, first, 0, 9))).toBe('claimed');

    expect((await squares.findSquares(fixture.contestId)).map((box) => [box.contestEntryId, box.rowIndex, box.columnIndex, box.claimedByUserId]))
      .toEqual([[first, 0, 9, fixture.userId], [second, 3, 1, fixture.userId]]);
  });

  it('refuses a box already held, keeping its holder', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    const [first, second] = fixture.entryIds;
    await squares.claim(claimOf(fixture, first, 5, 5));

    expect(await squares.claim(claimOf(fixture, second, 5, 5))).toBe('taken');
    expect((await squares.findSquares(fixture.contestId)).map((box) => box.contestEntryId)).toEqual([first]);
  });

  it('refuses a claim past the entry\'s box limit', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    const [first] = fixture.entryIds;
    await squares.claim(claimOf(fixture, first, 0, 0, 2));
    await squares.claim(claimOf(fixture, first, 0, 1, 2));

    expect(await squares.claim(claimOf(fixture, first, 0, 2, 2))).toBe('limitReached');
    expect(await squares.findSquares(fixture.contestId)).toHaveLength(2);
  });

  it('clears a held box only for its holder, and answers empty for a box nobody holds', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    const [holder, other] = fixture.entryIds;
    await squares.claim(claimOf(fixture, holder, 2, 2));
    const box = { contestId: fixture.contestId, rowIndex: 2, columnIndex: 2 };

    expect(await squares.clear({ ...box, contestEntryId: other })).toBe('empty');
    expect(await squares.clear({ ...box, contestEntryId: holder })).toBe('cleared');
    expect(await squares.clear({ ...box, contestEntryId: holder })).toBe('empty');
    expect(await squares.findSquares(fixture.contestId)).toEqual([]);
  });

  it('refuses a box outside the 10x10 grid in the database', async () => {
    const fixture = await seedSquaresContest();
    await expect(getPrisma().contestEntrySquare.create({
      data: { contestId: fixture.contestId, contestEntryId: fixture.entryIds[0], rowIndex: 10, columnIndex: 0 },
    })).rejects.toThrow(/contest_entry_squares_position_check/);
  });

  it('refuses a box for an entry of another contest in the database', async () => {
    const fixture = await seedSquaresContest();
    const other = await seedSquaresContest();
    await expect(getPrisma().contestEntrySquare.create({
      data: { contestId: fixture.contestId, contestEntryId: other.entryIds[0], rowIndex: 0, columnIndex: 0 },
    })).rejects.toThrow();
  });
});

describe('PrismaSquaresRepository recording the draw', () => {
  it('writes the digits, submits every entry holding a box, leaving an entry without a box in draft, and answers the boxes as drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    const [first, second] = fixture.entryIds;
    await squares.claim(claimOf(fixture, first, 4, 4));

    expect(await squares.recordDraw(drawOf(fixture))).toEqual([expect.objectContaining({ contestEntryId: first, rowIndex: 4, columnIndex: 4 })]);

    expect(await squares.findDraw(fixture.contestId)).toEqual({
      contestId: fixture.contestId, seed: 'integration-seed', rowDigits: IN_ORDER, columnDigits: [...IN_ORDER].reverse(),
      drawnByUserId: fixture.userId, drawnAt: DRAWN_AT,
    });
    const statusOf = async (entryId: string) => (await prisma.contestEntrySlot.findFirstOrThrow({ where: { contestEntryId: entryId } })).status;
    expect(await statusOf(first)).toBe('SUBMITTED');
    expect(await statusOf(second)).toBe('DRAFT');
  });

  it('refuses a second draw, keeping the first draw\'s digits', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    await squares.recordDraw(drawOf(fixture));

    expect(await squares.recordDraw({ ...drawOf(fixture), seed: 'second-seed', rowDigits: [...IN_ORDER].reverse() })).toBe('alreadyDrawn');
    expect((await squares.findDraw(fixture.contestId))?.seed).toBe('integration-seed');
  });

  it('refuses digits that are not 0 to 9 once each in the database', async () => {
    const fixture = await seedSquaresContest();
    // poolmaster-allow-computed-write: the database check's refusal of digits the draw never makes
    await expect(getPrisma().contestSquaresDraw.create({ data: { contestId: fixture.contestId, seed: 'bad', rowDigits: [0, 0, 1, 2, 3, 4, 5, 6, 7, 8], columnDigits: IN_ORDER } })).rejects.toThrow(/contest_squares_draws_digits_check/);
  });

  it('refuses claiming and clearing once the digits are drawn', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    await squares.claim(claimOf(fixture, fixture.entryIds[0], 1, 1));
    await squares.recordDraw(drawOf(fixture));

    expect(await squares.claim(claimOf(fixture, fixture.entryIds[0], 2, 2))).toBe('drawn');
    expect(await squares.clear({ contestId: fixture.contestId, contestEntryId: fixture.entryIds[0], rowIndex: 1, columnIndex: 1 })).toBe('drawn');
    expect(await squares.findSquares(fixture.contestId)).toHaveLength(1);
  });

  it('refuses an entry joining once the digits are drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();
    await new PrismaSquaresRepository(getAppPrisma()).recordDraw(drawOf(fixture));
    const entry = await prisma.contestEntry.findUniqueOrThrow({ where: { id: fixture.entryIds[0] } });

    expect(await new PrismaContestEntryRepository(getAppPrisma()).create({
      contestId: fixture.contestId, squadId: entry.squadId, nameOf: () => 'Late Entry', contestSeasonSlotIds: await entrySlotIdsOfRow(prisma, fixture.contestId),
    }, { entriesPerContest: () => null, entriesPerSquad: null })).toEqual({ status: 'contestDrawn' });
  });
});

describe('withdrawing a squares entry', () => {
  it('deletes an entry with the boxes it holds before the digits are drawn, leaving the other entries\' boxes, and refuses once they are drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    const entries = new PrismaContestEntryRepository(getAppPrisma());
    const [leaving, staying] = fixture.entryIds;
    await squares.claim(claimOf(fixture, leaving, 1, 1));
    await squares.claim(claimOf(fixture, staying, 2, 2));

    expect(await entries.delete(leaving)).toEqual({ status: 'deleted' });
    expect((await squares.findSquares(fixture.contestId)).map((box) => box.contestEntryId)).toEqual([staying]);
    expect(await prisma.contestEntry.count({ where: { id: leaving } })).toBe(0);

    await squares.recordDraw(drawOf(fixture));
    expect(await entries.delete(staying)).toEqual({ status: 'contestDrawn' });
    expect(await prisma.contestEntry.count({ where: { id: staying } })).toBe(1);
  });
});

describe('PrismaSquaresRepository finding the boards the automatic draw is due on', () => {
  const KICKOFF = new Date('2030-02-03T23:30:00.000Z');
  const justBefore = new Date(KICKOFF.getTime() - 1);
  /** The sweep's own time, an hour before kickoff: the read finds what kicks off by the later time it is given. */
  const EARLIER = new Date(KICKOFF.getTime() - 60 * 60 * 1000);

  it('finds an undrawn open board once its event\'s start is reached, its game having no time of its own', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());

    expect(await squares.findDueForAutoDraw(EARLIER, justBefore)).not.toContain(fixture.contestId);
    expect(await squares.findDueForAutoDraw(EARLIER, KICKOFF)).toContain(fixture.contestId);
  });

  it('goes by its slot\'s start, not its event\'s, for a game with no time of its own on a later slot of a long event', async () => {
    const fixture = await seedSquaresContest();
    // The event's computed start is its first slot's, weeks before this game's slot starts.
    // poolmaster-allow-computed-write: an event's start earlier than this game's slot is the case under test; no sync runs here
    await getPrisma().sportEvent.update({ where: { id: fixture.sportEventId }, data: { startDate: new Date(KICKOFF.getTime() - 30 * 24 * 60 * 60 * 1000) } });
    const squares = new PrismaSquaresRepository(getAppPrisma());

    expect(await squares.findDueForAutoDraw(EARLIER, justBefore)).not.toContain(fixture.contestId);
    expect(await squares.findDueForAutoDraw(EARLIER, KICKOFF)).toContain(fixture.contestId);
  });

  it('follows the game\'s own kickoff over its event\'s start, so a moved game is found at its new time', async () => {
    const fixture = await seedSquaresContest();
    const moved = new Date(KICKOFF.getTime() + 2 * 60 * 60 * 1000);
    // The Game's kickoff moves (#2050): the squares contest is on Game 1, whose kickoff is its match's (#2923).
    await getPrisma().sportEventRoundMatch.update({ where: { id: fixture.gameId }, data: { scheduledDate: moved } });
    const squares = new PrismaSquaresRepository(getAppPrisma());

    expect(await squares.findDueForAutoDraw(EARLIER, KICKOFF)).not.toContain(fixture.contestId);
    expect(await squares.findDueForAutoDraw(EARLIER, moved)).toContain(fixture.contestId);
  });

  it('finds a board on a later round\'s Game 1 at its match\'s kickoff, not at its event\'s start, though the Game holds no time of its own (#2923)', async () => {
    const fixture = await seedSquaresContest();
    const later = new Date(KICKOFF.getTime() + 3 * 24 * 60 * 60 * 1000);
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: fixture.gameOneId }, data: { scheduledDate: null } });
    await getPrisma().sportEventRoundMatch.update({ where: { id: fixture.gameId }, data: { scheduledDate: later } });
    const squares = new PrismaSquaresRepository(getAppPrisma());

    expect(await squares.findDueForAutoDraw(EARLIER, KICKOFF)).not.toContain(fixture.contestId);
    expect(await squares.findDueForAutoDraw(EARLIER, later)).toContain(fixture.contestId);
  });

  it('finds a postponed game\'s board before its kickoff while that kickoff is ahead, and none once it has passed with no new date', async () => {
    const [ahead, passed] = await Promise.all([seedSquaresContest(), seedSquaresContest()]);
    const prisma = getPrisma();
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: { in: [ahead.gameId, passed.gameId] } }, data: { status: 'POSTPONED' } });
    await prisma.sportEventRoundMatch.update({ where: { id: ahead.gameId }, data: { scheduledDate: KICKOFF } });
    await prisma.sportEventRoundMatch.update({ where: { id: passed.gameId }, data: { scheduledDate: EARLIER } });
    const squares = new PrismaSquaresRepository(getAppPrisma());

    const due = await squares.findDueForAutoDraw(justBefore, KICKOFF);

    expect(due).toContain(ahead.contestId);
    expect(due).not.toContain(passed.contestId);
  });

  it('finds no board on a postponed game with no time of its own once its event\'s start has passed', async () => {
    const fixture = await seedSquaresContest();
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: fixture.gameId }, data: { status: 'POSTPONED' } });
    const squares = new PrismaSquaresRepository(getAppPrisma());

    expect(await squares.findDueForAutoDraw(EARLIER, KICKOFF)).toContain(fixture.contestId);
    expect(await squares.findDueForAutoDraw(KICKOFF, new Date(KICKOFF.getTime() + 5 * 60 * 1000))).not.toContain(fixture.contestId);
  });

  it('finds a board whose game is under way before its time, and none whose game is over or cancelled', async () => {
    const [underWay, over, cancelled] = await Promise.all([seedSquaresContest(), seedSquaresContest(), seedSquaresContest()]);
    const prisma = getPrisma();
    // Each Game's status, as the result writer sets it, read by the squares contest's Game (#2050).
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: underWay.gameId }, data: { status: 'IN_PROGRESS' } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: over.gameId }, data: { status: 'COMPLETED', completedAt: new Date() } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: cancelled.gameId }, data: { status: 'CANCELLED' } });

    const due = await new PrismaSquaresRepository(getAppPrisma()).findDueForAutoDraw(EARLIER, KICKOFF);

    expect(due).toContain(underWay.contestId);
    expect(due).not.toContain(over.contestId);
    expect(due).not.toContain(cancelled.contestId);
  });

  it('skips a board already drawn and a contest still in draft', async () => {
    const [drawn, draft] = await Promise.all([seedSquaresContest(), seedSquaresContest()]);
    const squares = new PrismaSquaresRepository(getAppPrisma());
    await squares.recordDraw(drawOf(drawn));
    await getPrisma().contest.update({ where: { id: draft.contestId }, data: { status: 'DRAFT' } });

    const due = await squares.findDueForAutoDraw(EARLIER, KICKOFF);

    expect(due).not.toContain(drawn.contestId);
    expect(due).not.toContain(draft.contestId);
  });

  it('finds a full board long before kickoff, for a draw that failed at the claim that filled it, and not one box short', async () => {
    const [full, oneShort] = await Promise.all([seedSquaresContest(), seedSquaresContest()]);
    const cells = Array.from({ length: 100 }, (_, cell) => ({ rowIndex: Math.floor(cell / 10), columnIndex: cell % 10 }));
    await getPrisma().contestEntrySquare.createMany({ data: cells.map((cell) => ({ ...cell, contestId: full.contestId, contestEntryId: full.entryIds[0] })) });
    await getPrisma().contestEntrySquare.createMany({ data: cells.slice(1).map((cell) => ({ ...cell, contestId: oneShort.contestId, contestEntryId: oneShort.entryIds[0] })) });

    const due = await new PrismaSquaresRepository(getAppPrisma()).findDueForAutoDraw(EARLIER, justBefore);

    expect(due).toContain(full.contestId);
    expect(due).not.toContain(oneShort.contestId);
  });

  it('finds no board whose draw has closed: an under-way game with its first period scored, or a full board whose game is over', async () => {
    const [scored, fullOver] = await Promise.all([seedSquaresContest(), seedSquaresContest()]);
    const prisma = getPrisma();
    await prisma.sportEventRoundMatchGame.update({ where: { id: scored.gameOneId }, data: { status: 'IN_PROGRESS' } });
    const side = await prisma.sportEventRoundMatchGameSideResult.findFirstOrThrow({ where: { sportEventRoundMatchGameId: scored.gameOneId } });
    await prisma.sportEventRoundMatchGameSideResultPeriodScore.create({ data: { sportEventRoundMatchGameSideResultId: side.id, kind: 'REGULAR', periodNumber: 1, score: 7 } });
    const cells = Array.from({ length: 100 }, (_, cell) => ({ rowIndex: Math.floor(cell / 10), columnIndex: cell % 10 }));
    await prisma.contestEntrySquare.createMany({ data: cells.map((cell) => ({ ...cell, contestId: fullOver.contestId, contestEntryId: fullOver.entryIds[0] })) });
    await prisma.sportEventRoundMatchGame.update({ where: { id: fullOver.gameOneId }, data: { status: 'COMPLETED', completedAt: new Date() } });

    const due = await new PrismaSquaresRepository(getAppPrisma()).findDueForAutoDraw(EARLIER, KICKOFF);

    expect(due).not.toContain(scored.contestId);
    expect(due).not.toContain(fullOver.contestId);
  });

  it('reads every due board in two statements, however many there are', async () => {
    const fixtures = await Promise.all([seedSquaresContest(), seedSquaresContest(), seedSquaresContest()]);
    const squares = new PrismaSquaresRepository(getAppPrisma());

    const { result, statements } = await recordStatements(() => squares.findDueForAutoDraw(EARLIER, KICKOFF));

    expect(result).toEqual(expect.arrayContaining(fixtures.map((fixture) => fixture.contestId)));
    // One for the boards due by kickoff, one for the full boards.
    expect(statements).toHaveLength(2);
  });
});

describe('a claim racing the draw', () => {
  it('makes a claim made while the draw is being recorded wait for it, then refuses the claim as drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();

    // poolmaster-allow-computed-write: a stand-in for the draw on another connection, holding the contest lock
    const holder = holdContestLocks(prisma, [fixture.contestId], (tx) => tx.contestSquaresDraw.create({ data: { contestId: fixture.contestId, seed: 'held-seed', rowDigits: IN_ORDER, columnDigits: IN_ORDER, drawnByUserId: fixture.userId } }));
    const holderPid = await holder.ready;
    const claimed = new PrismaSquaresRepository(getAppPrisma()).claim(claimOf(fixture, fixture.entryIds[0], 0, 0));
    await waitUntilBlockedBy(prisma, holderPid).finally(() => holder.release());

    expect(await claimed).toBe('drawn');
    expect(await prisma.contestEntrySquare.count({ where: { contestId: fixture.contestId } })).toBe(0);
  });

  it('makes a draw recorded while a box is being claimed wait for it, then submits the entry that claimed it', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();
    const [first] = fixture.entryIds;

    const holder = holdContestLocks(prisma, [fixture.contestId], (tx) => tx.contestEntrySquare.create({
      data: { contestId: fixture.contestId, contestEntryId: first, rowIndex: 0, columnIndex: 0 },
    }));
    const holderPid = await holder.ready;
    const drawn = new PrismaSquaresRepository(getAppPrisma()).recordDraw(drawOf(fixture));
    await waitUntilBlockedBy(prisma, holderPid).finally(() => holder.release());

    // The draw answers the box claimed while it waited, read under the lock.
    expect(await drawn).toEqual([expect.objectContaining({ contestEntryId: first, rowIndex: 0, columnIndex: 0 })]);
    expect((await prisma.contestEntrySlot.findFirstOrThrow({ where: { contestEntryId: first } })).status).toBe('SUBMITTED');
  });
});

describe('PrismaSquaresRepository frozen winners', () => {
  it('replaces the contest\'s winners and reads them by period, an unclaimed box with no entry', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma());
    const [first, second] = fixture.entryIds;
    const winner = (periodNumber: number, contestEntryId: string | null) => ({
      contestId: fixture.contestId, periodNumber, isFinal: periodNumber === 4, rowIndex: 3, columnIndex: periodNumber, contestEntryId, settledAt: DRAWN_AT,
    });
    await squares.replaceWinners(fixture.contestId, [winner(2, first), winner(1, second)]);
    await squares.replaceWinners(fixture.contestId, [winner(4, null), winner(1, first)]);

    expect((await squares.findWinners(fixture.contestId)).map((each) => [each.periodNumber, each.isFinal, each.contestEntryId])).toEqual([[1, false, first], [4, true, null]]);
  });
});

describe('the automatic draw sweep queues one job per due board', () => {
  const KICKOFF = new Date('2030-02-03T23:30:00.000Z');
  const sweepAt = () => new SquaresAutoDrawScheduler({
    squares: new PrismaSquaresRepository(getAppPrisma()),
    jobs: integrationBackgroundJobs().queue,
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    now: () => KICKOFF,
  });
  const drawJobsOf = async (contestIds: readonly string[]) => (await getPrisma().backgroundJob.findMany({
    where: { type: BackgroundJobType.DRAW_SQUARES_BOARD },
    select: { status: true, payload: true },
  })).filter((job) => contestIds.includes((job.payload as { contestId: string }).contestId));

  beforeEach(() => getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.DRAW_SQUARES_BOARD } }));

  it('queues one DRAW_SQUARES_BOARD job per due board, and none more on the next tick while they wait', async () => {
    const boards = await Promise.all([seedSquaresContest(), seedSquaresContest()]);
    const sweep = sweepAt();

    await sweep.runSweep();
    await sweep.runSweep();

    const jobs = await drawJobsOf(boards.map((board) => board.contestId));
    expect(jobs).toHaveLength(2);
    expect(jobs.every((job) => job.status === BackgroundJobStatus.QUEUED)).toBe(true);
  });

  it('costs the same statements to sweep 2 due boards as 20: its two reads and one insert of the jobs', async () => {
    const statementsFor = async (boards: number) => {
      await Promise.all(Array.from({ length: boards }, () => seedSquaresContest()));
      const { statements } = await recordStatements(() => sweepAt().runSweep());
      // The boards are left behind, no longer due, so the next count sweeps only its own.
      await getPrisma().contest.updateMany({ where: { contestType: 'SQUARES' }, data: { status: 'COMPLETED' } });
      await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.DRAW_SQUARES_BOARD } });
      return statements.length;
    };

    const few = await statementsFor(2);
    const many = await statementsFor(20);

    expect(many).toBe(few);
  });
});
