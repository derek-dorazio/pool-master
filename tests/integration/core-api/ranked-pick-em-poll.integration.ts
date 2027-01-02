import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestEntryStatus, ContestStatus, ContestType, entrySlotIdsOf, HomeAway, PickEmMode, PicksSubmitRefusal, Sport, TiebreakerGuessRefusal, TiebreakerKind } from '@poolmaster/shared/domain';
import { timedPrecisionOf } from '../../support/timed-starts';
import { SlotTiebreakerService } from '../../../packages/core-api/src/modules/events/slot-tiebreaker-service';
import { createSlotTiebreakerReader } from '../../../packages/core-api/src/modules/events/wiring';
import { testDomainEvents } from '../../support/domain-events';
import { calledVia } from '../../support/in-memory-background-jobs';
import { refreshEventLocks } from '../event-locks';
import { expectDefined } from '../../support/expect-defined';
import { fixtureSeasonId, keyedSlotDefinitionId, putEventInSlot } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createPickEmContestRow } from '../../support/ranked-pick-em-contests';
import { contestOnEvents, fixtureTemplateId } from '../../support/contest-rows';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { PICK_EM_SCORING, scoringConfigurationIdWithTiebreaker } from '../../support/scoring-configuration';
import { seedLeagueWithTeams } from '../list-route-seeds';
import { predictionService } from '../season-of-two-weeks';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { cleanupTestData, createTestUser, getAppPrisma, getPrisma, integrationAdapters, integrationOwners, integrationSyncFindings, setupIntegrationTests, viaJobUnit, teardownIntegrationTests, integrationEventResults, asWriteRoute } from '../helpers';
import { expectSecondRunWritesNothing } from '../run-twice';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { holdContestLocks, waitsBehind } from '../contest-lock';
import { selectSyncProvider } from '../../support/league-sync';
import { feedWrite } from '../../support/feed-bracket-load';

// A ranked pick'em's weekly poll (#2165) against real Postgres: the poll size a league's feed
// gives, a week's stored poll read by its event's field rows, and the week's tiebreaker game
// waiting for the poll and then chosen among the ranked games. The poll rows are the test's own.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The college football feed's provider league, as the reference data seeds it. */
const NCAAF_PROVIDER_LEAGUE_ID = 'bfc42999-f420-4289-8c3a-4e69699b0304';
const SATURDAY_NOON = new Date('2027-09-18T16:00:00.000Z');
const SATURDAY_NIGHT = new Date('2027-09-19T00:00:00.000Z');
const POLL_OUT = new Date('2027-09-12T18:00:00.000Z');

/**
 * A league's week 3 of two games, Team A hosting B at noon and C hosting D at night, in a WEEK
 * slot of its Season; `polled` selects the college football feed for the league, whose poll ranks 25.
 */
