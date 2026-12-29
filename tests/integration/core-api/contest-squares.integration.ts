/**
 * Squares contests (#711) against Postgres: claiming and clearing boxes, recording the draw with
 * the entries it submits, freezing winners, and the guards that keep two claims off one box, an
 * entry within its box limit and the grid fixed once its digits are drawn.
 */
import { randomUUID } from 'node:crypto';
import { integrationJobUnitOfWork, asWriteRoute,
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { BackgroundJobStatus, BackgroundJobType, ContestStatus, ContestType, StartPrecision } from '@poolmaster/shared/domain';
import { SquaresAutoDrawScheduler } from '../../../packages/core-api/src/modules/selections/squares-auto-draw-scheduler';
import { holdContestLocks, waitUntilBlockedBy } from '../contest-lock';
import {
  PrismaContestEntryRepository,
  PrismaContestRepository,
  PrismaSquaresRepository,
} from '../../../packages/core-api/src/adapters';
import { recordStatements } from '../statement-log';
import { PrismaContestResettleRepository } from '../../../packages/core-api/src/adapters/prisma-contest-resettle-repository';
import { entrySlotIdsOfRow, firstCoveredSeasonSlotIdRow } from '../../support/contest-rows';
import { seedSquaresContest, SQUARES_KICKOFF, type SquaresFixture } from '../squares-fixture';
import { gameLocksAt, refreshEventLocks } from '../event-locks';
import { expectDefined } from '../../support/expect-defined';
import { runnableSweep } from '../../support/runnable-sweep';
import { rowLocksOver } from '../../support/lock-code';
import { squaresDrawOnAnotherConnection, squaresDrawWithRepeatedDigits } from '../../support/unreachable-states';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const IN_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const DRAWN_AT = new Date('2030-02-01T12:00:00.000Z');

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
    const contests = new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    expect((await contests.findWithDrawById(fixture.contestId))?.squaresGame).toEqual({ sportEventRoundMatchGameId: fixture.gameOneId });
    expect((await contests.findWithDrawById(fixture.contestId))?.drawnAt).toBeUndefined();
    expect((await contests.findWithSportById(fixture.contestId))?.squaresGame).toEqual({ sportEventRoundMatchGameId: fixture.gameOneId });
    expect(await contests.findRowById(fixture.contestId)).toMatchObject({ id: fixture.contestId, contestType: ContestType.SQUARES });
    expect((await contests.findWithCoverageById(fixture.contestId))?.sportEventIds).toEqual([fixture.sportEventId]);

    await new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).recordDraw(drawOf(fixture));

    expect((await contests.findWithDrawById(fixture.contestId))?.drawnAt).toEqual(DRAWN_AT);
  });
});

