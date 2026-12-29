import { ADMIN_SOURCE } from '../../support/fed-facts';
import type { AppDatabase } from '../../../packages/core-api/src/core/unit-of-work';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, SeasonSlotStatus, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaContestRepository, PrismaSportEventRepository } from '../../../packages/core-api/src/adapters';
import { createContestService, createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import type { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import {
  asWriteRoute,
  authHeaders,
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  getApp,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationSettlementWiring,
  integrationSyncFindings, integrationAdapters, integrationTiers,
  integrationEventDerivations,
  viaRootAdminWriteRoute,
  viaScoreSyncUnit,
} from '../helpers';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { enterGolfRound } from '../golf-rounds';
import { recordStatements, statementCounts, statementParams, statementsOn, statementTarget, StatementVerb, type RecordedStatement } from '../statement-log';
import { freshEventEdition } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { participantLeagueId } from '../../support/participant-league';
import { testDomainEvents } from '../../support/domain-events';
import { sportRowKeys } from '../../support/sport-rows';
import { contestOnEvents, contestTemplateId, entrySlotsCreate, standingSlotOfEventRow } from '../../support/contest-rows';
import { finishSlotsAndSettle } from '../finish-slots';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { createEventRounds, createSlottedEvent } from '../../support/slotted-events';
import { createStrokePlayResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { rowLocksOver } from '../../support/lock-code';
import { settledEventPicks, type SettledPlace, type SettledSlotPlace, writeSettledSlotStandings, writeSettledStandings } from '../../support/settled-standings';
import { okBody } from '../list-route-seeds';
import { eventLocksAt, refreshEventLockRows } from '../../support/lock-rows';
import { lineupLeaderboardSchema } from '../../support/registered-schema';
import { openedLineup } from '../opened-lineup';
import { scoreOfText } from '../../support/score-text';

// The roster contest leaderboard's reads against real Postgres (#1162): however many events the
// contest has, its entries come from one query and its picks from one more, and only the picks
// of the events scored live: the shown one and any not settled yet. A settled event answers
// from its frozen standings, without its picks. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const DAY = 24 * 60 * 60 * 1000;
const ENTRIES = 3;
const PICKS_PER_EVENT = 4;

/**
 * A golf event that started `daysAgo`, with a field of `PICKS_PER_EVENT` golfers. With
 * `scoresToPar`, golfer N has finished two rounds at the Nth score to par.
 */
async function createEvent(label: string, daysAgo: number, status: SportEventStatus, scoresToPar?: readonly number[]) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `${label} ${randomUUID().slice(0, 6)}`, status, slots: [{ startsAt: new Date(Date.now() - daysAgo * DAY), endsAt: new Date(Date.now() - daysAgo * DAY + 3 * DAY) }] });
  // Two rounds a day apart, in the event's slot.
  if (scoresToPar) await createEventRounds(prisma, event.id, 2);
  const field = [];
  for (let golfer = 1; golfer <= PICKS_PER_EVENT; golfer++) {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Golfer ${golfer} ${randomUUID().slice(0, 6)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
    });
    field.push(await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id }, include: { participant: { select: { id: true } } } }));
  }
  if (scoresToPar) {
    // Entered as a root admin's rounds are, which works out each golfer's standing: the first
    // round carries the event's score to par, the second is level. The event keeps the status the
    // test gives it, so the entry derives nothing (#3111).
    for (const roundNumber of [1, 2]) {
      await enterGolfRound(event.id, roundNumber, field.flatMap((row, index) => {
        const scoreToPar = scoresToPar.at(index);
        if (scoreToPar === undefined) return [];
        const toPar = roundNumber === 1 ? scoreToPar : 0;
        return [{ participantId: row.participant.id, strokes: 72 + toPar, scoreToPar: toPar }];
      }));
    }
    // The entry queues the event's board rebuild; it runs now, before any contest is on the event.
    await drainBackgroundJobs();
  }
  return { event, field };
}

/**
 * A four-major contest of `status` whose viewer is its commissioner, with three entries that
 * each submitted every major and picked its whole field. Every major but the last finished and
 * settled, its standings frozen; the last is under way unless `lastSettled`.
 */
async function fourMajors(status: ContestStatus, lastSettled: boolean) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const majors = [
    await createEvent('Masters', 200, SportEventStatus.COMPLETED),
    await createEvent('PGA', 160, SportEventStatus.COMPLETED),
    await createEvent('US Open', 120, SportEventStatus.COMPLETED),
    await createEvent('Open', 1, lastSettled ? SportEventStatus.COMPLETED : SportEventStatus.IN_PROGRESS),
  ];
  const owner = await createTestUser({ displayName: `Leaderboard Reads ${suffix}` });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `LBR${suffix.toUpperCase()}`, name: `Leaderboard Reads League ${suffix}` },
  });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() },
  });
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, majors.map(({ event }) => event.id))),
      name: `Majors ${suffix}`,
      status,
      contestType: 'TIERED',
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
    },
  });
  const settledAt = new Date();
  const settledMajors = lastSettled ? majors : majors.slice(0, -1);
  const entries = [];
  const slotPlaces = new Map<string, SettledSlotPlace[]>();
  const contestPlaces: SettledPlace[] = [];
  for (let number = 1; number <= ENTRIES; number++) {
    const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Squad ${number} ${suffix}` } });
    const entry = await prisma.contestEntry.create({
      data: {
        contestId: contest.id,
        squadId: squad.id,
        entryNumber: 1,
        name: `Entry ${number}`,
        // A roster entry keeps one row (#2016), submitted the day before the first major.
        slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date(expectDefined(majors[0]).event.startDate.getTime() - DAY) }),
      },
    });
    entries.push(entry);
    const picks = await prisma.contestEntryPick.createManyAndReturn({
      data: majors.flatMap(({ field }) => field.map((row) => ({
        entryId: entry.id,
        sportEventParticipantId: row.id,
        pickedAt: new Date(),
      }))),
    });
    // Entry 1 settles first in every major, entry 3 last.
    // The frozen standings at set places are this read test's input; settlement's ranking is tested in contest-settlement.
    for (const { event, field } of settledMajors) {
      const picked = field.map((row) => expectDefined(picks.find((pick) => pick.sportEventParticipantId === row.id)));
      const slotId = await standingSlotOfEventRow(prisma, contest.id, event.id);
      slotPlaces.set(slotId, [...(slotPlaces.get(slotId) ?? []), { contestEntryId: entry.id, position: number, scoredPickCount: 2, asOf: settledAt, settledAt, totalScore: number - 4,
        rosterPicks: settledEventPicks(picked.map((pick) => pick.id), { counted: 2, totalScore: number - 4 }),
      }]);
    }
    if (status === ContestStatus.COMPLETED) {
      contestPlaces.push({ contestEntryId: entry.id, position: number, scoredPickCount: 8, asOf: settledAt, settledAt, totalScore: 4 * (number - 4) });
    }
  }
  for (const [slotId, places] of slotPlaces) await writeSettledSlotStandings(prisma, contest.id, slotId, places);
  if (contestPlaces.length > 0) await writeSettledStandings(prisma, contest.id, contestPlaces);
  return { contest, entries, majors, viewerId: owner.user.id };
}

/** A league whose commissioner is the viewer, and a golf contest over `events`, ACTIVE, counting each entry's best two. */
async function golfContest(events: ReadonlyArray<{ event: { id: string } }>) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Leaderboard Reads ${suffix}` });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `LBR${suffix.toUpperCase()}`, name: `Leaderboard Reads League ${suffix}` },
  });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() },
  });
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, events.map(({ event }) => event.id))),
      name: `Season ${suffix}`,
      status: ContestStatus.ACTIVE,
      contestType: 'TIERED',
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
    },
  });
  /** An entry named `name` that picked those field rows in each event of `picks`, submitted when it picked in any. */
  const addEntry = async (name: string, picks: ReadonlyArray<{ eventId: string; fieldRowIds: readonly string[] }>) => {
    const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `${name} Squad ${suffix}` } });
    const entry = await prisma.contestEntry.create({
      data: {
        contestId: contest.id,
        squadId: squad.id,
        entryNumber: 1,
        name,
        // A roster entry keeps one row (#2016): submitted once it picks in any major.
        slots: await entrySlotsCreate(prisma, contest.id, picks.length > 0 ? { status: 'SUBMITTED', submittedAt: new Date() } : {}),
      },
    });
    await prisma.contestEntryPick.createMany({
      data: picks.flatMap(({ fieldRowIds }) => fieldRowIds.map((sportEventParticipantId) => ({
        entryId: entry.id, sportEventParticipantId, pickedAt: new Date(),
      }))),
    });
    return entry;
  };
  /** The entries' frozen standings in a settled event: [entry id, position, total score] each. */
  const freeze = async (sportEventId: string, places: ReadonlyArray<readonly [string, number, number]>) => writeSettledSlotStandings(
    prisma, contest.id, await standingSlotOfEventRow(prisma, contest.id, sportEventId),
    places.map(([contestEntryId, position, totalScore]) => ({ contestEntryId, position, scoredPickCount: 2, asOf: new Date(), totalScore })),
  );
  return { contest, viewerId: owner.user.id, viewerHeaders: owner.headers, addEntry, freeze };
}