async function week({ polled }: { polled: boolean }) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Poll league ${randomUUID()}` },
  });
  if (polled) {
    const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: sportLeague.id, providerLeagueId: NCAAF_PROVIDER_LEAGUE_ID }, select: { id: true } });
    await selectSyncProvider(prisma, sportLeague.id, mapping.id);
  }
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, 2027);
  const event = await asWriteRoute(() => createSportEventRow(integrationOwners().events.sportEvents, {
    sportLeagueId: sportLeague.id, sportLeagueSeasonId, name: 'Week 3', startDate: SATURDAY_NOON, status: 'SCHEDULED', autoLifecycleEnabled: false,
  }));
  const seasonSlotId = await putEventInSlot(prisma, event.id, await keyedSlotDefinitionId(prisma, sportLeague.id, 'WEEK_3', { slotKind: 'WEEK', weekNumber: 3 }));
  await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, event, [{ roundNumber: 1, scheduledDate: SATURDAY_NOON }]));
  const teams = await Promise.all(['A', 'B', 'C', 'D'].map((name) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Team ${name}`, participantType: 'TEAM' } })));
  const field = integrationOwners().events.sportEventParticipants;
  await asWriteRoute(() => field.createMany(event.id, teams.map((team) => ({ participantId: team.id }))));
  const rows = await field.findBySportEvent(event.id);
  const fieldRow = (index: number) => expectDefined(rows.find((each) => each.participantId === teams[index]?.id), 'field row').id;
  const ids = [randomUUID(), randomUUID()];
  const kickoffs = [SATURDAY_NOON, SATURDAY_NIGHT];
  await asWriteRoute(() => integrationOwners().events.sportEventRoundMatches.replaceBracket(event.id, feedWrite(ids.map((id, index) => ({
    id, roundNumber: 1, matchNumber: index + 1,
    sides: [
      { sideNumber: 1, sportEventParticipantId: fieldRow(index * 2 + 1), homeAway: HomeAway.AWAY },
      { sideNumber: 2, sportEventParticipantId: fieldRow(index * 2), homeAway: HomeAway.HOME },
    ],
    isNeutralSite: false, scheduledDate: kickoffs[index] ?? null, scheduledDatePrecision: timedPrecisionOf(kickoffs[index] ?? null), advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null,
  })))));
  // The Games and the week lock from their kickoffs, as the lock-time step of a Game write locks them (#3078).
  await refreshEventLocks([event.id]);
  const games = await prisma.sportEventRoundMatchGame.findMany({ where: { sportEventId: event.id }, select: { id: true, sportEventRoundMatchId: true } });
  const gameOf = (index: number) => expectDefined(games.find((game) => game.sportEventRoundMatchId === ids[index]), 'game').id;
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
  /** Stores the week's poll as the sync writes it when it arrives: one row per ranked team, in one write. */
  const storePoll = (ranks: readonly [number, number][]) => prisma.sportLeagueSeasonCompetitionSlotPollRank.createMany({
    data: ranks.map(([team, rank]) => ({ seasonSlotId, participantId: expectDefined(teams[team], 'team').id, rank, createdAt: POLL_OUT })),
  });
  return { sportLeague, sportLeagueSeasonId, event, seasonSlotId, teams, fieldRow, gameOf, slot, storePoll };
}

/** The week poll reader and writer as the events owner builds them over the app client. */
const weekPolls = () => integrationOwners().events.weekPolls;
const weekPollWriter = () => integrationOwners().events.weekPollWriter;

function tiebreakers() {
  return calledVia(new SlotTiebreakerService({ years: integrationAdapters().championshipYears, eventResults: integrationEventResults(), slots: createSlotTiebreakerReader(integrationAdapters()), games: integrationOwners().events.slotTiebreakers, eventRows: integrationAdapters(getAppPrisma()).sportEvents, findings: integrationSyncFindings(), domainEvents: testDomainEvents(), now: () => POLL_OUT }), { refreshHeld: viaJobUnit });
}

async function storedTiebreaker(sportEventSlotId: string): Promise<string | null> {
  return (await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: sportEventSlotId }, select: { tiebreakerGameId: true } })).tiebreakerGameId;
}

describe('the weekly poll\'s size', () => {
  it('is 25 for the college football feed and none for a feed that sends no poll', async () => {
    const leagues = await getPrisma().providerLeague.findMany({ where: { code: { in: ['ncaaf', 'nfl'] } }, select: { code: true, pollRankCount: true } });
    expect(Object.fromEntries(leagues.map((league) => [league.code, league.pollRankCount]))).toEqual({ ncaaf: 25, nfl: null });
  });

  it('LeaguePollSizes reads nothing for no leagues, and none for a Season that does not exist', async () => {
    const { leaguePollSizes } = integrationAdapters();

    expect(await leaguePollSizes.ofLeagues([])).toEqual(new Map());
    expect(await leaguePollSizes.ofSeason(randomUUID())).toBeNull();
  });

  it('LeaguePollSizes reads a league\'s and its Season\'s poll size from the league\'s selected events feed, and none for a league with no feed', async () => {
    const polled = await week({ polled: true });
    const unpolled = await week({ polled: false });
    const { leaguePollSizes } = integrationAdapters();

    expect(await leaguePollSizes.ofLeagues([polled.sportLeague.id, unpolled.sportLeague.id])).toEqual(new Map([[polled.sportLeague.id, 25]]));
    expect(await leaguePollSizes.ofSeason(polled.sportLeagueSeasonId)).toBe(25);
    expect(await leaguePollSizes.ofSeason(unpolled.sportLeagueSeasonId)).toBeNull();
  });
});