describe('the slots squares are played on', () => {
  it('refuses a series slot or a regular-season week made squares-eligible in the database: squares are played on single postseason games only', async () => {
    const prisma = getPrisma();
    const series = await prisma.sportLeagueCompetitionSlot.findFirstOrThrow({ where: { seriesFormat: 'BEST_OF' }, select: { id: true } });
    const week = await prisma.sportLeagueCompetitionSlot.findFirstOrThrow({ where: { slotKind: 'WEEK', seriesFormat: 'SINGLE_GAME' }, select: { id: true } });

    for (const { id } of [series, week]) {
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
  it('finds the squares contests in the statuses asked for on the named Games, and none on another Game', async () => {
    const open = await seedSquaresContest();
    const settled = await seedSquaresContest();
    const prisma = getPrisma();
    await prisma.contest.update({ where: { id: settled.contestId }, data: { status: 'COMPLETED' } });
    const contests = new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const ids = async (gameIds: string[], statuses: Parameters<PrismaContestRepository['findSquaresOnGames']>[1]) =>
      (await contests.findSquaresOnGames(gameIds, statuses)).map((contest) => contest.id).sort();

    expect(await ids([open.gameOneId, settled.gameOneId], [ContestStatus.OPEN, ContestStatus.COMPLETED])).toEqual([open.contestId, settled.contestId].sort());
    expect(await ids([open.gameOneId, settled.gameOneId], [ContestStatus.COMPLETED])).toEqual([settled.contestId]);
    expect(await ids([open.gameOneId, settled.gameOneId], [ContestStatus.OPEN])).toEqual([open.contestId]);
    expect(await ids([randomUUID()], [ContestStatus.OPEN])).toEqual([]);
  });

  it('narrows a slot\'s Re-settle candidates to its Final squares contests when asked, for a slot still being played', async () => {
    const settled = await seedSquaresContest();
    const prisma = getPrisma();
    await prisma.contest.update({ where: { id: settled.contestId }, data: { status: 'COMPLETED' } });
    const seasonSlotId = await firstCoveredSeasonSlotIdRow(prisma, settled.contestId);
    const resettles = new PrismaContestResettleRepository(getAppPrisma());

    expect((await resettles.findCandidates(seasonSlotId, { contestType: 'SQUARES', status: 'COMPLETED' })).map((candidate) => candidate.contestId)).toEqual([settled.contestId]);
    expect(await resettles.findCandidates(seasonSlotId, { contestType: 'PICK_EM', status: 'COMPLETED' })).toEqual([]);
  });
});

describe('PrismaSquaresRepository claiming and clearing', () => {
  it('claims empty boxes and reads them by row then column', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const [first, second] = fixture.entryIds;

    expect(await squares.claim(claimOf(fixture, second, 3, 1))).toBe('claimed');
    expect(await squares.claim(claimOf(fixture, first, 0, 9))).toBe('claimed');

    expect((await squares.findSquares(fixture.contestId)).map((box) => [box.contestEntryId, box.rowIndex, box.columnIndex, box.claimedByUserId]))
      .toEqual([[first, 0, 9, fixture.userId], [second, 3, 1, fixture.userId]]);
  });

  it('[with-squad] ContestEntryRepository.findSummariesOnGrid lists an entry holding a box as entered, once however many it holds, with the viewer\'s own entry without one as not entered', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const entries = new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const [mine, theirs] = fixture.entryIds;
    const { squadId } = await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: mine }, select: { squadId: true } });
    await squares.claim(claimOf(fixture, theirs, 0, 0));
    await squares.claim(claimOf(fixture, theirs, 0, 1));

    const rows = await entries.findSummariesOnGrid(fixture.contestId, squadId);

    expect(new Map(rows.map((row) => [row.id, row.hasEntered]))).toEqual(new Map([[mine, false], [theirs, true]]));
    expect(rows).toHaveLength(2);
  });

  it('[no-squad] ContestEntryRepository.findSummariesOnGrid lists only the entries holding a box to a viewer with no team, counting this contest\'s boxes inside the entries\' statement', async () => {
    const fixture = await seedSquaresContest();
    const other = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const entries = new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    await squares.claim(claimOf(fixture, fixture.entryIds[1], 4, 4));
    await squares.claim(claimOf(other, other.entryIds[0], 4, 4));

    const { result: rows, statements } = await recordStatements(() => entries.findSummariesOnGrid(fixture.contestId, null));

    expect(rows.map((row) => [row.id, row.hasEntered])).toEqual([[fixture.entryIds[1], true]]);
    const [counted, ...others] = statements.filter(({ sql }) => sql.includes('"contest_entry_squares"'));
    expect(others).toEqual([]);
    // The count names the contest: without it the boxes of every contest are grouped for one list.
    expect(counted.sql).toMatch(/COUNT\(\*\)[^)]*"contest_entry_squares"\."contest_id" = \$\d+ GROUP BY/);
  });

  it('refuses a box already held, keeping its holder', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const [first, second] = fixture.entryIds;
    await squares.claim(claimOf(fixture, first, 5, 5));

    expect(await squares.claim(claimOf(fixture, second, 5, 5))).toBe('taken');
    expect((await squares.findSquares(fixture.contestId)).map((box) => box.contestEntryId)).toEqual([first]);
  });

  it('refuses a claim past the entry\'s box limit', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const [first] = fixture.entryIds;
    await squares.claim(claimOf(fixture, first, 0, 0, 2));
    await squares.claim(claimOf(fixture, first, 0, 1, 2));

    expect(await squares.claim(claimOf(fixture, first, 0, 2, 2))).toBe('limitReached');
    expect(await squares.findSquares(fixture.contestId)).toHaveLength(2);
  });

  it('[leaves-others] PrismaSquaresRepository.clear clears a held box only for its holder, and answers empty for a box nobody holds, leaving the holder\'s other boxes in its row and column', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const [holder, other] = fixture.entryIds;
    await squares.claim(claimOf(fixture, holder, 2, 2));
    // The holder's boxes in the same row and in the same column stay.
    await squares.claim(claimOf(fixture, holder, 2, 5));
    await squares.claim(claimOf(fixture, holder, 5, 2));
    const box = { contestId: fixture.contestId, rowIndex: 2, columnIndex: 2 };

    expect(await squares.clear({ ...box, contestEntryId: other })).toBe('empty');
    expect(await squares.clear({ ...box, contestEntryId: holder })).toBe('cleared');
    expect(await squares.clear({ ...box, contestEntryId: holder })).toBe('empty');
    expect((await squares.findSquares(fixture.contestId)).map(({ contestEntryId, rowIndex, columnIndex }) => [contestEntryId, rowIndex, columnIndex]).sort((left, right) => String(left).localeCompare(String(right)))).toEqual([[holder, 2, 5], [holder, 5, 2]]);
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
  it('[leaves-others] PrismaSquaresRepository.recordDraw writes the digits, submits every entry holding a box, leaving an entry without a box in draft, and answers the boxes as drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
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
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    await squares.recordDraw(drawOf(fixture));

    expect(await squares.recordDraw({ ...drawOf(fixture), seed: 'second-seed', rowDigits: [...IN_ORDER].reverse() })).toBe('alreadyDrawn');
    expect((await squares.findDraw(fixture.contestId))?.seed).toBe('integration-seed');
  });

  it('refuses digits that are not 0 to 9 once each in the database', async () => {
    const fixture = await seedSquaresContest();
    await expect(squaresDrawWithRepeatedDigits(getPrisma(), fixture.contestId)).rejects.toThrow(/contest_squares_draws_digits_check/);
  });

  it('refuses claiming and clearing once the digits are drawn', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    await squares.claim(claimOf(fixture, fixture.entryIds[0], 1, 1));
    await squares.recordDraw(drawOf(fixture));

    expect(await squares.claim(claimOf(fixture, fixture.entryIds[0], 2, 2))).toBe('drawn');
    expect(await squares.clear({ contestId: fixture.contestId, contestEntryId: fixture.entryIds[0], rowIndex: 1, columnIndex: 1 })).toBe('drawn');
    expect(await squares.findSquares(fixture.contestId)).toHaveLength(1);
  });

  it('refuses an entry joining once the digits are drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();
    await new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).recordDraw(drawOf(fixture));
    const entry = await prisma.contestEntry.findUniqueOrThrow({ where: { id: fixture.entryIds[0] } });

    expect(await new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).create({
      contestId: fixture.contestId, squadId: entry.squadId, nameOf: () => 'Late Entry', contestSeasonSlotIds: await entrySlotIdsOfRow(prisma, fixture.contestId),
    }, { entriesPerContest: () => null, entriesPerSquad: null })).toEqual({ status: 'contestDrawn' });
  });
});

