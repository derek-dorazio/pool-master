/**
 * What settlement saves of each roster pick (#3970), on the real settle path: whether it counted
 * under the contest's best-N rule, and the value it was scored at, hung on the slot standing it was
 * settled with. A pick of a field row has one result; a whole-Season contest's Season-team pick has
 * one in each covered event. Only the settle step writes them; a correction leaves them as they
 * were until the slot's Re-settle writes them again with the standings (`domain-model-concepts.md`
 * *settle*).
 */
import { expect } from '@jest/globals';
import { RosterPickPool } from '@poolmaster/shared/db';
import { ContestEntryStatus, ContestStatus, ContestType, RosterPickResult, SeasonSlotStatus, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { createContestService, createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { moveEventStart } from '../../support/clock-passes';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { testDomainEvents } from '../../support/domain-events';
import { defineTiersByHand, tierSetSlot, valueByHand } from '../../support/event-tier-sets';
import { expectDefined } from '../../support/expect-defined';
import { expectEntryStanding } from '../../support/expect-entry-standing';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { seasonTeamIdOf } from '../../support/season-team';
import { setEventSlotsStatusByHand } from '../../support/slot-status-by-hand';
import { asJobUnit, asWriteRoute, authHeaders, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationSettlementWiring, integrationTiers, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedEventWithField, seedLeagueWithTeams } from '../list-route-seeds';
import { readsBeyondEntry } from '../one-entry-reads';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { recordStatements, StatementVerb, statementCounts, statementParams, statementsOn } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const { COUNTED, DROPPED, NOT_SCORED } = RosterPickResult;

/** The golfers of every entry's lineup, in the order the saved results are read. */
const GOLFERS = 4;

/**
 * A live golf contest over two events a week apart, best 2 of each entry's 4 golfers counting,
 * scored to par. Golfers 0 to 3 are in the first event's field, only 0 and 1 in the second's.
 * Every entry holds all four: as each event's field rows, or, for a whole-Season contest, as the
 * Season's teams.
 */
async function rosterContest({ entries = 1, wholeSeason = false }: { entries?: number; wholeSeason?: boolean } = {}) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(1);
  const first = await seedEventWithField(GOLFERS, { startsInDays: 7 });
  const second = await seedEventWithField(0, { startsInDays: 14 });
  const golfers = first.field.map((row) => row.participantId);
  const secondField = await Promise.all(golfers.slice(0, 2).map((participantId) => prisma.sportEventParticipant.create({ data: { sportEventId: second.event.id, participantId } })));
  const contestType = wholeSeason ? ContestType.RANDOM_DRAW : ContestType.TIERED;
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [first.event.id, second.event.id])), name: `Roster ${seeded.suffix}`, status: ContestStatus.ACTIVE, contestType },
  });
  const templateId = wholeSeason
    ? (await prisma.contestConfigTemplate.findFirstOrThrow({ where: { contestType, coverageMode: TemplateCoverageMode.SEASON }, orderBy: { id: 'asc' }, select: { id: true } })).id
    : await contestTemplateId(prisma, contest.id);
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id, templateId, scoringConfigurationId: await newScoringConfigurationId(prisma),
      rulesConfigurationId: await newRulesConfigurationId(prisma, wholeSeason
        ? { contestType: ContestType.RANDOM_DRAW, picksPerEntry: GOLFERS, countedScores: 2 }
        : { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
  });
  const { sportLeagueId } = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: contest.sportLeagueSeasonId }, select: { sportLeagueId: true } });
  const seasonTeams = wholeSeason
    ? await Promise.all(golfers.map((participantId) => seasonTeamIdOf(prisma, { sportLeagueId, sportLeagueSeasonId: contest.sportLeagueSeasonId, participantId })))
    : [];
  const squad = expectDefined(seeded.squads[0]);
  for (let number = 1; number <= entries; number += 1) {
    const entry = await prisma.contestEntry.create({
      data: {
        contestId: contest.id, squadId: squad.id, entryNumber: number, name: `Roster ${String(number)}`,
        slots: await entrySlotsCreate(prisma, contest.id, { status: ContestEntryStatus.SUBMITTED, submittedAt: new Date() }),
      },
    });
    if (wholeSeason) await prisma.contestEntrySeasonTeamPick.createMany({ data: seasonTeams.map((sportLeagueSeasonTeamId) => ({ entryId: entry.id, sportLeagueSeasonTeamId, isAutoPicked: true })) });
    else await prisma.contestEntryPick.createMany({ data: [...first.field, ...secondField].map((row) => ({ entryId: entry.id, sportEventParticipantId: row.id })) });
  }
  const admin = (await createTestUser({ isRootAdmin: true })).user.id;
  const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);

  /** An event's scores to par by golfer, as the feed leaves its standings; a golfer given null has none. */
  const score = async (field: readonly { id: string }[], scoresToPar: readonly (number | null)[]) => {
    await prisma.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipantId: { in: field.map((row) => row.id) } } });
    await prisma.sportEventParticipantStanding.createMany({
      data: scoresToPar.flatMap((scoreToPar, index) => (scoreToPar === null ? [] : [{ sportEventParticipantId: expectDefined(field[index]).id, status: 'COMPLETE' as const, asOf: new Date(), scoreToPar, total: 288 + scoreToPar }])),
    });
  };
  const settle = () => asJobUnit(() => settlement.settleContest(contest.id, { settleAt: new Date() }));
  const resettle = async (sportEventId: string) => {
    const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await asJobUnit(() => settlement.resettleContest(contest.id, { seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId, settleAt: new Date() }));
  };
  const finish = (sportEventId: string) => setEventSlotsStatusByHand(prisma, sportEventId, SeasonSlotStatus.COMPLETED, admin);

  /** Each settled event's frozen total and each golfer's saved [result, value], in golfer order, of the contest's one entry. */
  const saved = async () => {
    const standings = await prisma.contestEntrySlotStanding.findMany({
      where: { contestId: contest.id },
      select: {
        totalScore: true,
        contestSeasonSlot: { select: { seasonSlot: { select: { eventSlot: { select: { sportEventId: true } } } } } },
        pickResults: { select: { result: true, scoredValue: true, pick: { select: { sportEventParticipant: { select: { participantId: true } } } } } },
        seasonPickResults: { select: { result: true, scoredValue: true, pick: { select: { seasonTeam: { select: { participantId: true } } } } } },
      },
    });
    const of = (sportEventId: string) => {
      const standing = standings.find((row) => row.contestSeasonSlot.seasonSlot.eventSlot?.sportEventId === sportEventId);
      if (standing === undefined) return null;
      const results = new Map([
        ...standing.pickResults.map(({ pick, result, scoredValue }) => [pick.sportEventParticipant.participantId, [result, scoredValue]] as const),
        ...standing.seasonPickResults.map(({ pick, result, scoredValue }) => [pick.seasonTeam.participantId, [result, scoredValue]] as const),
      ]);
      return { total: standing.totalScore, picks: golfers.flatMap((id) => { const row = results.get(id); return row === undefined ? [] : [row]; }) };
    };
    return { first: of(first.event.id), second: of(second.event.id) };
  };
  return { contest, viewerId: seeded.commissioner.user.id, first, second: { ...second, field: secondField }, score, settle, resettle, finish, saved };
}