/** Each statement reading the picks, as the events among `sportEventIds` it names. */
function pickReadsOf(statements: readonly RecordedStatement[], sportEventIds: readonly string[] = []): string[][] {
  return statementsOn(statements, StatementVerb.SELECT, 'contest_entry_picks')
    .map((statement) => sportEventIds.filter((id) => statementParams(statement).includes(id)));
}

const majorIds = (season: Awaited<ReturnType<typeof fourMajors>>) => season.majors.map((major) => major.event.id);

function serviceOn(prisma: AppDatabase) {
  return createContestService(integrationAdapters(prisma), getApp().log, { planEntitlements: integrationPlanEntitlements(prisma), tiers: integrationTiers() });
}

describe('ContestService.getLeaderboard reads (#1162)', () => {
  it('reads the entries once and only the major under way\'s picks, not every pick once per major', async () => {
    const season = await fourMajors(ContestStatus.ACTIVE, false);
    const { result: { board: leaderboard }, statements } = await recordStatements(() => serviceOn(getAppPrisma()).getLeaderboard(season.contest.id, season.viewerId));

    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).toHaveLength(1);
    expect(pickReadsOf(statements, majorIds(season))).toEqual([[season.majors[3]?.event.id]]);
    // Three settled majors, from their frozen standings; the live one has scored nobody.
    expect(leaderboard.entries.map((entry) => [entry.name, scoreOfText(entry.totalText), entry.position])).toEqual([
      ['Entry 1', -9, 1],
      ['Entry 2', -6, 2],
      ['Entry 3', -3, 3],
    ]);
    const headers = authHeaders(season.viewerId, `test-${season.viewerId}@integration.test`);
    const openedOn = async (major: number) => {
      const { slotResult, picks } = await openedLineup(season.contest.id, expectDefined(season.entries[0]).id, expectDefined(season.majors[major]).event.id, headers);
      return [slotResult?.displayPosition, scoreOfText(slotResult?.totalText), picks.picks.length];
    };
    expect(await openedOn(2)).toEqual(['1', -3, PICKS_PER_EVENT]);
    expect(await openedOn(3)).toEqual([null, null, PICKS_PER_EVENT]);
  });

  it('computes a golf board in a fixed set of statements, one of them the live major\'s called-off rounds (#3359)', async () => {
    const season = await fourMajors(ContestStatus.ACTIVE, false);

    const { statements } = await recordStatements(() => serviceOn(getAppPrisma()).getLeaderboard(season.contest.id, season.viewerId));

    // The rounds are read once, for the live major's called-off rounds (#3359), the one statement
    // scoring adds for a FIELD event: the event reads count an event's Round rows inside their own
    // joined statement (#2008, #3290). A settled major answers from its frozen standings and reads none.
    expect(statementCounts(statements).filter(([shape]) => shape.startsWith('SELECT sport_event_round'))).toEqual([
      ['SELECT sport_event_round_matches', 1],
      ['SELECT sport_event_rounds', 1],
    ]);
  });

  it('answers a COMPLETED contest from its frozen totals, reading no pick, field row, round or game of any major (#4159)', async () => {
    const season = await fourMajors(ContestStatus.COMPLETED, true);

    const { result: { board: leaderboard }, statements } = await recordStatements(
      () => serviceOn(getAppPrisma()).getLeaderboard(season.contest.id, season.viewerId, season.majors[1]?.event.id),
    );

    expect(pickReadsOf(statements, majorIds(season))).toEqual([]);
    for (const table of ['sport_event_participants', 'sport_event_rounds', 'sport_event_round_matches']) expect(statementsOn(statements, StatementVerb.SELECT, table)).toEqual([]);
    expect(leaderboard.sportEventId).toBe(season.majors[1]?.event.id);
    expect(leaderboard.entries.map((entry) => [entry.name, scoreOfText(entry.totalText), entry.position])).toEqual([
      ['Entry 1', -12, 1],
      ['Entry 2', -8, 2],
      ['Entry 3', -4, 3],
    ]);
  });

  it('computes the live standings email\'s board afresh even when the task keeps a viewer\'s board, so an email never reports older scores', async () => {
    const season = await fourMajors(ContestStatus.ACTIVE, false);
    const service = serviceOn(getAppPrisma());

    const contest = expectDefined(await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findWithDrawById(season.contest.id));

    const { statements } = await recordStatements(async () => {
      await service.getLeaderboard(season.contest.id, season.viewerId);
      await service.leaderboardOf(contest);
    });

    expect(pickReadsOf(statements)).toHaveLength(2);
  });
  it('ranks a settled major\'s frozen results with a live major\'s real scores, totals frozen plus live, and level totals sharing a place', async () => {
    const settled = await createEvent('Masters', 200, SportEventStatus.COMPLETED);
    // Golfers 1 to 4 finish the live major at -5, -3, -2 and level par; two count per entry.
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerId, viewerHeaders, addEntry, freeze } = await golfContest([settled, live]);
    const golfers = live.field.map((row) => row.id);
    const both = (liveGolfers: readonly (string | undefined)[]) => [
      { eventId: settled.event.id, fieldRowIds: [] },
      { eventId: live.event.id, fieldRowIds: liveGolfers.map((id) => expectDefined(id)) },
    ];
    const one = await addEntry('Entry 1', both([golfers[2], golfers[3]]));
    const two = await addEntry('Entry 2', both([golfers[1], golfers[3]]));
    const three = await addEntry('Entry 3', both([golfers[0], golfers[2]]));
    await freeze(settled.event.id, [[one.id, 1, -3], [two.id, 2, -2], [three.id, 3, -1]]);

    const { board: leaderboard } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId);

    // Entry 3: -1 + (-5 - 2) = -8. Entries 1 and 2: -3 + (-2 + 0) and -2 + (-3 + 0), both -5.
    expect(leaderboard.entries.map((entry) => [entry.name, scoreOfText(entry.totalText), entry.position, entry.displayPosition])).toEqual([
      ['Entry 3', -8, 1, '1'],
      ['Entry 1', -5, 2, 'T2'],
      ['Entry 2', -5, 2, 'T2'],
    ]);
    const liveResultOf = async (entryId: string) => (await openedLineup(contest.id, entryId, live.event.id, viewerHeaders)).slotResult;
    expect(await liveResultOf(one.id)).toEqual({ displayPosition: '3', totalText: '-2' });
    expect(await liveResultOf(two.id)).toEqual({ displayPosition: '2', totalText: '-3' });
    expect(await liveResultOf(three.id)).toEqual({ displayPosition: '1', totalText: '-7' });
  });

  it('adds no entry that skipped a cancelled major to its board, since a cancelled major scores nobody, missed or played', async () => {
    const cancelled = await createEvent('Masters', 200, SportEventStatus.CANCELLED);
    const later = await createEvent('Open', -30, SportEventStatus.SCHEDULED);
    const { contest, viewerId, addEntry } = await golfContest([cancelled, later]);
    const played = await addEntry('Played It', [{ eventId: cancelled.event.id, fieldRowIds: [expectDefined(cancelled.field[0]).id, expectDefined(cancelled.field[1]).id] }]);
    await addEntry('Skipped It', []);

    const { board: leaderboard } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId, cancelled.event.id);

    expect(leaderboard.sportEventId).toBe(cancelled.event.id);
    // Nobody scored, so the live board stands level: its one entry reads the level score (#2632).
    expect(leaderboard.standsLevel).toBe(true);
    expect(leaderboard.entries.map((entry) => [entry.id, entry.totalText])).toEqual([[played.id, 'E']]);
  });

  it('counts a cancelled major for nothing and reads neither its field nor its picks, while its entries stay on the board', async () => {
    const cancelled = await createEvent('Masters', 200, SportEventStatus.CANCELLED);
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerId, addEntry } = await golfContest([cancelled, live]);
    const [first, second] = [expectDefined(cancelled.field[0]).id, expectDefined(cancelled.field[1]).id];
    const onlyCancelled = await addEntry('Cancelled Only', [{ eventId: cancelled.event.id, fieldRowIds: [first, second] }]);
    const both = await addEntry('Both Majors', [
      { eventId: cancelled.event.id, fieldRowIds: [first, second] },
      { eventId: live.event.id, fieldRowIds: [expectDefined(live.field[0]).id, expectDefined(live.field[1]).id] },
    ]);

    const { result: { board: leaderboard }, statements } = await recordStatements(() => serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId));

    // No read of the field's tables or the picks names the cancelled major.
    expect(statements
      .filter((statement) => /^SELECT (sport_event_participant|contest_entry_picks)/.test(statementTarget(statement) ?? ''))
      .filter((statement) => statementParams(statement).includes(cancelled.event.id))).toEqual([]);
    expect(leaderboard.sportEventId).toBe(live.event.id);
    expect(leaderboard.entries.map((entry) => [entry.id, scoreOfText(entry.totalText)])).toEqual([
      [both.id, -8],
      // A roster entry's one row enters it for every major (#2016): with no picks in the live one it scores nothing.
      [onlyCancelled.id, null],
    ]);
  });
});