describe('withdrawing a squares entry', () => {
  it('deletes an entry with the boxes it holds before the digits are drawn, leaving the other entries\' boxes, and refuses once they are drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const entries = new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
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
  const HOUR = 60 * 60 * 1000;
  const justBefore = (at: Date) => new Date(at.getTime() - 1);

  it('finds an undrawn open board at its Game\'s stored lock, and not a moment before (#3078)', async () => {
    const fixture = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    expect(await squares.findDueForAutoDraw(justBefore(fixture.locksAt))).not.toContain(fixture.contestId);
    expect(await squares.findDueForAutoDraw(fixture.locksAt)).toContain(fixture.contestId);
  });

  it('follows a kickoff the feed moves before the lock has passed, so a moved game draws at its new lock', async () => {
    const fixture = await seedSquaresContest();
    const moved = new Date(SQUARES_KICKOFF.getTime() + 2 * HOUR);
    await getPrisma().sportEventRoundMatch.update({ where: { id: fixture.gameId }, data: { scheduledDate: moved, scheduledDatePrecision: StartPrecision.DATE_TIME } });
    await refreshEventLocks([fixture.sportEventId]);
    const newLock = expectDefined(await gameLocksAt(fixture.gameOneId), 'moved lock');
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    expect(newLock.getTime()).toBe(fixture.locksAt.getTime() + 2 * HOUR);
    expect(await squares.findDueForAutoDraw(fixture.locksAt)).not.toContain(fixture.contestId);
    expect(await squares.findDueForAutoDraw(newLock)).toContain(fixture.contestId);
  });

  it('keeps a board due at its passed lock when the game then moves later, since a passed lock stays (#3074)', async () => {
    const fixture = await seedSquaresContest();
    await getPrisma().sportEventRoundMatch.update({ where: { id: fixture.gameId }, data: { scheduledDate: new Date(SQUARES_KICKOFF.getTime() + 24 * HOUR), scheduledDatePrecision: StartPrecision.DATE_TIME } });
    await refreshEventLocks([fixture.sportEventId], fixture.locksAt);

    expect(await gameLocksAt(fixture.gameOneId)).toEqual(fixture.locksAt);
    expect(await new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDueForAutoDraw(fixture.locksAt)).toContain(fixture.contestId);
  });

  it('keeps a board due at its lock when its game is postponed with no new date, the lock staying as it was (#2701 reversed)', async () => {
    const fixture = await seedSquaresContest();
    const prisma = getPrisma();
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: fixture.gameId }, data: { status: 'POSTPONED' } });
    await prisma.sportEventRoundMatch.update({ where: { id: fixture.gameId }, data: { scheduledDate: null, scheduledDatePrecision: null } });
    await refreshEventLocks([fixture.sportEventId]);

    expect(await gameLocksAt(fixture.gameOneId)).toEqual(fixture.locksAt);
    expect(await new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDueForAutoDraw(fixture.locksAt)).toContain(fixture.contestId);
  });

  it('finds a board whose game is under way at its lock, and none whose game is over or cancelled', async () => {
    const [underWay, over, cancelled] = await Promise.all([seedSquaresContest(), seedSquaresContest(), seedSquaresContest()]);
    const prisma = getPrisma();
    // Each Game's status, as the result writer sets it, read by the squares contest's Game (#2050).
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: underWay.gameId }, data: { status: 'IN_PROGRESS' } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: over.gameId }, data: { status: 'COMPLETED', completedAt: new Date() } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: cancelled.gameId }, data: { status: 'CANCELLED' } });

    const due = await new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDueForAutoDraw(SQUARES_KICKOFF);

    expect(due).toContain(underWay.contestId);
    expect(due).not.toContain(over.contestId);
    expect(due).not.toContain(cancelled.contestId);
  });

  it('skips a board already drawn and a contest still in draft', async () => {
    const [drawn, draft] = await Promise.all([seedSquaresContest(), seedSquaresContest()]);
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    await squares.recordDraw(drawOf(drawn));
    await getPrisma().contest.update({ where: { id: draft.contestId }, data: { status: 'DRAFT' } });

    const due = await squares.findDueForAutoDraw(SQUARES_KICKOFF);

    expect(due).not.toContain(drawn.contestId);
    expect(due).not.toContain(draft.contestId);
  });

  it('finds a full board long before its lock, for a draw that failed at the claim that filled it, and not one box short', async () => {
    const [full, oneShort] = await Promise.all([seedSquaresContest(), seedSquaresContest()]);
    const cells = Array.from({ length: 100 }, (_, cell) => ({ rowIndex: Math.floor(cell / 10), columnIndex: cell % 10 }));
    await getPrisma().contestEntrySquare.createMany({ data: cells.map((cell) => ({ ...cell, contestId: full.contestId, contestEntryId: full.entryIds[0] })) });
    await getPrisma().contestEntrySquare.createMany({ data: cells.slice(1).map((cell) => ({ ...cell, contestId: oneShort.contestId, contestEntryId: oneShort.entryIds[0] })) });

    const due = await new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDueForAutoDraw(new Date(full.locksAt.getTime() - HOUR));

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

    const due = await new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDueForAutoDraw(SQUARES_KICKOFF);

    expect(due).not.toContain(scored.contestId);
    expect(due).not.toContain(fullOver.contestId);
  });

  it('reads every due board in two statements, however many there are', async () => {
    const fixtures = await Promise.all([seedSquaresContest(), seedSquaresContest(), seedSquaresContest()]);
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const { result, statements } = await recordStatements(() => squares.findDueForAutoDraw(SQUARES_KICKOFF));

    expect(result).toEqual(expect.arrayContaining(fixtures.map((fixture) => fixture.contestId)));
    // One for the boards whose lock has passed, one for the full boards.
    expect(statements).toHaveLength(2);
  });
});

