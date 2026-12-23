import { TEST_DATA_SOURCE } from '../../support/fed-facts';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { ContestStatus, SeasonSlotStatus, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaContestLeaderboardSnapshotRepository, PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { createContestService, createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { LEADERBOARD_BOARD_FORMAT } from '../../../packages/core-api/src/modules/contests/leaderboard-snapshots';
import {
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  getApp,
  getAppPrisma,
  getPrisma,
  holdingBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  withBackgroundJobsFailing,
  integrationSettlementWiring,
  integrationSyncFindings, integrationAdapters, integrationTiers,
  integrationEventFieldCache, integrationBackgroundJobs,
  viaRootAdminWriteRoute,
  viaScoreSyncUnit,
} from '../helpers';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { recordStatements, statementCounts, statementParams, statementsOn, statementTarget, StatementVerb, type RecordedStatement } from '../statement-log';
import { freshEventEdition } from '../../support/event-edition';
import { linkTestSlot } from '../../support/test-slots';
import { expectDefined } from '../../support/expect-defined';
import { participantLeagueId } from '../../support/participant-league';
import { testDomainEvents } from '../../support/domain-events';
import { sportRowKeys } from '../../support/sport-rows';
import { contestOnEvents, contestTemplateId, entrySlotsCreate, standingSlotOfEventRow } from '../../support/contest-rows';
import { finishSlotsAndSettle } from '../finish-slots';
import { newScoringConfigurationId, scoreContestByCorrectPick } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { createEventRounds, createSlottedEvent } from '../../support/slotted-events';
import { createStrokePlayResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { recordingDerivations } from '../../support/event-derivations';
import { rowLocksOver } from '../../support/lock-code';
import { boardsStoredByAnEarlierDeploy } from '../../support/unreachable-states';
import { type SettledPlace, writeSettledSlotStandings, writeSettledStandings } from '../../support/settled-standings';
import { okBody } from '../list-route-seeds';
import { eventLocksAt, refreshEventLockRows } from '../../support/lock-rows';
import { ContestLeaderboardResponseSchema } from '@poolmaster/shared/dto';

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
    const participant = await prisma.participant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Golfer ${golfer} ${randomUUID().slice(0, 6)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
    });
    field.push(await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id }, include: { participant: { select: { id: true } } } }));
  }
  if (scoresToPar) {
    // Entered as a root admin's round upload is, which works out each golfer's standing: the
    // first round carries the event's score to par, the second is level. The event keeps the
    // status the test gives it, so the upload derives nothing (#3111).
    const scores = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), recordingDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });
    for (const roundNumber of [1, 2]) {
      await scores.applyRoundScores(event.id, roundNumber, field.flatMap((row, index) => {
        const scoreToPar = scoresToPar.at(index);
        if (scoreToPar === undefined) return [];
        const toPar = roundNumber === 1 ? scoreToPar : 0;
        return [{ participantId: row.participant.id, strokes: 72 + toPar, scoreToPar: toPar, status: 'FINISHED' as const }];
      }));
    }
    // The upload queues the event's board rebuild; it runs now, before any contest is on the event.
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
  const slotPlaces = new Map<string, SettledPlace[]>();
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
    await prisma.contestEntryPick.createMany({
      data: majors.flatMap(({ field }) => field.map((row) => ({
        entryId: entry.id,
        sportEventParticipantId: row.id,
        pickedAt: new Date(),
      }))),
    });
    // Entry 1 settles first in every major, entry 3 last.
    // The frozen standings at set places are this read test's input; settlement's ranking is tested in contest-settlement.
    for (const { event } of settledMajors) {
      const slotId = await standingSlotOfEventRow(prisma, contest.id, event.id);
      slotPlaces.set(slotId, [...(slotPlaces.get(slotId) ?? []), { contestEntryId: entry.id, position: number, scoredPickCount: 2, asOf: settledAt, settledAt, totalScore: number - 4 }]);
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

function serviceOn(prisma: PrismaClient) {
  return createContestService(integrationAdapters(prisma), getApp().log, { fieldCache: integrationEventFieldCache, leaderboardRebuildJobs: integrationBackgroundJobs(prisma).queue, planEntitlements: integrationPlanEntitlements(prisma), tiers: integrationTiers() });
}

describe('ContestService.getLeaderboard reads (#1162)', () => {
  it('reads the entries once and only the major under way\'s picks, not every pick once per major', async () => {
    const season = await fourMajors(ContestStatus.ACTIVE, false);
    const { result: { board: leaderboard }, statements } = await recordStatements(() => serviceOn(getAppPrisma()).getLeaderboard(season.contest.id, season.viewerId));

    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).toHaveLength(1);
    expect(pickReadsOf(statements, majorIds(season))).toEqual([[season.majors[3]?.event.id]]);
    // The settled majors answer from their frozen standings; the live one lists every entry unscored.
    const first = leaderboard.entries.find((entry) => entry.entryId === season.entries[0]?.id);
    expect(first?.events.map((event) => [event.sportEventId, event.position, event.totalScore])).toEqual([
      [season.majors[0]?.event.id, 1, -3],
      [season.majors[1]?.event.id, 1, -3],
      [season.majors[2]?.event.id, 1, -3],
      [season.majors[3]?.event.id, null, null],
    ]);
    expect(leaderboard.entries.map((entry) => [entry.entryName, entry.totalScore, entry.position])).toEqual([
      ['Entry 1', -9, 1],
      ['Entry 2', -6, 2],
      ['Entry 3', -3, 3],
    ]);
    expect(first?.picks).toHaveLength(PICKS_PER_EVENT);
  });

  it('computes a golf board in a fixed set of statements, one of them the live major\'s called-off rounds (#3359)', async () => {
    const season = await fourMajors(ContestStatus.ACTIVE, false);

    const { statements } = await recordStatements(() => serviceOn(getAppPrisma()).getLeaderboard(season.contest.id, season.viewerId));

    // The rounds are read once, for the live major's called-off rounds (#3359), the one statement
    // scoring adds for a FIELD event: the event reads count an event's Round rows inside their own
    // joined statement (#2008, #3290). A settled major answers from its frozen standings and reads none.
    expect(statementCounts(statements).filter(([shape]) => shape.startsWith('SELECT sport_event_round'))).toEqual([
      ['SELECT sport_event_round_match_sides', 1],
      ['SELECT sport_event_round_matches', 1],
      ['SELECT sport_event_rounds', 1],
    ]);
  });

  it('answers a COMPLETED contest from its frozen totals, reading the picks of the shown major alone', async () => {
    const season = await fourMajors(ContestStatus.COMPLETED, true);

    const { result: { board: leaderboard }, statements } = await recordStatements(
      () => serviceOn(getAppPrisma()).getLeaderboard(season.contest.id, season.viewerId, season.majors[1]?.event.id),
    );

    expect(pickReadsOf(statements, majorIds(season))).toEqual([[season.majors[1]?.event.id]]);
    expect(leaderboard.sportEventId).toBe(season.majors[1]?.event.id);
    expect(leaderboard.entries.map((entry) => [entry.entryName, entry.totalScore, entry.position])).toEqual([
      ['Entry 1', -12, 1],
      ['Entry 2', -8, 2],
      ['Entry 3', -4, 3],
    ]);
  });

  it('answers a second viewer on another API task from the stored snapshot, reading no entries or picks again', async () => {
    const season = await fourMajors(ContestStatus.ACTIVE, false);

    // Two services, as two API tasks each build their own: the snapshot is shared in the database (#1435).
    const { result: [first, second], statements } = await recordStatements(async () => [
      await serviceOn(getAppPrisma()).getLeaderboard(season.contest.id, season.viewerId),
      await serviceOn(getAppPrisma()).getLeaderboard(season.contest.id, season.viewerId),
    ]);

    expect(second).toEqual(first);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).toHaveLength(1);
    expect(pickReadsOf(statements)).toHaveLength(1);
  });

  it('computes the live standings email\'s board afresh even when a viewer\'s board is stored, so an email never reports older scores', async () => {
    const season = await fourMajors(ContestStatus.ACTIVE, false);
    const service = serviceOn(getAppPrisma());

    const contest = expectDefined(await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findById(season.contest.id));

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
    const { contest, viewerId, addEntry, freeze } = await golfContest([settled, live]);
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
    expect(leaderboard.entries.map((entry) => [entry.entryName, entry.totalScore, entry.position, entry.displayPosition])).toEqual([
      ['Entry 3', -8, 1, '1'],
      ['Entry 1', -5, 2, 'T2'],
      ['Entry 2', -5, 2, 'T2'],
    ]);
    const eventsOf = (entryId: string) => expectDefined(leaderboard.entries.find((entry) => entry.entryId === entryId)).events
      .map((event) => [event.sportEventId, event.position, event.totalScore]);
    expect(eventsOf(one.id)).toEqual([[settled.event.id, 1, -3], [live.event.id, 3, -2]]);
    expect(eventsOf(two.id)).toEqual([[settled.event.id, 2, -2], [live.event.id, 2, -3]]);
    expect(eventsOf(three.id)).toEqual([[settled.event.id, 3, -1], [live.event.id, 1, -7]]);
  });

  it('adds no entry that skipped a cancelled major to its board, since a cancelled major scores nobody, missed or played', async () => {
    const cancelled = await createEvent('Masters', 200, SportEventStatus.CANCELLED);
    const later = await createEvent('Open', -30, SportEventStatus.SCHEDULED);
    const { contest, viewerId, addEntry } = await golfContest([cancelled, later]);
    const played = await addEntry('Played It', [{ eventId: cancelled.event.id, fieldRowIds: [expectDefined(cancelled.field[0]).id, expectDefined(cancelled.field[1]).id] }]);
    await addEntry('Skipped It', []);

    const { board: leaderboard } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId, cancelled.event.id);

    expect(leaderboard.sportEventId).toBe(cancelled.event.id);
    expect(leaderboard.entries.map((entry) => [entry.entryId, entry.totalScore])).toEqual([[played.id, null]]);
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
    expect(leaderboard.entries.map((entry) => [entry.entryId, entry.totalScore, entry.events.map((event) => event.sportEventId)])).toEqual([
      [both.id, -8, [live.event.id]],
      // A roster entry's one row enters it for every major (#2016): with no picks in the live one it scores nothing.
      [onlyCancelled.id, null, [live.event.id]],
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

  const placesOf = (entries: ReadonlyArray<{ entryName: string; position: number | null }>) => entries.map((entry) => [entry.entryName, entry.position]);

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
    expect(placesOf(okBody(narrowed, ContestLeaderboardResponseSchema).entries)).toEqual([['Birdie Kings', 2]]);
    expect(tooLong.statusCode).toBe(400);
  });
});