describe('A leaderboard read narrowed to My entries or a search (#3173)', () => {
  /**
   * A live major with three entries, best first: Eagle Eye (-8), Birdie Kings (-7, the viewer's
   * team's) and Bogey Club (-2). The viewer holds a team only when `viewerHoldsBirdieKings`.
   */
  async function threeEntries(viewerHoldsBirdieKings = true) {
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerId, viewerHeaders, addEntry } = await golfContest([live]);
    const golfers = live.field.map((row) => expectDefined(row.id));
    const pick = (first: number, second: number) => [{ eventId: live.event.id, fieldRowIds: [expectDefined(golfers[first]), expectDefined(golfers[second])] }];
    await addEntry('Eagle Eye', pick(0, 1));
    const birdieKings = await addEntry('Birdie Kings', pick(0, 2));
    await addEntry('Bogey Club', pick(2, 3));
    if (viewerHoldsBirdieKings) {
      await getPrisma().squadMembership.create({ data: { leagueId: contest.leagueId, squadId: birdieKings.squadId, userId: viewerId, status: 'ACTIVE', joinedAt: new Date() } });
    }
    return { contest, viewerId, viewerHeaders };
  }

  const placesOf = (entries: ReadonlyArray<{ name: string; position: number | null }>) => entries.map((entry) => [entry.name, entry.position]);

  it('answers only the viewer\'s team\'s entries for My entries, each at its place on the whole board', async () => {
    const { contest, viewerId } = await threeEntries();

    const { board } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId, undefined, { mine: true });

    expect(placesOf(board.entries)).toEqual([['Birdie Kings', 2]]);
  });

  it('answers the whole board for My entries when the viewer has no entry on it, as the board shows with the filter left on', async () => {
    const { contest, viewerId } = await threeEntries(false);

    const { board } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId, undefined, { mine: true });

    expect(placesOf(board.entries)).toEqual([['Eagle Eye', 1], ['Birdie Kings', 2], ['Bogey Club', 3]]);
  });

  it('answers the entries whose entry or team name holds the search, ignoring case and outer spaces, at their places in board order', async () => {
    const { contest, viewerId } = await threeEntries();
    const service = serviceOn(getAppPrisma());

    expect(placesOf((await service.getLeaderboard(contest.id, viewerId, undefined, { search: '  bIRD ' })).board.entries)).toEqual([['Birdie Kings', 2]]);
    // Every team is named after its entry and "Squad", so a team name matches every entry.
    expect(placesOf((await service.getLeaderboard(contest.id, viewerId, undefined, { search: 'squad' })).board.entries)).toEqual([['Eagle Eye', 1], ['Birdie Kings', 2], ['Bogey Club', 3]]);
    expect(placesOf((await service.getLeaderboard(contest.id, viewerId, undefined, { search: 'EY' })).board.entries)).toEqual([['Eagle Eye', 1], ['Bogey Club', 3]]);
    expect((await service.getLeaderboard(contest.id, viewerId, undefined, { search: 'albatross' })).board.entries).toEqual([]);
    expect(placesOf((await service.getLeaderboard(contest.id, viewerId, undefined, { search: '   ' })).board.entries)).toHaveLength(3);
  });

  it('searches only within the viewer\'s entries when both are asked, answering none when none of theirs matches', async () => {
    const { contest, viewerId } = await threeEntries();
    const service = serviceOn(getAppPrisma());

    expect(placesOf((await service.getLeaderboard(contest.id, viewerId, undefined, { mine: true, search: 'b' })).board.entries)).toEqual([['Birdie Kings', 2]]);
    expect((await service.getLeaderboard(contest.id, viewerId, undefined, { mine: true, search: 'eagle' })).board.entries).toEqual([]);
  });

  it('narrows the stored board, leaving it whole for the next reader, and reads the viewer\'s team only for My entries', async () => {
    const { contest, viewerId } = await threeEntries();
    const service = serviceOn(getAppPrisma());
    await service.getLeaderboard(contest.id, viewerId);

    const { statements: searched } = await recordStatements(() => service.getLeaderboard(contest.id, viewerId, undefined, { search: 'eagle' }));
    const { result: mine, statements: mineStatements } = await recordStatements(() => service.getLeaderboard(contest.id, viewerId, undefined, { mine: true }));

    // The contest's row and the stored board; My entries also reads the viewer's team membership.
    expect(searched).toHaveLength(2);
    expect(mineStatements).toHaveLength(3);
    expect(statementsOn(mineStatements, StatementVerb.SELECT, 'squad_memberships')).toHaveLength(1);
    expect(placesOf(mine.board.entries)).toEqual([['Birdie Kings', 2]]);
    expect(placesOf((await service.getLeaderboard(contest.id, viewerId)).board.entries)).toHaveLength(3);
  });

  it('takes mine and search on the route and answers the narrowed board in the leaderboard contract, refusing a search past its length', async () => {
    const { contest, viewerHeaders } = await threeEntries();
    const read = (query: string) => getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}/leaderboard?${query}`, headers: viewerHeaders });

    const narrowed = await read('mine=true&search=kings');
    const tooLong = await read(`search=${'a'.repeat(101)}`);

    expect(narrowed.statusCode).toBe(200);
    expect(placesOf(okBody(narrowed, lineupLeaderboardSchema).entries)).toEqual([['Birdie Kings', 2]]);
    expect(tooLong.statusCode).toBe(400);
  });
});

describe('A kept board shows the names its teams and participants hold now (#3910)', () => {
  const board = (contestId: string, headers: Record<string, string>, query = '') =>
    getApp().inject({ method: 'GET', url: `/api/v1/contests/${contestId}/leaderboard${query}`, headers }).then((read) => okBody(read, lineupLeaderboardSchema));
  const squadNames = (read: { entries: readonly { name: string; squad: { name: string } }[] }) => read.entries.map((entry) => [entry.name, entry.squad.name]);

  /** A member of the contest's league who owns the team of `entry`. */
  async function teamOwner(leagueId: string, squadId: string) {
    const member = await createTestUser({ displayName: `Team Owner ${randomUUID().slice(0, 6)}` });
    await getPrisma().leagueMembership.create({ data: { leagueId, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() } });
    await getPrisma().squadMembership.create({ data: { leagueId, squadId, userId: member.user.id, status: 'ACTIVE', joinedAt: new Date() } });
    return member;
  }

  const renameTeam = (leagueId: string, squadId: string, headers: Record<string, string>, name: string) =>
    getApp().inject({ method: 'PATCH', url: `/api/v1/leagues/${leagueId}/squads/${squadId}`, headers, payload: { name } });
  const renameParticipant = async (participantId: string, name: string) => {
    const admin = await createTestUser({ isRootAdmin: true });
    return getApp().inject({ method: 'PATCH', url: `/api/v1/participants/${participantId}`, headers: admin.headers, payload: { name, note: 'The name the tour uses.' } });
  };

  async function liveBoard() {
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerHeaders, addEntry } = await golfContest([live]);
    const golfers = live.field.map((row) => expectDefined(row.id));
    const entry = await addEntry('Entry 1', [{ eventId: live.event.id, fieldRowIds: [expectDefined(golfers[0]), expectDefined(golfers[1])] }]);
    return { live, contest, viewerHeaders, entry, owner: await teamOwner(contest.leagueId, entry.squadId) };
  }

  it('shows a team\'s new name on the next board after its owner renames it, and a search finds it by the new name and not the old', async () => {
    const { contest, viewerHeaders, entry, owner } = await liveBoard();
    const before = await board(contest.id, viewerHeaders);
    const newName = `Renamed ${randomUUID().slice(0, 6)}`;

    const renamed = await renameTeam(contest.leagueId, entry.squadId, owner.headers, newName);
    const after = await board(contest.id, viewerHeaders);

    expect(renamed.statusCode).toBe(200);
    expect(squadNames(before)).not.toEqual([['Entry 1', newName]]);
    expect(squadNames(after)).toEqual([['Entry 1', newName]]);
    expect(squadNames(await board(contest.id, viewerHeaders, `?search=${encodeURIComponent(newName)}`))).toEqual([['Entry 1', newName]]);
    expect(await board(contest.id, viewerHeaders, `?search=${encodeURIComponent(expectDefined(before.entries[0]).squad.name)}`).then(squadNames)).toEqual([]);
  });

  it('shows a participant\'s corrected name in an opened row\'s picks once the correction\'s follow-up job has run', async () => {
    const { live, contest, viewerHeaders, entry } = await liveBoard();
    await board(contest.id, viewerHeaders);
    const participantId = expectDefined(live.field[0]).participant.id;

    const corrected = await renameParticipant(participantId, 'Corrected Golfer');
    // The correction's follow-up gives every event showing the golfer a new schedule version.
    await drainBackgroundJobs();
    const { picks } = await openedLineup(contest.id, entry.id, live.event.id, viewerHeaders);

    expect(corrected.statusCode).toBe(200);
    expect(picks.picks.find((pick) => pick.participantId === participantId)?.participantName).toBe('Corrected Golfer');
  });

  it('shows a finished contest\'s renamed team on the next board, and its corrected participant in a row opened next, though nothing it was scored from moved', async () => {
    const season = await fourMajors(ContestStatus.COMPLETED, true);
    const viewer = await createTestUser({ displayName: `Finished Viewer ${randomUUID().slice(0, 6)}` });
    const squadId = expectDefined(season.entries[0]).squadId;
    const owner = await teamOwner(season.contest.leagueId, squadId);
    await getPrisma().leagueMembership.create({ data: { leagueId: season.contest.leagueId, userId: viewer.user.id, role: 'MEMBER', status: 'ACTIVE', joinedAt: new Date() } });
    const shown = expectDefined(season.majors[3]);
    const before = await board(season.contest.id, viewer.headers);
    const participantId = expectDefined(shown.field[0]).participant.id;

    const renamed = await renameTeam(season.contest.leagueId, squadId, owner.headers, 'Champions Renamed');
    const afterRename = await board(season.contest.id, viewer.headers);
    const corrected = await renameParticipant(participantId, 'Corrected Champion');
    await drainBackgroundJobs();
    const { picks } = await openedLineup(season.contest.id, expectDefined(season.entries[0]).id, shown.event.id, viewer.headers);

    expect([renamed.statusCode, corrected.statusCode]).toEqual([200, 200]);
    expect(before.sportEventId).toBe(shown.event.id);
    expect(squadNames(afterRename)[0]).toEqual(['Entry 1', 'Champions Renamed']);
    expect(picks.picks.map((pick) => pick.participantName)).toContain('Corrected Champion');
  });
});

describe('Roster settlement freezes the last live board (#1435)', () => {
  it('freezes the same entries, totals and places, a shared T1 included, that the live board showed just before the event ended, and nothing for a cancelled event\'s slot', async () => {
    const cancelled = await createEvent('Masters', 200, SportEventStatus.CANCELLED);
    // Golfers 1 to 4 finish the live major at -5, -3, -2 and level par; two count per entry.
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerId, viewerHeaders, addEntry } = await golfContest([cancelled, live]);
    const golfer = (event: typeof live, index: number) => expectDefined(event.field[index]).id;
    const cancelledPicks = { eventId: cancelled.event.id, fieldRowIds: [golfer(cancelled, 0), golfer(cancelled, 1)] };
    // -5 + 0 and -3 - 2 are level at -5, so the two share first.
    const first = await addEntry('First Pair', [cancelledPicks, { eventId: live.event.id, fieldRowIds: [golfer(live, 0), golfer(live, 3)] }]);
    const second = await addEntry('Second Pair', [cancelledPicks, { eventId: live.event.id, fieldRowIds: [golfer(live, 1), golfer(live, 2)] }]);

    const { board } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId, live.event.id);
    const liveTotals = board.entries.map((entry) => [entry.id, scoreOfText(entry.totalText), entry.displayPosition]);
    const liveEvent = [];
    for (const { id } of board.entries) {
      const { slotResult } = await openedLineup(contest.id, id, live.event.id, viewerHeaders);
      liveEvent.push([id, scoreOfText(slotResult?.totalText), slotResult?.displayPosition]);
    }
    expect(liveTotals.map(([entryId, , place]) => [entryId, place])).toEqual([[first.id, 'T1'], [second.id, 'T1']]);

    const prisma = getPrisma();
    await prisma.sportEvent.update({ where: { id: live.event.id }, data: { status: SportEventStatus.COMPLETED } });
    const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
    // The cancelled major's slot was called off, then the live one's completes (18.A).
    await finishSlotsAndSettle(settlement, cancelled.event.id, { settleAt: new Date(), toStatus: SeasonSlotStatus.CANCELLED });
    await finishSlotsAndSettle(settlement, live.event.id, { settleAt: new Date() });

    const byPlace = { orderBy: [{ position: 'asc' as const }, { contestEntryId: 'asc' as const }] };
    const frozenTotals = await prisma.contestEntryStanding.findMany({ where: { contestId: contest.id }, ...byPlace });
    // Its standings freeze on its one entry slot (18.A), from the live major, the one counted.
    const frozenEvent = await prisma.contestEntrySlotStanding.findMany({ where: { contestId: contest.id }, ...byPlace });
    const sameOrder = <Row extends readonly unknown[]>(rows: Row[]) => [...rows].sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    expect(sameOrder(frozenTotals.map((row) => [row.contestEntryId, row.totalScore, row.displayPosition]))).toEqual(sameOrder(liveTotals));
    expect(sameOrder(frozenEvent.map((row) => [row.contestEntryId, row.totalScore, row.displayPosition]))).toEqual(sameOrder(liveEvent));
    // The cancelled major counts for nothing: the contest's one set of frozen standings is the live one's.
    expect(await prisma.contestEntrySlotStanding.count({ where: { contestId: contest.id } })).toBe(2);
    expect((await prisma.contest.findUniqueOrThrow({ where: { id: contest.id } })).status).toBe(ContestStatus.COMPLETED);
  });
});

describe('Contest leaderboards kept by the cache (#3114)', () => {
  /** The golfer on this field row now stands at `scoreToPar`, as a root admin's score save writes it. */
  async function setScore(fieldRowId: string, scoreToPar: number) {
    // A correction of the golfer's first round, the second being level: the save works out the standing
    // and gives the event a new results version (#3113).
    const { sportEventId } = await getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: fieldRowId }, select: { sportEventId: true } });
    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }).updateRoundScore(sportEventId, 1, fieldRowId, { strokes: 72 + scoreToPar, scoreToPar }, ADMIN_SOURCE);
  }

  async function liveContest() {
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerId, viewerHeaders, addEntry } = await golfContest([live]);
    const golfers = live.field.map((row) => expectDefined(row.id));
    const entry = await addEntry('Entry 1', [{ eventId: live.event.id, fieldRowIds: [expectDefined(golfers[0]), expectDefined(golfers[1])] }]);
    return { live, contest, viewerId, viewerHeaders, golfers, entry, addEntry };
  }

  const totals = (read: { board: { entries: readonly { name: string; totalText: string | null }[] } }) => read.board.entries.map((entry) => [entry.name, scoreOfText(entry.totalText)]);

  /** What the cache keeps of a read: the board and its tag. Its check-again times are the request's own (#4095). */
  const keptOf = ({ board, etag }: Awaited<ReturnType<ContestService['getLeaderboard']>>) => ({ board, etag });

  /** Reads the board on `service` until `done` holds of it: a late board's new one is computed behind the read that found it late. */
  async function readUntil(service: ReturnType<typeof serviceOn>, contestId: string, viewerId: string, done: (read: Awaited<ReturnType<ContestService['getLeaderboard']>>) => boolean) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const read = await service.getLeaderboard(contestId, viewerId);
      if (done(read)) return read;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The new board never landed');
  }

  it('answers a second read on the same task from the board it keeps, after the access check and the key read alone, reading no entries, picks or field', async () => {
    const { contest, viewerId } = await liveContest();
    const service = serviceOn(getAppPrisma());
    const first = await service.getLeaderboard(contest.id, viewerId);

    const { result, statements } = await recordStatements(() => service.getLeaderboard(contest.id, viewerId));

    expect(keptOf(result)).toEqual(keptOf(first));
    expect(totals(result)).toEqual([['Entry 1', -8]]);
    for (const table of ['contest_entry_picks', 'sport_event_participants', 'contest_configurations', 'sport_event_rounds']) {
      expect(statementsOn(statements, StatementVerb.SELECT, table)).toEqual([]);
    }
    // The contest's own row (its league, for the access check) and the key read (one joined
    // statement, #3114): pinned, however many entries, picks, golfers and covered slots.
    expect(statements.map(statementTarget)).toEqual(['SELECT contests', 'SELECT contests']);
  });

  it('gives two tasks the same tag for the same board, each computing it once from its own reads, since nothing is kept in the database', async () => {
    const { contest, viewerId } = await liveContest();

    const { result: [first, second], statements } = await recordStatements(async () => [
      await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId),
      await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId),
    ]);

    expect(keptOf(second)).toEqual(keptOf(first));
    expect(pickReadsOf(statements)).toHaveLength(2);
    expect(statements.filter((statement) => !statement.sql.startsWith('SELECT')).map((statement) => statement.sql.split(' ')[0])).toEqual([]);
  });

  it('answers the first read after a score save with the kept board at once, and the board with the new score once its computation behind that read lands', async () => {
    const { contest, viewerId, golfers } = await liveContest();
    const service = serviceOn(getAppPrisma());
    const before = await service.getLeaderboard(contest.id, viewerId);

    await setScore(expectDefined(golfers[0]), -9);
    const late = await service.getLeaderboard(contest.id, viewerId);
    const landed = await readUntil(service, contest.id, viewerId, (read) => read.etag !== before.etag);

    // Only the event's results moved: the prior board answers, under its own tag, while the new one computes.
    expect(keptOf(late)).toEqual(keptOf(before));
    // -9 and -3 now count.
    expect(totals(landed)).toEqual([['Entry 1', -12]]);
  });

  it('waits for the new board when the contest\'s entries change, never answering the kept board, which no longer lists every entry', async () => {
    const { live, contest, viewerId, golfers, addEntry } = await liveContest();
    const service = serviceOn(getAppPrisma());
    await service.getLeaderboard(contest.id, viewerId);

    await addEntry('Entry 2', [{ eventId: live.event.id, fieldRowIds: [expectDefined(golfers[2]), expectDefined(golfers[3])] }]);
    const read = await service.getLeaderboard(contest.id, viewerId);

    expect(totals(read)).toEqual([['Entry 1', -8], ['Entry 2', -2]]);
  });

  it('waits for the new board when the contest itself changed, such as going Final, rather than answering the live one', async () => {
    const { contest, viewerId } = await liveContest();
    const service = serviceOn(getAppPrisma());
    const live = await service.getLeaderboard(contest.id, viewerId);

    // Set-up: the contest's row moves, as any write to it moves its updatedAt.
    await getPrisma().contest.update({ where: { id: contest.id }, data: { name: `${contest.name} renamed` } });
    const read = await service.getLeaderboard(contest.id, viewerId);

    expect(read.etag).not.toBe(live.etag);
  });

  describe('ETag and 304 by the kept board (#1436, #3114)', () => {
    const poll = (contestId: string, headers: Record<string, string>) =>
      getApp().inject({ method: 'GET', url: `/api/v1/contests/${contestId}/leaderboard`, headers });

    it('answers a poll holding the current board with 304 and no body, after the access check and the key read, reading no entries', async () => {
      const { contest, viewerHeaders } = await liveContest();
      const first = await poll(contest.id, viewerHeaders);
      const etag = String(first.headers.etag);

      const { result: second, statements } = await recordStatements(() => poll(contest.id, { ...viewerHeaders, 'if-none-match': etag }));

      expect(first.statusCode).toBe(200);
      expect(etag).toMatch(/^"lb-[\w-]+"$/);
      expect([second.statusCode, second.body, second.headers.etag]).toEqual([304, '', etag]);
      expect(second.headers['cache-control']).toBe(first.headers['cache-control']);
      expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entry_picks')).toEqual([]);
    });

    it('sends the board again with a new tag once the board with newer scores has landed', async () => {
      const { contest, viewerHeaders, golfers } = await liveContest();
      const etag = String((await poll(contest.id, viewerHeaders)).headers.etag);

      await setScore(expectDefined(golfers[0]), -9);
      let after = await poll(contest.id, { ...viewerHeaders, 'if-none-match': etag });
      for (let attempt = 0; attempt < 100 && after.statusCode === 304; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        after = await poll(contest.id, { ...viewerHeaders, 'if-none-match': etag });
      }

      expect(after.statusCode).toBe(200);
      expect(after.headers.etag).not.toBe(etag);
      expect((after.json<{ entries: { totalText: string | null }[] }>()).entries.map((entry) => scoreOfText(entry.totalText))).toEqual([-12]);
    });

    it('sends the board again with a new tag, and the newly revealed picks in an opened row, once the next event locks, never a 304 for the old board', async () => {
      const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
      // The next event starts six minutes from now and locks five minutes before (#3706), so the
      // stored board is good only until a minute from now.
      const next = await createEvent('Next', -6 / (24 * 60), SportEventStatus.SCHEDULED, [-1, -4, 0, 0]);
      const { contest, viewerHeaders, addEntry } = await golfContest([live, next]);
      const pickOf = (event: typeof live, index: number) => expectDefined(event.field[index]?.id);
      const entry = await addEntry('Entry 1', [
        { eventId: live.event.id, fieldRowIds: [pickOf(live, 0), pickOf(live, 1)] },
        { eventId: next.event.id, fieldRowIds: [pickOf(next, 0), pickOf(next, 1)] },
      ]);
      const before = await poll(contest.id, viewerHeaders);
      const etag = String(before.headers.etag);

      // Only the clock moves, past the next event's lock but not its start: no write tells the rebuilds of it.
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });
      try {
        jest.setSystemTime(Date.now() + 2 * 60 * 1000);
        const after = await poll(contest.id, { ...viewerHeaders, 'if-none-match': etag });

        expect(before.json<{ sportEventId: string }>().sportEventId).toBe(live.event.id);
        expect(after.statusCode).toBe(200);
        expect(after.headers.etag).not.toBe(etag);
        const shown = after.json<{ sportEventId: string }>();
        expect(shown.sportEventId).toBe(next.event.id);
        const { picks } = await openedLineup(contest.id, entry.id, next.event.id, viewerHeaders);
        expect(picks.picks.map((pick) => pick.sportEventParticipantId).sort()).toEqual([pickOf(next, 0), pickOf(next, 1)].sort());
        // The events a page switches between move with the picks (#4095).
        expect([before, after].map(eventsShown)).toEqual([
          [[live.event.id, SportEventStatus.IN_PROGRESS, true], [next.event.id, SportEventStatus.SCHEDULED, false]],
          [[live.event.id, SportEventStatus.IN_PROGRESS, true], [next.event.id, SportEventStatus.SCHEDULED, true]],
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      { from: [SportEventStatus.IN_PROGRESS], to: SportEventStatus.COMPLETED },
      { from: [SportEventStatus.IN_PROGRESS], to: SportEventStatus.CANCELLED },
    ])('sends the board again, naming the event $to, once a write moves that event\'s status', async (move) => {
      const { live, contest, viewerHeaders } = await liveAndNext(60);
      const before = await poll(contest.id, viewerHeaders);
      const etag = String(before.headers.etag);

      await asWriteRoute(() => new PrismaSportEventRepository(getAppPrisma()).moveStatus([live.event.id], move));
      let after = await poll(contest.id, { ...viewerHeaders, 'if-none-match': etag });
      for (let attempt = 0; attempt < 100 && after.statusCode === 304; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        after = await poll(contest.id, { ...viewerHeaders, 'if-none-match': etag });
      }

      expect(eventsShown(before).at(0)).toEqual([live.event.id, SportEventStatus.IN_PROGRESS, true]);
      expect(after.headers.etag).not.toBe(etag);
      expect(eventsShown(after).at(0)).toEqual([live.event.id, move.to, true]);
    });

    /** Each event the board lists: its id, status and whether its picks are revealed. */
    function eventsShown(read: Awaited<ReturnType<typeof poll>>) {
      return lineupLeaderboardSchema.parse(read.json()).events.map((event) => [event.sportEventId, event.status, event.isRevealed]);
    }

    /** A live major and the next, starting `startsInMinutes` from now, with one entry picking in both. */
    async function liveAndNext(startsInMinutes: number) {
      const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
      const next = await createEvent('Next', -startsInMinutes / (24 * 60), SportEventStatus.SCHEDULED);
      const { contest, viewerHeaders, addEntry } = await golfContest([live, next]);
      const pickOf = (event: typeof live, index: number) => expectDefined(event.field[index]?.id);
      await addEntry('Entry 1', [
        { eventId: live.event.id, fieldRowIds: [pickOf(live, 0), pickOf(live, 1)] },
        { eventId: next.event.id, fieldRowIds: [pickOf(next, 0), pickOf(next, 1)] },
      ]);
      return { live, next, contest, viewerHeaders };
    }

    /** The next major's start moved to `startsInMinutes` from now, as the events sync writes a moved start: the slot's dates, then their derivation. */
    async function moveStart(sportEventId: string, startsInMinutes: number) {
      const startsAt = new Date(Date.now() + startsInMinutes * 60 * 1000);
      const { sportLeagueSeasonCompetitionSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: sportLeagueSeasonCompetitionSlotId }, data: { startsAt, endsAt: new Date(startsAt.getTime() + 3 * DAY) } });
      await getPrisma().sportEvent.update({ where: { id: sportEventId }, data: { startDate: startsAt } });
      // The slot's move and the event's start move, each as its writer reports it: a start that moves
      // after its lock has passed moves no lock, and only the start move gives a new schedule version.
      await integrationEventDerivations().afterWrite([sportEventId], [EventWrite.SLOTS_RESCHEDULED, EventWrite.EVENT_START_MOVED]);
    }

    /** The poll after only the clock moved two minutes on. */
    async function pollTwoMinutesOn(contestId: string, headers: Record<string, string>) {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });
      try {
        jest.setSystemTime(Date.now() + 2 * 60 * 1000);
        return await poll(contestId, headers);
      } finally {
        jest.useRealTimers();
      }
    }

    it('waits for a new board once the next major\'s start moves earlier than the kept board\'s reveal moment, and shows its picks when its lock passes, never a 304 for the board kept before the move', async () => {
      const { next, contest, viewerHeaders } = await liveAndNext(2 * 24 * 60);
      const etag = String((await poll(contest.id, viewerHeaders)).headers.etag);

      await moveStart(next.event.id, 1);
      const after = await pollTwoMinutesOn(contest.id, { ...viewerHeaders, 'if-none-match': etag });

      expect(after.statusCode).toBe(200);
      expect(after.headers.etag).not.toBe(etag);
      expect(after.json<{ sportEventId: string }>().sportEventId).toBe(next.event.id);
    });

    it('keeps hiding the next major\'s picks once its start moves later, the new board good until the new lock, answering 304 for it past the old one (#3706)', async () => {
      // Six minutes from its start, so its lock (five minutes before) is a minute from now.
      const { live, next, contest, viewerHeaders } = await liveAndNext(6);
      const etag = String((await poll(contest.id, viewerHeaders)).headers.etag);

      await moveStart(next.event.id, 2 * 24 * 60);
      const moved = await poll(contest.id, { ...viewerHeaders, 'if-none-match': etag });
      const movedEtag = String(moved.headers.etag);
      const later = await pollTwoMinutesOn(contest.id, { ...viewerHeaders, 'if-none-match': movedEtag });

      expect(moved.statusCode).toBe(200);
      expect(movedEtag).not.toBe(etag);
      expect(moved.json<{ sportEventId: string }>().sportEventId).toBe(live.event.id);
      expect([later.statusCode, later.headers.etag]).toEqual([304, movedEtag]);
    });

    it('waits for a new board once a root admin sets a covered slot\'s lock, reading the entries again rather than answering the board kept before it', async () => {
      const { next, contest, viewerHeaders } = await liveAndNext(2 * 24 * 60);
      const admin = await createTestUser({ displayName: 'Lock Admin', isRootAdmin: true });
      const etag = String((await poll(contest.id, viewerHeaders)).headers.etag);
      const { sportLeagueSeasonCompetitionSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: next.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });

      const set = await getApp().inject({
        method: 'PUT',
        url: `/api/v1/events/${next.event.id}/slots/${sportLeagueSeasonCompetitionSlotId}/lock`,
        headers: admin.headers,
        payload: { locksAt: new Date(Date.now() + DAY).toISOString() },
      });
      const { result: after, statements } = await recordStatements(() => poll(contest.id, { ...viewerHeaders, 'if-none-match': etag }));

      expect(set.statusCode).toBe(200);
      expect(after.statusCode).toBe(200);
      expect(after.headers.etag).not.toBe(etag);
      expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entry_picks')).not.toEqual([]);
    });

    it('reveals the next event at a root admin\'s hand-set lock, with a new tag, when its start moved earlier under that lock and wrote no lock (#3706)', async () => {
      const prisma = getPrisma();
      const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
      const next = await createEvent('Next', -30 / (24 * 60), SportEventStatus.SCHEDULED, [-1, -4, 0, 0]);
      const { contest, viewerHeaders, addEntry } = await golfContest([live, next]);
      const pickOf = (event: typeof live, index: number) => expectDefined(event.field[index]?.id);
      await addEntry('Entry 1', [
        { eventId: live.event.id, fieldRowIds: [pickOf(live, 0), pickOf(live, 1)] },
        { eventId: next.event.id, fieldRowIds: [pickOf(next, 0), pickOf(next, 1)] },
      ]);
      // A root admin locks the next event a minute from now (#3080), well ahead of its start.
      const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: next.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      const admin = await createTestUser({ isRootAdmin: true });
      const handLock = new Date(Date.now() + 60 * 1000);
      const set = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${next.event.id}/slots/${seasonSlotId}/lock`, headers: admin.headers, payload: { locksAt: handLock.toISOString() } });
      expect(set.statusCode).toBe(200);
      // Its start then moves earlier, still after the hand-set lock: the lock writer keeps the root admin's lock, so no lock moves.
      await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { startsAt: new Date(Date.now() + 10 * 60 * 1000) } });
      await refreshEventLockRows(prisma, [next.event.id], new Date());
      expect((await eventLocksAt(prisma, next.event.id)).getTime()).toBe(handLock.getTime());
      const before = await poll(contest.id, viewerHeaders);
      const etag = String(before.headers.etag);

      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });
      try {
        jest.setSystemTime(handLock.getTime() + 60 * 1000);
        const after = await poll(contest.id, { ...viewerHeaders, 'if-none-match': etag });

        expect(before.json<{ sportEventId: string }>().sportEventId).toBe(live.event.id);
        expect(after.statusCode).toBe(200);
        expect(after.headers.etag).not.toBe(etag);
        expect(after.json<{ sportEventId: string }>().sportEventId).toBe(next.event.id);
      } finally {
        jest.useRealTimers();
      }
    });

    it('refuses a reader outside the league even with the board\'s tag, never answering 304', async () => {
      const { contest, viewerHeaders } = await liveContest();
      const etag = String((await poll(contest.id, viewerHeaders)).headers.etag);
      const outsider = await createTestUser({ displayName: 'Outsider' });

      const refused = await poll(contest.id, { ...outsider.headers, 'if-none-match': etag });

      expect(refused.statusCode).toBe(403);
    });
  });
});