describe('PrismaSportLeagueRepository.findEventsProviderLeagueIds', () => {
  it('names the provider league each league\'s events come from, and leaves out a league with no selected events feed and one not asked about', async () => {
    const polled = await week({ polled: true });
    const unfed = await week({ polled: false });
    await week({ polled: true });
    const sportLeagues = integrationAdapters(getAppPrisma()).sportLeagues;

    expect(await sportLeagues.findEventsProviderLeagueIds([polled.sportLeague.id, unfed.sportLeague.id])).toEqual(new Map([[polled.sportLeague.id, NCAAF_PROVIDER_LEAGUE_ID]]));
    expect(await sportLeagues.findEventsProviderLeagueIds([])).toEqual(new Map());
  });

  it('LeaguePollSizes.ofLeagues costs the same statements for two leagues as for six', async () => {
    const leagues = await Promise.all(Array.from({ length: 6 }, () => week({ polled: true })));
    const ids = leagues.map((each) => each.sportLeague.id);
    const { leaguePollSizes } = integrationAdapters();

    const two = await recordStatements(() => leaguePollSizes.ofLeagues(ids.slice(0, 2)));
    const six = await recordStatements(() => leaguePollSizes.ofLeagues(ids));

    expect(six.result.size).toBe(6);
    expect(six.statements.length).toBe(two.statements.length);
    // One statement each for the leagues' sync rows, the mappings they name and the provider leagues.
    expectAtMostStatements(six.statements, 3);
  });
});

describe('PrismaSportLeagueSeasonRepository.findEventsProviderLeagueIdOfSeason', () => {
  it('names the provider league the Season\'s league takes its events from, and none for a league with no selected events feed or a Season that does not exist', async () => {
    const polled = await week({ polled: true });
    const unfed = await week({ polled: false });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    expect(await seasons.findEventsProviderLeagueIdOfSeason(polled.sportLeagueSeasonId)).toBe(NCAAF_PROVIDER_LEAGUE_ID);
    expect(await seasons.findEventsProviderLeagueIdOfSeason(unfed.sportLeagueSeasonId)).toBeNull();
    expect(await seasons.findEventsProviderLeagueIdOfSeason(randomUUID())).toBeNull();
  });
});

describe('PrismaProviderSettingsRepository.findPollRankCounts', () => {
  it('reads the poll size of each provider league that sends a poll, and leaves out a feed that sends none, a provider league that does not exist and one not asked about', async () => {
    const nfl = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: 'nfl' }, select: { id: true } });
    const providers = integrationOwners().ingestion.providerSettings;

    expect(await providers.findPollRankCounts([NCAAF_PROVIDER_LEAGUE_ID, nfl.id, randomUUID()])).toEqual(new Map([[NCAAF_PROVIDER_LEAGUE_ID, 25]]));
    expect(await providers.findPollRankCounts([nfl.id])).toEqual(new Map());
    expect(await providers.findPollRankCounts([])).toEqual(new Map());
  });
});