describe('a claim racing the draw', () => {
  it('makes a claim made while the draw is being recorded wait for it, then refuses the claim as drawn', async () => {
    const prisma = getPrisma();
    const fixture = await seedSquaresContest();

    // A stand-in for the draw on another connection, holding the contest lock.
    const holder = holdContestLocks(prisma, [fixture.contestId], (tx) => squaresDrawOnAnotherConnection(tx, { contestId: fixture.contestId, drawnByUserId: fixture.userId }));
    const holderPid = await holder.ready;
    const claimed = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).claim(claimOf(fixture, fixture.entryIds[0], 0, 0));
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
    const drawn = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).recordDraw(drawOf(fixture));
    await waitUntilBlockedBy(prisma, holderPid).finally(() => holder.release());

    // The draw answers the box claimed while it waited, read under the lock.
    expect(await drawn).toEqual([expect.objectContaining({ contestEntryId: first, rowIndex: 0, columnIndex: 0 })]);
    expect((await prisma.contestEntrySlot.findFirstOrThrow({ where: { contestEntryId: first } })).status).toBe('SUBMITTED');
  });
});

describe('PrismaSquaresRepository frozen winners', () => {
  it('[leaves-others] PrismaSquaresRepository.replaceWinners replaces the contest\'s winners and reads them by period, an unclaimed box with no entry, leaving another contest\'s winners', async () => {
    const fixture = await seedSquaresContest();
    const other = await seedSquaresContest();
    const squares = new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const [first, second] = fixture.entryIds;
    const winner = (periodNumber: number, contestEntryId: string | null) => ({
      contestId: fixture.contestId, periodNumber, isFinal: periodNumber === 4, rowIndex: 3, columnIndex: periodNumber, contestEntryId, settledAt: DRAWN_AT,
    });
    await asWriteRoute(() => squares.replaceWinners(fixture.contestId, [winner(2, first), winner(1, second)]));
    await asWriteRoute(() => squares.replaceWinners(other.contestId, [{ ...winner(2, other.entryIds[0]), contestId: other.contestId }]));
    await asWriteRoute(() => squares.replaceWinners(fixture.contestId, [winner(4, null), winner(1, first)]));

    expect((await squares.findWinners(fixture.contestId)).map((each) => [each.periodNumber, each.isFinal, each.contestEntryId])).toEqual([[1, false, first], [4, true, null]]);
    expect((await squares.findWinners(other.contestId)).map((each) => [each.periodNumber, each.contestEntryId])).toEqual([[2, other.entryIds[0]]]);
  });
});

describe('the automatic draw sweep queues one job per due board', () => {
  const KICKOFF = new Date('2030-02-03T23:30:00.000Z');
  const sweepAt = () => runnableSweep((sweeps) => new SquaresAutoDrawScheduler({ sweeps,
    unitOfWork: integrationJobUnitOfWork(getAppPrisma()),
    squares: new PrismaSquaresRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    jobs: integrationBackgroundJobs().queue,
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    now: () => KICKOFF,
  }));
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
      // One board at a time: each seeds its locks in a unit of work of its own (#3080), and twenty at
      // once would wait on each other for the test pool's connections.
      for (let board = 0; board < boards; board += 1) await seedSquaresContest();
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