describe('Roster settlement freezes the last live board (#1435)', () => {
  it('freezes the same entries, totals and places, a shared T1 included, that the live board showed just before the event ended, and nothing for a cancelled event\'s slot', async () => {
    const cancelled = await createEvent('Masters', 200, SportEventStatus.CANCELLED);
    // Golfers 1 to 4 finish the live major at -5, -3, -2 and level par; two count per entry.
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerId, addEntry } = await golfContest([cancelled, live]);
    const golfer = (event: typeof live, index: number) => expectDefined(event.field[index]).id;
    const cancelledPicks = { eventId: cancelled.event.id, fieldRowIds: [golfer(cancelled, 0), golfer(cancelled, 1)] };
    // -5 + 0 and -3 - 2 are level at -5, so the two share first.
    const first = await addEntry('First Pair', [cancelledPicks, { eventId: live.event.id, fieldRowIds: [golfer(live, 0), golfer(live, 3)] }]);
    const second = await addEntry('Second Pair', [cancelledPicks, { eventId: live.event.id, fieldRowIds: [golfer(live, 1), golfer(live, 2)] }]);

    const { board } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId, live.event.id);
    const liveTotals = board.entries.map((entry) => [entry.entryId, entry.totalScore, entry.displayPosition]);
    const liveEvent = board.entries.map((entry) => {
      const result = expectDefined(entry.events.find((event) => event.sportEventId === live.event.id));
      return [entry.entryId, result.totalScore, result.position];
    });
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
    expect(sameOrder(frozenEvent.map((row) => [row.contestEntryId, row.totalScore, row.position]))).toEqual(sameOrder(liveEvent));
    // The cancelled major counts for nothing: the contest's one set of frozen standings is the live one's.
    expect(await prisma.contestEntrySlotStanding.count({ where: { contestId: contest.id } })).toBe(2);
    expect((await prisma.contest.findUniqueOrThrow({ where: { id: contest.id } })).status).toBe(ContestStatus.COMPLETED);
  });
});