describe('PrismaContestRepository.findUnfinishedRankedContests', () => {
  it('lists a league\'s set up, open and live ranked pick\'em contests with their top N, and leaves out a final one, one counting every game and another league\'s', async () => {
    const prisma = getPrisma();
    const polled = await week({ polled: true });
    const other = await week({ polled: true });
    const contest = (name: string, status: ContestStatus, rankedTopN: number | null, of = polled) =>
      createPickEmContestRow(prisma, { sportLeagueId: of.sportLeague.id, sportLeagueSeasonId: of.sportLeagueSeasonId, name, status, rankedTopN });
    const open = await contest('Open Top 25', ContestStatus.OPEN, 25);
    const live = await contest('Live Top 10', ContestStatus.ACTIVE, 10);
    const draft = await contest('Draft Top 25', ContestStatus.DRAFT, 25);
    await contest('Final Top 25', ContestStatus.COMPLETED, 25);
    await contest('Open Every Game', ContestStatus.OPEN, null);
    await contest('Other League Top 25', ContestStatus.OPEN, 25, other);

    expect(await integrationAdapters().contests.findUnfinishedRankedContests(polled.sportLeague.id)).toEqual([
      { id: draft.id, name: 'Draft Top 25', rankedTopN: 25 },
      { id: live.id, name: 'Live Top 10', rankedTopN: 10 },
      { id: open.id, name: 'Open Top 25', rankedTopN: 25 },
    ]);
  });
});

describe('PrismaWeekPollReader.findForEvents', () => {
  it('reads nothing for no events', async () => {
    expect(await weekPolls().findForEvents([])).toEqual([]);
  });

  it('reads a week\'s stored poll by the event\'s field rows, set when it was stored, and nothing for a week whose poll has not arrived', async () => {
    const { event, seasonSlotId, fieldRow, storePoll } = await week({ polled: true });
    const reader = weekPolls();
    expect(await reader.findForEvents([event.id])).toEqual([]);

    await storePoll([[0, 7], [3, 24]]);

    expect(await reader.findForEvents([event.id])).toEqual([{ seasonSlotId, setAt: POLL_OUT, ranks: new Map([[fieldRow(0), 7], [fieldRow(3), 24]]) }]);
  });
});

describe('PrismaWeekPollReader.findForEvents, a poll\'s edges', () => {
  it('is set at its earliest row, and leaves out a ranked team that is not in the event\'s field', async () => {
    const { event, sportLeague, seasonSlotId, fieldRow, storePoll } = await week({ polled: true });
    await storePoll([[0, 3]]);
    const outsider = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: 'Team E', participantType: 'TEAM' } });
    await getPrisma().sportLeagueSeasonCompetitionSlotPollRank.create({ data: { seasonSlotId, participantId: outsider.id, rank: 9, createdAt: new Date(POLL_OUT.getTime() - 60_000) } });

    expect(await weekPolls().findForEvents([event.id]))
      .toEqual([{ seasonSlotId, setAt: new Date(POLL_OUT.getTime() - 60_000), ranks: new Map([[fieldRow(0), 3]]) }]);
  });
});

describe('PrismaWeekPollReader.findPolledSeasonSlotIds', () => {
  it('names the Season slots asked about that hold a stored poll, and leaves out one whose poll has not arrived and one not asked about', async () => {
    const polled = await week({ polled: true });
    const waiting = await week({ polled: true });
    const notAsked = await week({ polled: true });
    await polled.storePoll([[0, 1]]);
    await notAsked.storePoll([[0, 1]]);
    const reader = weekPolls();

    expect(await reader.findPolledSeasonSlotIds([polled.seasonSlotId, waiting.seasonSlotId])).toEqual(new Set([polled.seasonSlotId]));
    expect(await reader.findPolledSeasonSlotIds([])).toEqual(new Set());
  });
});

const NO_FILLS = { at: new Date('2026-10-01T00:00:00Z'), effects: [] };