/** The first event with golfers at -5, -2 and +1 and the fourth unscored: the best 2 count for -7. */
const FIRST_SCORES = [-5, -2, 1, null];
const FIRST_SAVED = { total: -7, picks: [[COUNTED, -5], [COUNTED, -2], [DROPPED, 1], [NOT_SCORED, null]] };

describe('a roster contest\'s settle saves how each pick settled (#3970)', () => {
  it('saves the best 2 picks COUNTED, the third DROPPED and an unscored golfer\'s NOT_SCORED, the counted values adding up to the frozen total, while the contest\'s later event is still open', async () => {
    const roster = await rosterContest();
    await roster.score(roster.first.field, FIRST_SCORES);
    await roster.finish(roster.first.event.id);

    await roster.settle();

    expect(await roster.saved()).toEqual({ first: FIRST_SAVED, second: null });
    await expect(getPrisma().contest.findUniqueOrThrow({ where: { id: roster.contest.id }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.ACTIVE });
  });

  it('leaves the saved results and total as they were after a correction, and a Re-settle of the event writes them again together, leaving the other event\'s', async () => {
    const roster = await rosterContest();
    await roster.score(roster.first.field, FIRST_SCORES);
    await roster.score(roster.second.field, [3, 4]);
    await roster.finish(roster.first.event.id);
    await roster.finish(roster.second.event.id);
    await roster.settle();
    const second = { total: 7, picks: [[COUNTED, 3], [COUNTED, 4]] };
    expect(await roster.saved()).toEqual({ first: FIRST_SAVED, second });

    // The feed corrects the third golfer to -9 and loses the first's score.
    await roster.score(roster.first.field, [null, -2, -9, null]);
    await roster.settle();
    expect(await roster.saved()).toEqual({ first: FIRST_SAVED, second });

    await roster.resettle(roster.first.event.id);
    expect(await roster.saved()).toEqual({
      first: { total: -11, picks: [[NOT_SCORED, null], [COUNTED, -2], [COUNTED, -9], [NOT_SCORED, null]] },
      second,
    });
  });

  it('writes no result again when the same event is settled a second time', async () => {
    const roster = await rosterContest();
    await roster.score(roster.first.field, FIRST_SCORES);
    await roster.finish(roster.first.event.id);
    await roster.settle();
    const rows = () => getPrisma().contestEntryPickResult.findMany({ where: { slotStanding: { contestId: roster.contest.id } }, orderBy: { contestEntryPickId: 'asc' } });
    const before = await rows();

    await roster.settle();

    expect(before).toHaveLength(GOLFERS);
    expect(await rows()).toEqual(before);
  });

  it('settles 20 entries in the same statements as 2, saving every entry\'s four results', async () => {
    const settled = async (entries: number) => {
      const roster = await rosterContest({ entries });
      await roster.score(roster.first.field, FIRST_SCORES);
      await roster.finish(roster.first.event.id);
      const { statements } = await recordStatements(roster.settle);
      const results = await getPrisma().contestEntryPickResult.groupBy({ by: ['result'], where: { slotStanding: { contestId: roster.contest.id } }, _count: true });
      return { counts: statementCounts(statements), results: Object.fromEntries(results.map((group) => [group.result, group._count])) };
    };

    const [two, twenty] = [await settled(2), await settled(20)];

    expect(twenty.counts).toEqual(two.counts);
    expect(two.results).toEqual({ [COUNTED]: 4, [DROPPED]: 2, [NOT_SCORED]: 2 });
    expect(twenty.results).toEqual({ [COUNTED]: 40, [DROPPED]: 20, [NOT_SCORED]: 20 });
  });
});

describe('a whole-Season contest\'s settle saves each Season team\'s result in each event (#3970)', () => {
  it('saves one result per team and event as each event settles, NOT_SCORED for a team the second event\'s field does not hold, and a Re-settle of the first replaces its results alone', async () => {
    const roster = await rosterContest({ wholeSeason: true });
    await roster.score(roster.first.field, FIRST_SCORES);
    await roster.finish(roster.first.event.id);
    await roster.settle();
    expect(await roster.saved()).toEqual({ first: FIRST_SAVED, second: null });

    await roster.score(roster.second.field, [3, null]);
    await roster.finish(roster.second.event.id);
    await roster.settle();
    const second = { total: 3, picks: [[COUNTED, 3], [NOT_SCORED, null], [NOT_SCORED, null], [NOT_SCORED, null]] };
    expect(await roster.saved()).toEqual({ first: FIRST_SAVED, second });

    await roster.score(roster.first.field, [-5, -2, -9, null]);
    await roster.resettle(roster.first.event.id);
    expect(await roster.saved()).toEqual({ first: { total: -14, picks: [[COUNTED, -5], [DROPPED, -2], [COUNTED, -9], [NOT_SCORED, null]] }, second });
    await expect(getPrisma().contestEntryPickResult.count({ where: { slotStanding: { contestId: roster.contest.id } } })).resolves.toBe(0);
  });
});

describe('a settled event\'s roster board answers from what its settle saved (#4052)', () => {
  it.each([['event-field', false], ['Season-team', true]] as const)('shows each %s pick\'s saved score and whether it counted, and the same after its golfers\' scores are corrected with no Re-settle', async (_pool, wholeSeason) => {
    const roster = await rosterContest({ wholeSeason });
    // Started an hour ago, so its picks are revealed.
    await moveEventStart(getPrisma(), roster.first.event.id, new Date(Date.now() - 60 * 60 * 1000));
    await roster.score(roster.first.field, FIRST_SCORES);
    await roster.finish(roster.first.event.id);
    await roster.settle();
    const read = async () => {
      const service = createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() });
      const { board } = await service.getLeaderboard(roster.contest.id, roster.viewerId, roster.first.event.id);
      const entry = expectDefined(board.entries[0]);
      const golferOf = (fieldRowId: string) => roster.first.field.findIndex((row) => row.id === fieldRowId);
      const picks = [...entry.picks].sort((left, right) => golferOf(left.sportEventParticipantId) - golferOf(right.sportEventParticipantId));
      return { total: entry.totalScoreText, picks: picks.map((pick) => [pick.isDropped, pick.golf?.scoreToParText]) };
    };
    const settled = await read();
    expect(settled).toEqual({ total: '-7', picks: [[false, '-5'], [false, '-2'], [true, '+1'], [false, null]] });

    await roster.score(roster.first.field, [4, 3, -9, -8]);

    expect(await read()).toEqual(settled);
  });
});