describe('Contest leaderboard snapshots (#1435)', () => {
  /** The golfer on this field row now stands at `scoreToPar`, as a score save writes it. */
  async function setScore(fieldRowId: string, scoreToPar: number) {
    // A correction of the golfer's first round, the second being level: the save works out the standing.
    const { sportEventId } = await getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: fieldRowId }, select: { sportEventId: true } });
    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), recordingDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }).updateRoundScore(sportEventId, 1, fieldRowId, { strokes: 72 + scoreToPar, scoreToPar }, TEST_DATA_SOURCE);
  }

  async function liveContest() {
    const event = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    // The scores' upload ran its own rebuild; a test counts only the jobs after it.
    const setupJobIds = (await rebuildJobRows(event.event.id)).map((job) => job.id);
    const live = { ...event, setupJobIds };
    const { contest, viewerId, viewerHeaders, addEntry } = await golfContest([live]);
    const golfers = live.field.map((row) => row.id);
    const entry = await addEntry('Entry 1', [{ eventId: live.event.id, fieldRowIds: [golfers[0], golfers[1]].map((id) => expectDefined(id)) }]);
    return { live, contest, viewerId, viewerHeaders, golfers, entry };
  }

  const snapshotRows = (contestId: string) => getPrisma().contestLeaderboardSnapshot.findMany({ where: { contestId } });
  const rebuildJobRows = (sportEventId: string, setupJobIds: string[] = []) => getPrisma().backgroundJob.findMany({
    where: { type: 'REBUILD_LEADERBOARDS', payload: { path: ['id'], equals: sportEventId }, id: { notIn: setupJobIds } },
    select: { id: true, status: true },
    orderBy: { createdAt: 'asc' },
  });
  const rebuildJobs = async (live: { event: { id: string }; setupJobIds: string[] }) =>
    (await rebuildJobRows(live.event.id, live.setupJobIds)).map(({ status }) => ({ status }));

  it('answers a poll from the stored board in one read by its key, after the access check, reading no entries, picks or field', async () => {
    const { contest, viewerId } = await liveContest();
    await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId);

    const { result, statements } = await recordStatements(() => serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId));

    expect(result.board.entries.map((entry) => [entry.entryName, entry.totalScore])).toEqual([['Entry 1', -8]]);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_leaderboard_snapshots')).toHaveLength(1);
    for (const table of ['contest_entries', 'contest_entry_picks', 'sport_event_participants', 'contest_configurations']) {
      expect(statementsOn(statements, StatementVerb.SELECT, table)).toEqual([]);
    }
    // The contest's own row (1: its league and when it last changed, all a current board needs,
    // #2089) and the snapshot (1): pinned, however many entries, picks, golfers and covered slots.
    // The contest's sport and covered slots are read only when the board is rebuilt.
    expect(statements).toHaveLength(2);
  });

  it('rebuilds a stored board from the new scores after a score write, moving its version up, and builds none for a contest no one has read', async () => {
    const { live, contest, viewerId, golfers } = await liveContest();
    const unread = await golfContest([live]);
    const service = serviceOn(getAppPrisma());
    const first = await service.getLeaderboard(contest.id, viewerId);

    await setScore(expectDefined(golfers[0]), -9);
    await service.rebuildLeaderboardSnapshots({ sportEventIds: [live.event.id], contestIds: [] });

    expect(await snapshotRows(contest.id)).toMatchObject([{ version: first.version + 1 }]);
    const { result: second, statements } = await recordStatements(() => service.getLeaderboard(contest.id, viewerId));
    // -9 and -3 now count: the board read is the one rebuilt, not one computed by the read.
    expect(second.board.entries.map((entry) => [entry.entryName, entry.totalScore])).toEqual([['Entry 1', -12]]);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).toEqual([]);
    expect(await snapshotRows(unread.contest.id)).toEqual([]);
  });

  it('rebuilds the boards of every contest on the event in the same reads for 2 contests as for 5, and one write per board', async () => {
    const rebuildStatements = async (contestCount: number) => {
      const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
      const golfers = live.field.map((row) => expectDefined(row.id));
      for (let index = 0; index < contestCount; index++) {
        const { contest, viewerId, addEntry } = await golfContest([live]);
        await addEntry('Entry 1', [{ eventId: live.event.id, fieldRowIds: [expectDefined(golfers[0]), expectDefined(golfers[1])] }]);
        await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId);
      }
      const { statements } = await recordStatements(() => serviceOn(getAppPrisma()).rebuildLeaderboardSnapshots({ sportEventIds: [live.event.id], contestIds: [] }));
      return statements;
    };

    const two = await rebuildStatements(2);
    const five = await rebuildStatements(5);

    const reads = (statements: typeof two) => statements.filter((statement) => statement.sql.startsWith('SELECT')).length;
    const writes = (statements: typeof two) => statements.filter((statement) => !statement.sql.startsWith('SELECT')).map((statement) => statement.sql.split(' SET ')[0]);
    expect(reads(five)).toBe(reads(two));
    // Each board is its own row with its own JSON: one UPDATE apiece, answering the version stored.
    // The default board's slot is null, which no unique lookup can name (#2016), so the UPDATE
    // returning the row runs in a transaction of its own.
    // The boards rebuild side by side, so their statements interleave: counted, not ordered.
    const counted = (statements: typeof two) => writes(statements).reduce<Record<string, number>>((counts, sql) => ({ ...counts, [sql]: (counts[sql] ?? 0) + 1 }), {});
    const perBoard = (boards: number) => ({ BEGIN: boards, 'UPDATE "public"."contest_leaderboard_snapshots"': boards, COMMIT: boards });
    expect(counted(two)).toEqual(perBoard(2));
    expect(counted(five)).toEqual(perBoard(5));
  });

  it('answers an admin\'s event saves before rebuilding, queuing one rebuild job for the event however many saves, which then rebuilds the stored board (#1463)', async () => {
    const { live, contest, viewerId, golfers } = await liveContest();
    const admin = await createTestUser({ isRootAdmin: true });
    await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId);
    await setScore(expectDefined(golfers[1]), -6);

    const saves = await holdingBackgroundJobs(async () => {
      const first = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${live.event.id}`, headers: admin.headers, payload: { location: 'Louisville' } });
      const second = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${live.event.id}`, headers: admin.headers, payload: { location: 'Charlotte' } });
      return [first.statusCode, second.statusCode];
    });

    expect(saves).toEqual([200, 200]);
    // The saves answered with the board as it was: the rebuild waits as one job for the event.
    expect(await snapshotRows(contest.id)).toMatchObject([{ version: 1 }]);
    expect(await rebuildJobs(live)).toEqual([{ status: 'QUEUED' }]);

    await drainBackgroundJobs();

    expect(await rebuildJobs(live)).toEqual([{ status: 'SUCCEEDED' }]);
    expect(await snapshotRows(contest.id)).toMatchObject([{ version: 2 }]);
    const { board } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId);
    expect(board.entries.map((entry) => entry.totalScore)).toEqual([-11]);
  });


  const correctRound = (eventId: string, fieldRowId: string, headers: Record<string, string>) => getApp().inject({
    method: 'PATCH', url: `/api/v1/events/${eventId}/rounds/1/golf-scores/${fieldRowId}`, headers, payload: { strokes: 60, scoreToPar: -12, note: null },
  });
  it('writes a score correction\'s rebuild job with the score itself, so the board is rebuilt from it (#1466)', async () => {
    const { live, contest, viewerId, golfers } = await liveContest();
    const admin = await createTestUser({ isRootAdmin: true });
    // The admin score correction writes only on a test event (#2074).
    await linkTestSlot(getPrisma(), await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: live.event.id } }));
    await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId);

    const response = await holdingBackgroundJobs(() => correctRound(live.event.id, expectDefined(golfers[0]), admin.headers));

    expect(response.statusCode).toBe(200);
    expect(await rebuildJobs(live)).toEqual([{ status: 'QUEUED' }]);
    await drainBackgroundJobs();
    expect(await snapshotRows(contest.id)).toMatchObject([{ version: 2 }]);
  });

  it('answers a score correction with an error, queuing no rebuild, when its rebuild job cannot be written, and the admin\'s retry queues it (#1466)', async () => {
    const { live, golfers } = await liveContest();
    const admin = await createTestUser({ isRootAdmin: true });
    // The admin score correction writes only on a test event (#2074).
    await linkTestSlot(getPrisma(), await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: live.event.id } }));
    const golfer = expectDefined(golfers[0]);

    const failed = await withBackgroundJobsFailing('REBUILD_LEADERBOARDS', () => correctRound(live.event.id, golfer, admin.headers));

    // The ranks, the score write's last statement, roll back with the job; the error tells the
    // admin the save did not finish, so they save again.
    expect(failed.statusCode).toBe(500);
    expect(await rebuildJobs(live)).toEqual([]);

    const retried = await holdingBackgroundJobs(() => correctRound(live.event.id, golfer, admin.headers));
    expect(retried.statusCode).toBe(200);
    expect(await rebuildJobs(live)).toEqual([{ status: 'QUEUED' }]);
  });

  it('queues one more rebuild for a save made while the event\'s rebuild job runs, so the board ends on that save\'s scores (#1463)', async () => {
    const { live, contest, viewerId, golfers } = await liveContest();
    const admin = await createTestUser({ isRootAdmin: true });
    await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId);
    // Each save edits the event, so each moves its boards (#3113: an edit that changes nothing does not).
    const save = (location: string) => () => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${live.event.id}`, headers: admin.headers, payload: { location } });
    await holdingBackgroundJobs(save('Louisville'));

    // The waiting job is claimed, as a runner starting it does, and the next save lands meanwhile.
    await getPrisma().backgroundJob.updateMany({
      where: { type: 'REBUILD_LEADERBOARDS', payload: { path: ['id'], equals: live.event.id } },
      data: { status: 'RUNNING', dedupeKey: null, attempts: 1, leaseUntil: new Date(Date.now() + 60_000) },
    });
    await setScore(expectDefined(golfers[1]), -6);
    await holdingBackgroundJobs(save('Medinah'));

    expect(await rebuildJobs(live)).toEqual([{ status: 'RUNNING' }, { status: 'QUEUED' }]);
    await drainBackgroundJobs();
    const { board } = await serviceOn(getAppPrisma()).getLeaderboard(contest.id, viewerId);
    expect(board.entries.map((entry) => entry.totalScore)).toEqual([-11]);
  });

  it('reads asked contests\' default boards and the snapshot keys of asked contests and of every contest on asked events, leaving out a contest asked about neither way', async () => {
    const [first, second, third] = [
      await createEvent('Keys One', 3, SportEventStatus.IN_PROGRESS),
      await createEvent('Keys Two', 3, SportEventStatus.IN_PROGRESS),
      await createEvent('Keys Three', 3, SportEventStatus.IN_PROGRESS),
    ];
    const [named, onEvent, elsewhere] = [(await golfContest([first])).contest, (await golfContest([second])).contest, (await golfContest([third])).contest];
    const snapshots = new PrismaContestLeaderboardSnapshotRepository<{ label: string }>(getAppPrisma());
    for (const contest of [named, onEvent, elsewhere]) {
      await snapshots.save({
        contestId: contest.id, contestSeasonSlotId: null, boardFormat: LEADERBOARD_BOARD_FORMAT, computedFrom: new Date(), contestUpdatedAt: contest.updatedAt, validUntil: null, board: { label: contest.id },
      });
    }

    const defaults = await snapshots.findDefaultsByContests([named.id, onEvent.id]);
    const keys = await snapshots.findKeysByContestsOrEvents([named.id], [second.event.id]);

    expect(defaults.map((snapshot) => snapshot.board.label).sort()).toEqual([named.id, onEvent.id].sort());
    expect(keys).toEqual([named.id, onEvent.id].sort().map((contestId) => ({ contestId, contestSeasonSlotId: null })));
    await expect(snapshots.findKeysByContestsOrEvents([], [])).resolves.toEqual([]);
    await expect(snapshots.findDefaultsByContests([])).resolves.toEqual([]);
  });

  it('never lets a rebuild that began earlier overwrite a board computed from newer reads', async () => {
    const { contest } = await liveContest();
    const snapshots = new PrismaContestLeaderboardSnapshotRepository<{ label: string }>(getAppPrisma());
    const at = (ms: number) => new Date(Date.UTC(2026, 10, 7, 21, 0, 0, ms));
    const write = (label: string, computedFrom: Date) => snapshots.save({
      contestId: contest.id, contestSeasonSlotId: null, boardFormat: LEADERBOARD_BOARD_FORMAT, computedFrom, contestUpdatedAt: contest.updatedAt, validUntil: null, board: { label },
    });

    expect(await write('first', at(100))).toMatchObject({ version: 1, board: { label: 'first' } });
    expect(await write('older', at(50))).toBeNull();
    expect(await write('same moment', at(100))).toBeNull();
    expect(await snapshots.find({ contestId: contest.id, contestSeasonSlotId: null })).toMatchObject({ version: 1, board: { label: 'first' } });

    expect(await write('newer', at(200))).toMatchObject({ version: 2, board: { label: 'newer' } });
    expect(await snapshots.find({ contestId: contest.id, contestSeasonSlotId: null })).toMatchObject({ version: 2, board: { label: 'newer' } });
  });

  it('lets the newer of two first builds win even when the older one inserts first, between the newer one\'s two writes', async () => {
    const { contest } = await liveContest();
    const appPrisma = getAppPrisma();
    const older = new PrismaContestLeaderboardSnapshotRepository<{ label: string }>(appPrisma);
    const write = (label: string, ms: number) => ({
      contestId: contest.id, contestSeasonSlotId: null, boardFormat: LEADERBOARD_BOARD_FORMAT, computedFrom: new Date(Date.UTC(2026, 10, 7, 21, 0, 0, ms)), contestUpdatedAt: contest.updatedAt, validUntil: null, board: { label },
    });
    // The newer build finds no row to overwrite; the older build's insert lands before its own.
    let olderInserted = false;
    const racing = new Proxy(appPrisma, {
      get(target, property, receiver) {
        if (property !== 'contestLeaderboardSnapshot') return Reflect.get(target, property, receiver) as unknown;
        const model = target.contestLeaderboardSnapshot;
        return new Proxy(model, {
          get(modelTarget, method, modelReceiver) {
            if (method !== 'createMany' || olderInserted) return Reflect.get(modelTarget, method, modelReceiver) as unknown;
            return async (args: Parameters<typeof model.createMany>[0]) => {
              olderInserted = true;
              await older.save(write('older', 100));
              return modelTarget.createMany(args);
            };
          },
        });
      },
    });

    const saved = await new PrismaContestLeaderboardSnapshotRepository<{ label: string }>(racing).save(write('newer', 200));

    expect(saved).toMatchObject({ version: 2, board: { label: 'newer' } });
    expect(await older.find({ contestId: contest.id, contestSeasonSlotId: null })).toMatchObject({ version: 2, board: { label: 'newer' } });
  });

  it('drops a stored board its rebuild can no longer show, so the next read answers why', async () => {
    const { live, contest, viewerId } = await liveContest();
    const service = serviceOn(getAppPrisma());
    await service.getLeaderboard(contest.id, viewerId);
    await scoreContestByCorrectPick(getPrisma(), contest.id);

    await service.rebuildLeaderboardSnapshots({ sportEventIds: [live.event.id], contestIds: [] });

    expect(await snapshotRows(contest.id)).toEqual([]);
    await expect(service.getLeaderboard(contest.id, viewerId)).rejects.toMatchObject({ code: 'CONTEST_LEADERBOARD_SCORING_MISMATCH' });
  });

  it('computes the board again on the next read once the contest changed since it was stored, such as completing', async () => {
    const { contest, viewerId } = await liveContest();
    const service = serviceOn(getAppPrisma());
    await service.getLeaderboard(contest.id, viewerId);
    await getPrisma().contest.update({ where: { id: contest.id }, data: { name: `${contest.name} renamed` } });

    const { statements } = await recordStatements(() => service.getLeaderboard(contest.id, viewerId));

    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).toHaveLength(1);
    expect(await snapshotRows(contest.id)).toMatchObject([{ version: 2 }]);
  });

  it('computes the board again on the next read, and stores it under the current format, when the stored one was written under an older board format (#1761)', async () => {
    const { contest, viewerId } = await liveContest();
    const service = serviceOn(getAppPrisma());
    await service.getLeaderboard(contest.id, viewerId);
    await boardsStoredByAnEarlierDeploy(getPrisma(), [contest.id], { boardFormat: LEADERBOARD_BOARD_FORMAT - 1 });

    const { statements } = await recordStatements(() => service.getLeaderboard(contest.id, viewerId));

    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).toHaveLength(1);
    expect(await snapshotRows(contest.id)).toMatchObject([{ version: 2, boardFormat: LEADERBOARD_BOARD_FORMAT }]);
  });

  it('overwrites a board stored under an older format even when it began computing later, so it is never kept in place of a current one', async () => {
    const { contest } = await liveContest();
    const snapshots = new PrismaContestLeaderboardSnapshotRepository<{ label: string }>(getAppPrisma());
    const write = (label: string, boardFormat: number, ms: number) => snapshots.save({
      contestId: contest.id, contestSeasonSlotId: null, boardFormat, computedFrom: new Date(Date.UTC(2026, 10, 7, 21, 0, 0, ms)), contestUpdatedAt: contest.updatedAt, validUntil: null, board: { label },
    });

    await write('older format', LEADERBOARD_BOARD_FORMAT - 1, 200);

    expect(await write('current format', LEADERBOARD_BOARD_FORMAT, 100)).toMatchObject({ version: 2, boardFormat: LEADERBOARD_BOARD_FORMAT, board: { label: 'current format' } });
  });

  it('never overwrites a board stored under a newer format, even from a rebuild that began later, so a task still on older code mid-deploy cannot replace it', async () => {
    const { contest } = await liveContest();
    const snapshots = new PrismaContestLeaderboardSnapshotRepository<{ label: string }>(getAppPrisma());
    const write = (label: string, boardFormat: number, ms: number) => snapshots.save({
      contestId: contest.id, contestSeasonSlotId: null, boardFormat, computedFrom: new Date(Date.UTC(2026, 10, 7, 21, 0, 0, ms)), contestUpdatedAt: contest.updatedAt, validUntil: null, board: { label },
    });

    await write('newer format', LEADERBOARD_BOARD_FORMAT + 1, 100);

    expect(await write('current format', LEADERBOARD_BOARD_FORMAT, 200)).toBeNull();
    expect(await snapshots.find({ contestId: contest.id, contestSeasonSlotId: null })).toMatchObject({ version: 1, boardFormat: LEADERBOARD_BOARD_FORMAT + 1, board: { label: 'newer format' } });
  });

  it('keeps one stored board per shown event, on the event\'s covered slot, and one default board, and deletes them with their contest', async () => {
    const settled = await createEvent('Masters', 200, SportEventStatus.COMPLETED, [-1, -2, -3, -4]);
    const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
    const { contest, viewerId, addEntry } = await golfContest([settled, live]);
    await addEntry('Entry 1', [
      { eventId: settled.event.id, fieldRowIds: [expectDefined(settled.field[0]).id, expectDefined(settled.field[1]).id] },
      { eventId: live.event.id, fieldRowIds: [expectDefined(live.field[0]).id, expectDefined(live.field[1]).id] },
    ]);
    const service = serviceOn(getAppPrisma());
    await service.getLeaderboard(contest.id, viewerId);
    await service.getLeaderboard(contest.id, viewerId, settled.event.id);

    const settledSlot = await standingSlotOfEventRow(getPrisma(), contest.id, settled.event.id);
    expect((await snapshotRows(contest.id)).map((row) => row.contestSeasonSlotId)).toEqual(expect.arrayContaining([null, settledSlot]));
    expect(await snapshotRows(contest.id)).toHaveLength(2);

    await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).delete(contest.id);
    expect(await snapshotRows(contest.id)).toEqual([]);
  });

  describe('ETag and 304 by the stored board (#1436)', () => {
    const poll = (contestId: string, headers: Record<string, string>) =>
      getApp().inject({ method: 'GET', url: `/api/v1/contests/${contestId}/leaderboard`, headers });

    it('answers a poll holding the current board with 304 and no body, after the access check and one snapshot read', async () => {
      const { contest, viewerHeaders } = await liveContest();
      const first = await poll(contest.id, viewerHeaders);
      const etag = String(first.headers.etag);

      const { result: second, statements } = await recordStatements(() => poll(contest.id, { ...viewerHeaders, 'if-none-match': etag }));

      expect(first.statusCode).toBe(200);
      expect(etag).toMatch(/^"lb-1-\d+"$/);
      expect([second.statusCode, second.body, second.headers.etag]).toEqual([304, '', etag]);
      expect(second.headers['cache-control']).toBe(first.headers['cache-control']);
      expect(statementsOn(statements, StatementVerb.SELECT, 'contest_leaderboard_snapshots')).toHaveLength(1);
      expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).toEqual([]);
    });

    it('answers 200 with a board computed again when the stored board predates a response field, rather than failing to send the stored one (#1761)', async () => {
      const { contest, viewerHeaders } = await liveContest();
      expect((await poll(contest.id, viewerHeaders)).statusCode).toBe(200);
      const [row] = await snapshotRows(contest.id);
      const stored = expectDefined(row).board as { board: { entries: Record<string, unknown>[] } };
      // As a board written before a deploy that added `totalScoreText` to each entry would be stored.
      const withoutField = { ...stored, board: { ...stored.board, entries: stored.board.entries.map(({ totalScoreText: _dropped, ...entry }) => entry) } };
      const storeOldBoard = (boardFormat: number) => boardsStoredByAnEarlierDeploy(getPrisma(), [contest.id], { boardFormat, board: withoutField as Prisma.InputJsonValue });

      // Served as stored, such a board cannot be sent: the response requires the field.
      await storeOldBoard(LEADERBOARD_BOARD_FORMAT);
      expect((await poll(contest.id, viewerHeaders)).statusCode).toBe(500);

      // Stored before formats were counted, as every board stored before #1761 is (the column's 0).
      await storeOldBoard(0);
      const read = await poll(contest.id, viewerHeaders);

      expect(read.statusCode).toBe(200);
      expect(read.json<{ entries: { totalScoreText: string }[] }>().entries.map((entry) => entry.totalScoreText)).toEqual(['-8']);
      expect(await snapshotRows(contest.id)).toMatchObject([{ boardFormat: LEADERBOARD_BOARD_FORMAT }]);
    });

    it('sends the board again with a new tag once a rebuild stored newer scores', async () => {
      const { live, contest, viewerHeaders, golfers } = await liveContest();
      const etag = String((await poll(contest.id, viewerHeaders)).headers.etag);

      await setScore(expectDefined(golfers[0]), -9);
      await serviceOn(getAppPrisma()).rebuildLeaderboardSnapshots({ sportEventIds: [live.event.id], contestIds: [] });
      const after = await poll(contest.id, { ...viewerHeaders, 'if-none-match': etag });

      expect(after.statusCode).toBe(200);
      expect(after.headers.etag).not.toBe(etag);
      expect((after.json<{ entries: { totalScore: number }[] }>()).entries.map((entry) => entry.totalScore)).toEqual([-12]);
    });

    it('sends the board again with a new tag and the newly revealed picks once the next event locks, never a 304 for the old board', async () => {
      const live = await createEvent('PGA', 1, SportEventStatus.IN_PROGRESS, [-5, -3, -2, 0]);
      // The next event starts six minutes from now and locks five minutes before (#3706), so the
      // stored board is good only until a minute from now.
      const next = await createEvent('Next', -6 / (24 * 60), SportEventStatus.SCHEDULED, [-1, -4, 0, 0]);
      const { contest, viewerHeaders, addEntry } = await golfContest([live, next]);
      const pickOf = (event: typeof live, index: number) => expectDefined(event.field[index]?.id);
      await addEntry('Entry 1', [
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
        const shown = after.json<{ sportEventId: string; entries: { picks: { sportEventParticipantId: string }[] }[] }>();
        expect(shown.sportEventId).toBe(next.event.id);
        expect(shown.entries.flatMap((entry) => entry.picks.map((pick) => pick.sportEventParticipantId)).sort()).toEqual([pickOf(next, 0), pickOf(next, 1)].sort());
      } finally {
        jest.useRealTimers();
      }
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
  it('answers the board, with every entry\'s picks, once the covered slot\'s lock has passed while its first start is still ahead', async () => {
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
    const board = okBody(read, ContestLeaderboardResponseSchema);
    expect(board.sportEventId).toBe(upcoming.event.id);
    expect(new Map(board.entries.map((entry) => [entry.entryName, entry.picks.length]))).toEqual(new Map([['Bogey Club', 2], ['Eagle Eye', 2]]));
  });
});