describe('PrismaWeekPollWriter.writeWeekPolls (#2165)', () => {
  const ranksOf = (seasonSlotId: string) => getPrisma().sportLeagueSeasonCompetitionSlotPollRank.findMany({
    where: { seasonSlotId }, select: { participantId: true, rank: true, createdAt: true }, orderBy: { rank: 'asc' },
  });

  it('stores every rank of each week\'s poll at one moment, answering the Season slots stored', async () => {
    const first = await week({ polled: true });
    const second = await week({ polled: true });
    const team = (of: typeof first, index: number) => expectDefined(of.teams[index], 'team').id;

    const stored = await asWriteRoute(() => weekPollWriter().writeWeekPolls([
      { seasonSlotId: first.seasonSlotId, ranks: [{ participantId: team(first, 2), rank: 1 }, { participantId: team(first, 0), rank: 2 }] },
      { seasonSlotId: second.seasonSlotId, ranks: [{ participantId: team(second, 1), rank: 1 }] },
    ], NO_FILLS));

    expect(new Set(stored)).toEqual(new Set([first.seasonSlotId, second.seasonSlotId]));
    const rows = await ranksOf(first.seasonSlotId);
    expect(rows.map((row) => [row.participantId, row.rank])).toEqual([[team(first, 2), 1], [team(first, 0), 2]]);
    expect(new Set([...rows, ...(await ranksOf(second.seasonSlotId))].map((row) => row.createdAt.getTime())).size).toBe(1);
  });

  it('[leaves-others] leaves a week\'s stored poll as it is and writes no poll with no rank, storing only the other weeks', async () => {
    const held = await week({ polled: true });
    const empty = await week({ polled: true });
    const fresh = await week({ polled: true });
    await held.storePoll([[0, 1]]);
    const before = await ranksOf(held.seasonSlotId);

    const stored = await asWriteRoute(() => weekPollWriter().writeWeekPolls([
      { seasonSlotId: held.seasonSlotId, ranks: [{ participantId: expectDefined(held.teams[1], 'team').id, rank: 1 }] },
      { seasonSlotId: empty.seasonSlotId, ranks: [] },
      { seasonSlotId: fresh.seasonSlotId, ranks: [{ participantId: expectDefined(fresh.teams[3], 'team').id, rank: 4 }] },
    ], NO_FILLS));

    expect(stored).toEqual([fresh.seasonSlotId]);
    expect(await ranksOf(held.seasonSlotId)).toEqual(before);
    expect(await ranksOf(empty.seasonSlotId)).toEqual([]);
    expect((await ranksOf(fresh.seasonSlotId)).map((row) => row.rank)).toEqual([4]);
  });

  it('[leaves-others] writes nothing and answers no week when every week given already holds its poll', async () => {
    const held = await week({ polled: true });
    await held.storePoll([[0, 1]]);
    const before = await ranksOf(held.seasonSlotId);

    const stored = await asWriteRoute(() => weekPollWriter().writeWeekPolls([
      { seasonSlotId: held.seasonSlotId, ranks: [{ participantId: expectDefined(held.teams[2], 'team').id, rank: 1 }] },
    ], NO_FILLS));

    expect(stored).toEqual([]);
    expect(await ranksOf(held.seasonSlotId)).toEqual(before);
  });

  it('writes nothing for no polls', async () => {
    await expect(asWriteRoute(() => weekPollWriter().writeWeekPolls([], NO_FILLS))).resolves.toEqual([]);
  });
});