describe('one entry\'s opened row on a settled event\'s roster board (#4096)', () => {
  it.each([['event-field', false], ['Season-team', true]] as const)('shows each %s pick at its saved score as the board does, reading no other entry\'s rows, and the same after its golfers\' scores are corrected with no Re-settle', async (_pool, wholeSeason) => {
    const roster = await rosterContest({ wholeSeason, entries: 2 });
    await moveEventStart(getPrisma(), roster.first.event.id, new Date(Date.now() - 60 * 60 * 1000));
    await roster.score(roster.first.field, FIRST_SCORES);
    await roster.finish(roster.first.event.id);
    await roster.settle();
    // Each picked golfer in a tier of its own, and one nobody picked, whose tier and results are never read.
    const golfer = expectDefined((await seedEventWithField(1, { startsInDays: 21 })).field[0]);
    const unpicked = await getPrisma().sportEventParticipant.create({ data: { sportEventId: roster.first.event.id, participantId: golfer.participantId } });
    const set = await tierSetSlot(getPrisma(), roster.first.event.id);
    const tierKeyOf = (index: number) => `tier-${String(index + 1)}`;
    await defineTiersByHand(getPrisma(), set, roster.first.field.map((_row, index) => ({ tierKey: tierKeyOf(index), tierNumber: index + 1 })));
    await valueByHand(getPrisma(), set, [...roster.first.field.map((row, index) => ({ sportEventParticipantId: row.id, tierKey: tierKeyOf(index) })), { sportEventParticipantId: unpicked.id, tierKey: tierKeyOf(0), tierOrderIndex: 2 }]);
    // A random draw has no tiers, so its picks show none.
    const tier = (tierNumber: number) => (wholeSeason ? null : tierNumber);
    const covered = expectDefined(await integrationAdapters(getAppPrisma()).contests.findWithDrawById(roster.contest.id));
    const slotId = expectDefined(covered.coveredSlots.find((slot) => slot.sportEventId === roster.first.event.id)).contestSeasonSlotId;
    const entry = await getPrisma().contestEntry.findFirstOrThrow({ where: { contestId: roster.contest.id }, orderBy: { entryNumber: 'asc' } });
    const golferOf = (fieldRowId: string) => roster.first.field.findIndex((row) => row.id === fieldRowId);
    const read = async () => {
      const response = await getApp().inject({
        method: 'GET', url: `/api/v1/contests/${roster.contest.id}/leaderboard/entries/${entry.id}?contestSeasonSlotId=${slotId}`, headers: authHeaders(roster.viewerId, `test-${roster.viewerId}@integration.test`),
      });
      expect(response.statusCode).toBe(200);
      const row = expectEntryStanding(response.json());
      if (row.picks.kind !== 'ROSTER') throw new Error('expected a lineup');
      const picks = [...row.picks.picks].sort((left, right) => golferOf(left.sportEventParticipantId) - golferOf(right.sportEventParticipantId));
      return { place: [row.displayPosition, row.tied, row.totalText], slotResult: row.slotResult, picks: picks.map((pick) => [pick.isDropped, pick.totalText, pick.tierNumber]) };
    };

    const settled = await read();
    expect(settled).toEqual({ place: ['T1', true, '-7'], slotResult: { displayPosition: 'T1', totalText: '-7' }, picks: [[false, '-5', tier(1)], [false, '-2', tier(2)], [true, '+1', tier(3)], [false, null, tier(4)]] });

    await roster.score(roster.first.field, [4, 3, -9, -8]);
    const { result, statements } = await recordStatements(read);
    expect(result).toEqual(settled);
    expect((await readsBeyondEntry(statements, entry.id)).beyond).toEqual([]);
    // What it reads of the field, result lines and tiers alike, it asks for by its picked golfers.
    const named = [roster.first.field.map((row) => row.id), roster.first.field.map((row) => row.participantId)];
    for (const table of ['sport_event_participants', ...(wholeSeason ? [] : ['sport_event_slot_participant_valuations'])]) {
      const reads = statementsOn(statements, StatementVerb.SELECT, table);
      expect(reads.length).toBeGreaterThan(0);
      expect(reads.filter((read) => !named.some((ids) => ids.every((id) => statementParams(read).flat().includes(id))))).toEqual([]);
    }
  });
});