describe('A live contest\'s board reveals an event\'s picks at its lock, not its start (#3074)', () => {
  it('answers the board, and every entry\'s picks in its opened row, once the covered slot\'s lock has passed while its first start is still ahead', async () => {
    // A golfer tees off in two minutes; the league's profile locks five minutes before a timed
    // start, so the lock passed three minutes ago and the contest is live.
    const upcoming = await createEvent('Open', -2 / (24 * 60), SportEventStatus.SCHEDULED);
    const { contest, viewerHeaders, addEntry } = await golfContest([upcoming]);
    const golfers = upcoming.field.map((row) => expectDefined(row.id));
    await addEntry('Eagle Eye', [{ eventId: upcoming.event.id, fieldRowIds: [expectDefined(golfers[0]), expectDefined(golfers[1])] }]);
    await addEntry('Bogey Club', [{ eventId: upcoming.event.id, fieldRowIds: [expectDefined(golfers[2]), expectDefined(golfers[3])] }]);
    expect((await eventLocksAt(getPrisma(), upcoming.event.id)).getTime()).toBeLessThan(Date.now());
    expect(expectDefined(upcoming.event.startDate).getTime()).toBeGreaterThan(Date.now());

    const read = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}/leaderboard`, headers: viewerHeaders });

    expect([read.statusCode, read.statusCode === 200 ? null : read.json<{ error: { code: string } }>().error.code]).toEqual([200, null]);
    const board = okBody(read, lineupLeaderboardSchema);
    expect(board.sportEventId).toBe(upcoming.event.id);
    const pickCounts = new Map<string, number>();
    for (const entry of board.entries) pickCounts.set(entry.name, (await openedLineup(contest.id, entry.id, upcoming.event.id, viewerHeaders)).picks.picks.length);
    expect(pickCounts).toEqual(new Map([['Bogey Club', 2], ['Eagle Eye', 2]]));
  });
});

describe('A kept board is computed again after a name it shows changes (#3914)', () => {
  const read = (contestId: string, headers: Record<string, string>, etag?: string) =>
    getApp().inject({ method: 'GET', url: `/api/v1/contests/${contestId}/leaderboard`, headers: { ...headers, ...(etag !== undefined && { 'if-none-match': etag }) } });

  async function heldBoard() {
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerHeaders, addEntry } = await golfContest([live]);
    const golfers = live.field.map((row) => expectDefined(row.id));
    await addEntry('Entry 1', [{ eventId: live.event.id, fieldRowIds: [expectDefined(golfers[0]), expectDefined(golfers[1])] }]);
    const first = await read(contest.id, viewerHeaders);
    const etag = expectDefined(first.headers.etag);
    // Nothing moved: the reader holds the board, so it is answered 304.
    expect((await read(contest.id, viewerHeaders, etag)).statusCode).toBe(304);
    return { live, contest, viewerHeaders, etag, admin: await createTestUser({ isRootAdmin: true }) };
  }

  it('answers a new board, not a 304, after a root admin renames the sport league whose name words its weeks', async () => {
    const { live, contest, viewerHeaders, etag, admin } = await heldBoard();
    const { sportLeagueId } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: live.event.id }, select: { sportLeagueId: true } });

    const renamed = await getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${sportLeagueId}`, headers: admin.headers, payload: { name: `Renamed Tour ${randomUUID().slice(0, 6)}` } });
    const after = await read(contest.id, viewerHeaders, etag);

    expect(renamed.statusCode).toBe(200);
    expect(after.statusCode).toBe(200);
    expect(after.headers.etag).not.toBe(etag);
  });

  it('answers a new board, not a 304, after a root admin renames its event, and moves the event\'s schedule version by one and its results version not at all', async () => {
    const { live, contest, viewerHeaders, etag, admin } = await heldBoard();
    const versions = () => getPrisma().sportEvent.findUniqueOrThrow({ where: { id: live.event.id }, select: { scheduleVersion: true, resultsVersion: true } });
    const before = await versions();

    const renamed = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${live.event.id}`, headers: admin.headers, payload: { name: `Renamed Open ${randomUUID().slice(0, 6)}`, note: 'The tour renamed it.' } });
    const after = await read(contest.id, viewerHeaders, etag);

    expect(renamed.statusCode).toBe(200);
    expect(after.statusCode).toBe(200);
    expect(after.headers.etag).not.toBe(etag);
    expect(await versions()).toEqual({ scheduleVersion: before.scheduleVersion + 1, resultsVersion: before.resultsVersion });
  });

  it('moves the event\'s results version and not its schedule version when a root admin corrects a golfer\'s round score, so a score is never read as a structural change', async () => {
    const { live, admin } = await heldBoard();
    const versions = () => getPrisma().sportEvent.findUniqueOrThrow({ where: { id: live.event.id }, select: { scheduleVersion: true, resultsVersion: true } });
    const before = await versions();
    const golfer = expectDefined(live.field[0]).id;

    const scored = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${live.event.id}/rounds/1/golf-scores/${golfer}`, headers: admin.headers, payload: { strokes: 66, scoreToPar: -6, note: 'The card was signed for 66.' } });
    const after = await versions();

    expect(scored.statusCode).toBe(200);
    expect(after.scheduleVersion).toBe(before.scheduleVersion);
    expect(after.resultsVersion).toBeGreaterThan(before.resultsVersion);
  });
});