describe('PrismaContestRepository.findRankedWeeksPastRemoval (#3898)', () => {
  /** A pick'em on the week, ranked (top 25) or counting every game, and an entry on it when `entered`. */
  async function pickEmOn(at: Awaited<ReturnType<typeof week>>, rankedTopN: number | null, { entered = false } = {}) {
    const contest = await createPickEmContestRow(getPrisma(), { sportLeagueId: at.sportLeague.id, sportLeagueSeasonId: at.sportLeagueSeasonId, name: 'Week 3', status: ContestStatus.OPEN, rankedTopN, seasonSlotIds: [at.seasonSlotId] });
    if (entered) {
      const { leagueId } = await getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id }, select: { leagueId: true } });
      const { user } = await createTestUser();
      const squad = await getPrisma().squad.create({ data: { leagueId, createdBy: user.id, name: `Entered ${randomUUID().slice(0, 8)}` } });
      const entry = await getPrisma().contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Entry 1' } });
      const covered = await getPrisma().contestSeasonSlot.findFirstOrThrow({ where: { contestId: contest.id }, select: { id: true } });
      await getPrisma().contestEntrySlot.create({ data: { contestId: contest.id, contestEntryId: entry.id, contestSeasonSlotId: covered.id } });
    }
  }
  const BEFORE_LOCK = new Date('2027-09-18T15:00:00.000Z');
  const AFTER_LOCK = new Date('2027-09-18T17:00:00.000Z');

  it('names a week once a ranked contest on it holds an entry or has locked, and not a week whose ranked contest is unlocked and unentered, nor one with only a contest counting every game', async () => {
    const entered = await week({ polled: true });
    const free = await week({ polled: true });
    const unranked = await week({ polled: true });
    await pickEmOn(entered, 25, { entered: true });
    await pickEmOn(free, 25);
    await pickEmOn(unranked, null, { entered: true });
    const reader = integrationAdapters().contests;
    const ids = [entered, free, unranked].map(({ sportLeagueSeasonId, seasonSlotId }) => ({ sportLeagueSeasonId, seasonSlotId }));

    expect(await reader.findRankedWeeksPastRemoval(ids, BEFORE_LOCK)).toEqual(new Set([entered.seasonSlotId]));
    expect(await reader.findRankedWeeksPastRemoval(ids, AFTER_LOCK)).toEqual(new Set([entered.seasonSlotId, free.seasonSlotId]));
  });

  it('reads nothing for no weeks', async () => {
    await expect(integrationAdapters().contests.findRankedWeeksPastRemoval([], AFTER_LOCK)).resolves.toEqual(new Set());
  });
});

describe('PrismaWeekPollWriter.clearWeekPoll (#3898)', () => {
  const ranksOf = (seasonSlotId: string) => getPrisma().sportLeagueSeasonCompetitionSlotPollRank.findMany({
    where: { seasonSlotId }, select: { participantId: true, rank: true }, orderBy: [{ rank: 'asc' }, { participantId: 'asc' }],
  });

  it('[leaves-others] deletes every rank of the week\'s poll and leaves another week\'s poll as it was', async () => {
    const cleared = await week({ polled: true });
    const other = await week({ polled: true });
    await cleared.storePoll([[0, 1], [1, 2], [2, 2]]);
    await other.storePoll([[0, 1], [1, 2]]);
    const othersBefore = await ranksOf(other.seasonSlotId);

    await asWriteRoute(() => weekPollWriter().clearWeekPoll(cleared.seasonSlotId));

    expect(await ranksOf(cleared.seasonSlotId)).toEqual([]);
    expect(await ranksOf(other.seasonSlotId)).toEqual(othersBefore);
    expect(othersBefore).toHaveLength(2);
  });
});

describe('PrismaContestRepository.lockRankedContestsOfWeek (#3908)', () => {
  it('takes the row locks of the week\'s ranked contests, waiting for a writer that holds one, and none of a contest counting every game', async () => {
    const at = await week({ polled: true });
    const ranked = await createPickEmContestRow(getPrisma(), { sportLeagueId: at.sportLeague.id, sportLeagueSeasonId: at.sportLeagueSeasonId, name: 'Top 25', status: ContestStatus.OPEN, rankedTopN: 25, seasonSlotIds: [at.seasonSlotId] });
    const unranked = await createPickEmContestRow(getPrisma(), { sportLeagueId: at.sportLeague.id, sportLeagueSeasonId: at.sportLeagueSeasonId, name: 'Every game', status: ContestStatus.OPEN, rankedTopN: null, seasonSlotIds: [at.seasonSlotId] });
    const writer = integrationAdapters().contests;
    const lockWeek = () => asWriteRoute(() => writer.lockRankedContestsOfWeek({ sportLeagueSeasonId: at.sportLeagueSeasonId, seasonSlotId: at.seasonSlotId }));

    await expect(waitsBehind(getPrisma(), holdContestLocks(getPrisma(), [ranked.id]), lockWeek)).resolves.toBeUndefined();

    const holdingUnranked = holdContestLocks(getPrisma(), [unranked.id]);
    await holdingUnranked.ready;
    try {
      await expect(lockWeek()).resolves.toBeUndefined();
    } finally {
      await holdingUnranked.release();
    }
  });

  it('locks nothing on a week no ranked contest runs on', async () => {
    const at = await week({ polled: true });
    await expect(asWriteRoute(() => integrationAdapters().contests.lockRankedContestsOfWeek({ sportLeagueSeasonId: at.sportLeagueSeasonId, seasonSlotId: at.seasonSlotId }))).resolves.toBeUndefined();
  });
});