describe('ContestEntrySlotStandingRepository\'s roster pick results (#3970)', () => {
  /** A settled first event of a contest, with what writing its one standing again takes. */
  async function settledRoster(wholeSeason: boolean) {
    const prisma = getPrisma();
    const roster = await rosterContest({ wholeSeason });
    await roster.score(roster.first.field, FIRST_SCORES);
    await roster.finish(roster.first.event.id);
    await roster.settle();
    const { id: standingId, ...standing } = await prisma.contestEntrySlotStanding.findFirstOrThrow({ where: { contestId: roster.contest.id }, omit: { createdAt: true, updatedAt: true } });
    const pickIds = wholeSeason
      ? (await prisma.contestEntrySeasonTeamPick.findMany({ where: { entryId: standing.contestEntryId }, select: { id: true } })).map((pick) => pick.id)
      : (await prisma.contestEntryPick.findMany({ where: { entryId: standing.contestEntryId, result: { isNot: null } }, select: { id: true } })).map((pick) => pick.id);
    return { roster, standingId, standing, pickIds };
  }

  it.each([[RosterPickPool.EVENT_FIELD, false], [RosterPickPool.SEASON_TEAMS, true]] as const)('[leaves-others] upsertMany replaces a slot\'s %s pick results whole with the ones written, none when the entry holds no pick, leaving another contest\'s', async (pool, wholeSeason) => {
    const { roster, standing, pickIds } = await settledRoster(wholeSeason);
    const other = await settledRoster(wholeSeason);
    const write = (picks: { pickId: string; result: typeof DROPPED; scoredValue: number }[]) => asWriteRoute(() => integrationAdapters().contestEntrySlotStandings.upsertMany(
      roster.contest.id, [standing.contestSeasonSlotId], [{ ...standing, survivor: null, rosterPicks: { pool, picks } }], [],
    ));

    await write([{ pickId: expectDefined(pickIds[0]), result: DROPPED, scoredValue: 6 }]);
    expect((await roster.saved()).first?.picks).toEqual([[DROPPED, 6]]);

    await write([]);
    expect((await roster.saved()).first?.picks).toEqual([]);
    expect((await other.roster.saved()).first).toEqual(FIRST_SAVED);
  });

  it('refuses a counted pick with no value and an unscored one with a value, in both tables, by the database\'s check', async () => {
    const prisma = getPrisma();
    const field = await settledRoster(false);
    const season = await settledRoster(true);
    const ofField = { contestEntryPickId: expectDefined(field.pickIds[0]) };
    const ofSeason = { contestEntrySeasonTeamPickId: expectDefined(season.pickIds[0]), contestEntrySlotStandingId: season.standingId };

    for (const data of [{ result: COUNTED, scoredValue: null }, { result: NOT_SCORED, scoredValue: 0 }]) {
      await expect(prisma.contestEntryPickResult.update({ where: ofField, data })).rejects.toThrow('contest_entry_pick_results_scored_value_check');
      await expect(prisma.contestEntrySeasonTeamPickResult.update({ where: { contestEntrySeasonTeamPickId_contestEntrySlotStandingId: ofSeason }, data })).rejects.toThrow('contest_entry_season_team_pick_results_scored_value_check');
    }
  });
});