describe('a polled week\'s tiebreaker game', () => {
  it('is not chosen while the week\'s poll is awaited, and is then the latest game with a ranked team', async () => {
    const { event, gameOf, slot, storePoll } = await week({ polled: true });

    expect(await tiebreakers().refreshHeld([event.id])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
    expect(await storedTiebreaker(slot.id)).toBeNull();

    // Only the noon game has a ranked team, so it is chosen over the later night game.
    await storePoll([[1, 12]]);
    await tiebreakers().refreshHeld([event.id]);

    expect(await storedTiebreaker(slot.id)).toBe(gameOf(0));
  });

  it('is the week\'s last kickoff straight away in a league whose feed sends no poll', async () => {
    const { event, gameOf, slot } = await week({ polled: false });

    await tiebreakers().refreshHeld([event.id]);

    expect(await storedTiebreaker(slot.id)).toBe(gameOf(1));
  });
});

describe('the tiebreaker rule run again on a polled week', () => {
  const refreshAt = (now: Date) => calledVia(new SlotTiebreakerService({ years: integrationAdapters().championshipYears, eventResults: integrationEventResults(), slots: createSlotTiebreakerReader(integrationAdapters()), games: integrationOwners().events.slotTiebreakers, eventRows: integrationAdapters(getAppPrisma()).sportEvents, findings: integrationSyncFindings(), domainEvents: testDomainEvents(), now: () => now }), { refreshHeld: viaJobUnit });

  it('[run-twice] a second refresh after the week\'s last kickoff was chosen chooses nothing again and queues no second rebuild', async () => {
    const { event, gameOf, slot } = await week({ polled: false });
    await expect(refreshAt(POLL_OUT).refreshHeld([event.id])).resolves.toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [event.id] });
    expect(await storedTiebreaker(slot.id)).toBe(gameOf(1));

    await expect(expectSecondRunWritesNothing(() => refreshAt(POLL_OUT).refreshHeld([event.id]))).resolves.toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
  });

  it('[late-data] waits for the week\'s poll, choosing nothing and writing nothing while it is awaited, chooses among the ranked games once it lands, and then writes nothing more', async () => {
    const { event, gameOf, slot, storePoll } = await week({ polled: true });

    await expect(expectSecondRunWritesNothing(() => refreshAt(POLL_OUT).refreshHeld([event.id]))).resolves.toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
    expect(await storedTiebreaker(slot.id)).toBeNull();

    await storePoll([[1, 12]]);
    await expect(refreshAt(POLL_OUT).refreshHeld([event.id])).resolves.toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [event.id] });
    expect(await storedTiebreaker(slot.id)).toBe(gameOf(0));
    await expect(expectSecondRunWritesNothing(() => refreshAt(POLL_OUT).refreshHeld([event.id]))).resolves.toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
  });

  it('[late-data] stops waiting once the poll is overdue, an hour before the week\'s first kickoff, and chooses the last kickoff among every game', async () => {
    const { event, gameOf, slot } = await week({ polled: true });
    const overdue = new Date(SATURDAY_NOON.getTime() - 60 * 60_000);

    await expect(refreshAt(overdue).refreshHeld([event.id])).resolves.toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [event.id] });
    expect(await storedTiebreaker(slot.id)).toBe(gameOf(1));
    await expect(expectSecondRunWritesNothing(() => refreshAt(overdue).refreshHeld([event.id]))).resolves.toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
  });
});

describe('a pick\'em\'s picks against its week\'s stored poll (#2685)', () => {
  /** An open pick'em on the polled week, its top 25 or every game, with one team's entry and its owner. */
  async function rankedPool({ rankedTopN }: { rankedTopN: number | null } = { rankedTopN: 25 }) {
    const prisma = getPrisma();
    const fixture = await week({ polled: true });
    const seeded = await seedLeagueWithTeams(1);
    const squad = expectDefined(seeded.squads[0]);
    const created = await prisma.contest.create({
      data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [fixture.event.id])), name: 'Top 25', status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
    });
    const templateId = await fixtureTemplateId(prisma, { sportLeagueId: fixture.sportLeague.id, contestType: ContestType.PICK_EM });
    await prisma.contestConfiguration.create({
      data: {
        contestId: created.id, templateId, scoringConfigurationId: await scoringConfigurationIdWithTiebreaker(prisma, { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 }, PICK_EM_SCORING),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN }),
      },
    });
    const contest = expectDefined(await integrationAdapters().contests.findWithDrawById(created.id));
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: entrySlotIdsOf(contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId })) } },
    });
    const owner = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
    const matchOf = async (index: number) => (await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: fixture.gameOf(index) }, select: { sportEventRoundMatchId: true } })).sportEventRoundMatchId;
    const input = { contestId: contest.id, entryId: entry.id, contestSeasonSlotId: expectDefined(contest.coveredSlots[0]).contestSeasonSlotId, actorUserId: owner.userId };
    /** Saves a pick of `team` (by its index: A, B, C, D) to win game `index` (0: A v B, 1: C v D). */
    const pick = async (index: number, team: number) => predictionService().saveGamePicks({
      ...input,
      picks: [{ sportEventRoundMatchId: await matchOf(index), sportEventParticipantId: fixture.fieldRow(team), fedSeasonSeatId: null, confidence: null }],
    });
    const savedPicks = () => prisma.contestEntryRoundMatchPrediction.count({ where: { contestEntryId: entry.id } });
    return { ...fixture, input, pick, savedPicks };
  }

  it('refuses every pick with 409 PREDICTION_SLATE_NOT_SET while the week\'s poll is awaited, and saves none', async () => {
    const pool = await rankedPool();

    await expect(pool.pick(0, 0)).rejects.toMatchObject({ code: 'PREDICTION_SLATE_NOT_SET' });
    expect(await pool.savedPicks()).toBe(0);
  });

  it('takes a pick on a game with a ranked team once the poll is in, and refuses one on a game with none with 422 PREDICTION_GAME_NOT_IN_SLATE', async () => {
    const pool = await rankedPool();
    // Team A is ranked 5th; neither C nor D is ranked.
    await pool.storePoll([[0, 5]]);

    await expect(pool.pick(0, 0)).resolves.toBeDefined();
    await expect(pool.pick(1, 2)).rejects.toMatchObject({ code: 'PREDICTION_GAME_NOT_IN_SLATE' });
    expect(await pool.savedPicks()).toBe(1);
  });

  it('holds the submit of a week picked in full while the poll is awaited, since the tiebreaker takes no guess yet, and takes guess and submit once the poll is in (#4753)', async () => {
    const pool = await rankedPool({ rankedTopN: null });
    await tiebreakers().refreshHeld([pool.event.id]);
    await pool.pick(0, 0);

    expect(await pool.pick(1, 2)).toMatchObject({ pickedCount: 2, tiebreakerRefusal: TiebreakerGuessRefusal.GAME_NOT_SET, submitRefusal: PicksSubmitRefusal.TIEBREAKER_NOT_SET });

    await pool.storePoll([[0, 5]]);
    await tiebreakers().refreshHeld([pool.event.id]);
    expect(await predictionService().getGamePicks(pool.input)).toMatchObject({ tiebreakerRefusal: null, submitRefusal: null });
    await expect(predictionService().submitGamePicks({ ...pool.input, tiebreakerValue: 41 })).resolves.toMatchObject({ status: ContestEntryStatus.SUBMITTED });
  });
});
