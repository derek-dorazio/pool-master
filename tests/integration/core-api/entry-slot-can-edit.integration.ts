/**
 * #4110: one rule for "may this viewer still change this slot's picks", over HTTP against Postgres.
 * For each reason a pick save refuses, and for each state it accepts, the entry's slot row
 * (`editRefusal`, null when it accepts), the pick screen's own answer (`canEdit` or `acceptsPicks`) and the contest's
 * `isPickingOver` agree with what the save then does, and the viewer's own entries (#4148) name the
 * first slot of a live weekly contest whose picks can change.
 */
import {
  ContestEntryStatus,
  contestEntryStatusMoveTo,
  ContestStatus,
  ContestType,
  LeagueStatus,
  MatchStatus,
  PickEmMode,
  SportEventStatus,
  TiebreakerKind,
  picksSlotBySlot,
  type ContestRules,
} from '@poolmaster/shared/domain';
import { ContestEntryDetailResponseSchema, ContestResponseSchema, GamePicksResponseSchema, MyContestEntryListResponseSchema, SelectionStateResponseSchema } from '@poolmaster/shared/dto';
import { rowLocksOver } from '../../support/lock-code';
import { PrismaContestEntryRoundMatchPredictionRepository } from '../../../packages/core-api/src/adapters';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { readLeaderboardCacheMaxStaleMs } from '../../../packages/core-api/src/modules/contests/leaderboard-cache';
import { contestOnEvents, contestTemplateId, entrySlotIdsOfRow, entrySlotsCreate } from '../../support/contest-rows';
import { FED_FACTS } from '../../support/fed-facts';
import { expectDefined } from '../../support/expect-defined';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { recordFinal, rowSideTeam, testMatchResults } from '../../support/match-rows';
import { writePicks } from '../../support/prediction-writes';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { newScoringConfigurationId, PICK_EM_SCORING, scoringConfigurationIdWithTiebreaker, templateScoringConfigurationId } from '../../support/scoring-configuration';
import { authHeaders, cleanupTestData, getApp, getAppPrisma, getPrisma, integrationEventDerivations, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders } from '../helpers';
import { recordStatements } from '../statement-log';
import { DAY, HOUR, okBody, seedEventWithField, seedFootballWeek, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const AHEAD = 2 * DAY;
/** From now to a week's first kickoff, its second game an hour after: the first game locked and the second not. */
const BETWEEN_GAMES = -HOUR / 2;
const ALL_PLAYED = -3 * HOUR;
/** Past the longest a kept board is sent after a result moves it. */
const LONGEST_HOLD_MS = readLeaderboardCacheMaxStaleMs({}) + 1000;

type GamePickType = typeof ContestType.PICK_EM | typeof ContestType.SURVIVOR | typeof ContestType.BRACKET;
const RULES: Record<GamePickType, ContestRules> = {
  [ContestType.PICK_EM]: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
  [ContestType.SURVIVOR]: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: false },
  [ContestType.BRACKET]: { contestType: ContestType.BRACKET },
};

const RANKED: ContestRules = { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: 25 };

interface GamePickState {
  contestType: GamePickType;
  status?: ContestStatus;
  /** Each week, in order: when it starts, how many of its two games are played (the home team winning). */
  weeks: readonly { startsIn: number; played?: number }[];
  /** Whether the entry submitted every week, picking this side of each week's first game (every game outside survivor). */
  submitted?: { side: number };
  leagueStatus?: LeagueStatus;
  /** Whether its slots and games have no lock yet, as a round not dated has none. */
  noLockYet?: boolean;
  /** What became of the first week's first game after its picks were in, its picks not yet voided. */
  firstGame?: typeof MatchStatus.CANCELLED | typeof MatchStatus.POSTPONED;
  /** Whether the feed has postponed every game of the first week. */
  firstWeekPostponed?: boolean;
  /** Whether another team of the league asks. */
  asOther?: boolean;
  /** A ranked pick'em (#4137): the games of each week, by place, its poll ranks a team of; 'NO_POLL' while the poll is awaited. */
  ranked?: readonly number[] | 'NO_POLL';
  /** Whether a ranked contest takes a tiebreaker, its game the week's last. */
  tiebreaker?: boolean;
  /** Whether the save changes the tiebreaker's guess, and no pick. */
  savesTiebreaker?: boolean;
}

/** What every answer to "can this slot's picks change" says, and what a save of the slot's last game then does. */
interface Answers {
  slot: boolean;
  pickScreen: boolean;
  save: string;
}

const json = async (method: 'GET' | 'PUT', url: string, headers: Record<string, string>, payload?: Record<string, unknown>) => (
  getApp().inject({ method, url, headers: payload === undefined ? withoutJsonBodyHeaders(headers) : headers, ...(payload === undefined ? {} : { payload }) }));

/** The user who asks: the team's member, a commissioner too where the contest is in Set up, which only commissioners see. */
async function viewerOn(squad: { leagueId: string; createdBy: string }, contestStatus: string) {
  const prisma = getPrisma();
  if (contestStatus === ContestStatus.DRAFT) {
    await prisma.leagueMembership.updateMany({ where: { leagueId: squad.leagueId, userId: squad.createdBy }, data: { role: 'COMMISSIONER' } });
  }
  return prisma.user.findUniqueOrThrow({ where: { id: squad.createdBy } });
}

async function clearLocks(sportEventIds: string[]) {
  const prisma = getPrisma();
  await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: { in: sportEventIds } } }, data: { locksAt: null, lockSource: null } });
  await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: { in: sportEventIds } }, data: { locksAt: null, lockSource: null } });
}

/** The contest's scoring: its template's, or for a ranked pick'em one with the tiebreaker the case names. */
async function scoringOf({ ranked, tiebreaker }: GamePickState, templateId: string): Promise<string> {
  const prisma = getPrisma();
  if (ranked === undefined) return templateScoringConfigurationId(prisma, templateId);
  return tiebreaker === true
    ? scoringConfigurationIdWithTiebreaker(prisma, { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 200 }, PICK_EM_SCORING)
    : newScoringConfigurationId(prisma, PICK_EM_SCORING);
}

/** Each week's poll, ranking the home team of each named game of it, as the sync stores it. */
async function storePolls(season: readonly Awaited<ReturnType<typeof seedFootballWeek>>[], ranked: readonly number[]) {
  const prisma = getPrisma();
  for (const { event, games } of season) {
    const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    for (const [index, place] of ranked.entries()) {
      const team = await prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: expectDefined(rowSideTeam(expectDefined(games[place]), HOME_SIDE)) }, select: { participantId: true } });
      await prisma.sportLeagueSeasonCompetitionSlotPollRank.create({ data: { seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId, participantId: team.participantId, rank: index + 1 } });
    }
  }
}

async function seedGamePicks(state: GamePickState) {
  const prisma = getPrisma();
  const { contestType } = state;
  const seeded = await seedLeagueWithTeams(2);
  const season: Awaited<ReturnType<typeof seedFootballWeek>>[] = [];
  for (const { startsIn, played = 0 } of state.weeks) {
    season.push(await seedFootballWeek({
      games: 2,
      startDate: new Date(Date.now() + startsIn),
      status: startsIn > 0 ? SportEventStatus.SCHEDULED : SportEventStatus.IN_PROGRESS,
      played,
      ...(contestType === ContestType.BRACKET ? { rounds: 2, final: true } : {}),
      sportLeagueSeasonId: season[0]?.event.sportLeagueSeasonId,
    }));
  }
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id, ...(await contestOnEvents(prisma, season.map(({ event }) => event.id))),
      name: `Can edit ${seeded.suffix}`, status: state.status ?? ContestStatus.ACTIVE, contestType,
    },
  });
  const templateId = await contestTemplateId(prisma, contest.id);
  await prisma.contestConfiguration.create({
    data: { contestId: contest.id, templateId, scoringConfigurationId: await scoringOf(state, templateId), rulesConfigurationId: await newRulesConfigurationId(prisma, state.ranked === undefined ? RULES[contestType] : RANKED) },
  });
  const [squad, otherSquad] = seeded.squads;
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: expectDefined(squad).id, entryNumber: 1, name: 'Mine', slots: await entrySlotsCreate(prisma, contest.id) },
  });
  const slotIds = await entrySlotIdsOfRow(prisma, contest.id);
  const { ranked, submitted } = state;
  if (ranked !== undefined && ranked !== 'NO_POLL') await storePolls(season, ranked);
  if (submitted !== undefined) {
    for (const [index, week] of season.entries()) {
      await writePicks(new PrismaContestEntryRoundMatchPredictionRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), {
        contestEntryId: entry.id, sportEventId: week.event.id, contestSeasonSlotId: expectDefined(slotIds[index]),
        saves: (contestType === ContestType.SURVIVOR ? week.games.slice(0, 1) : week.games).map((game) => ({
          sportEventRoundMatchId: game.id, sportEventParticipantId: expectDefined(rowSideTeam(game, submitted.side)), fedSeasonSeatId: null, sideNumber: submitted.side, confidence: null,
        })),
        clearedMatchIds: [], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at: new Date(week.event.startDate.getTime() - HOUR),
      });
    }
  }
  if (submitted !== undefined && contestType !== ContestType.SURVIVOR) await prisma.contestEntrySlot.updateMany({ where: { contestEntryId: entry.id }, data: { tiebreakerValue: 41 } });
  if (state.noLockYet === true) await clearLocks(season.map(({ event }) => event.id));
  if (state.firstGame !== undefined) {
    const called = expectDefined(season[0]?.games[0]).id;
    await prisma.sportEventRoundMatch.update({ where: { id: called }, data: { status: state.firstGame } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: called }, data: { status: state.firstGame } });
  }
  if (state.firstWeekPostponed === true) {
    const matchIds = expectDefined(season[0]).games.map(({ id }) => id);
    await prisma.sportEventRoundMatch.updateMany({ where: { id: { in: matchIds } }, data: { status: MatchStatus.POSTPONED } });
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: { in: matchIds } }, data: { status: MatchStatus.POSTPONED } });
  }
  if (state.leagueStatus !== undefined) await prisma.league.update({ where: { id: seeded.league.id }, data: { status: state.leagueStatus } });
  const viewer = await viewerOn(expectDefined(state.asOther === true ? otherSquad : squad), contest.status);
  const headers = authHeaders(viewer.id, viewer.email);

  const entriesUrl = `/api/v1/leagues/${seeded.league.id}/contests/my-entries`;
  const isPickingOver = async () => okBody(await json('GET', `/api/v1/contests/${contest.id}`, headers), ContestResponseSchema).contest.isPickingOver;
  /** The slot the viewer's own entries list names for this entry, by its week's place; null for none, or for an entry not theirs. */
  const listedWeek = async (): Promise<number | null> => {
    const { entries } = okBody(await json('GET', entriesUrl, headers), MyContestEntryListResponseSchema);
    const named = entries.find(({ id }) => id === entry.id)?.openPickSlot?.contestSeasonSlotId;
    return named === undefined ? null : slotIds.indexOf(named);
  };
  /** The first slot whose picks the entry's own page says can change; null for none. */
  const firstEditableWeek = async (): Promise<number | null> => {
    const { slots } = okBody(await json('GET', `/api/v1/contests/${contest.id}/entries/${entry.id}`, headers), ContestEntryDetailResponseSchema).entry;
    const week = slotIds.findIndex((slotId) => slots.find((slot) => slot.contestSeasonSlotId === slotId)?.editRefusal === null);
    return week === -1 ? null : week;
  };
  const answers = async (weekIndex: number): Promise<Answers> => {
    const slotId = expectDefined(slotIds[weekIndex]);
    const week = expectDefined(season[weekIndex]);
    const { entry: detail } = okBody(await json('GET', `/api/v1/contests/${contest.id}/entries/${entry.id}`, headers), ContestEntryDetailResponseSchema);
    const url = `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${slotId}/game-picks`;
    const sheet = okBody(await json('GET', url, headers), GamePicksResponseSchema);
    const lastGame = expectDefined(week.games.at(-1));
    const saved = await json('PUT', url, headers, state.savesTiebreaker === true
      ? { picks: [], tiebreakerValue: 45 }
      : { picks: [{ sportEventRoundMatchId: lastGame.id, sportEventParticipantId: expectDefined(rowSideTeam(lastGame, HOME_SIDE)), confidence: null }] });
    return {
      slot: expectDefined(detail.slots.find((slot) => slot.contestSeasonSlotId === slotId)).editRefusal === null,
      pickScreen: sheet.canEdit,
      save: saved.statusCode === 200 ? 'SAVED' : saved.json<{ error: { code: string } }>().error.code,
    };
  };
  const isWeekly = contest.status === ContestStatus.ACTIVE && picksSlotBySlot(contest);
  return { answers, isPickingOver, listedWeek, firstEditableWeek, isWeekly, season, entriesUrl, contestUrl: `/api/v1/contests/${contest.id}`, entryUrl: `/api/v1/contests/${contest.id}/entries/${entry.id}`, headers };
}

const CAN_EDIT: Answers = { slot: true, pickScreen: true, save: 'SAVED' };
const refused = (save: string): Answers => ({ slot: false, pickScreen: false, save });
const { PICK_EM, SURVIVOR, BRACKET } = ContestType;

describe('an entry\'s slot says its picks can change exactly when the game pick save accepts one (#4110)', () => {
  it.each<[string, GamePickState, number, Answers, boolean]>([
    ['a pick\'em week still to start', { contestType: PICK_EM, status: ContestStatus.OPEN, weeks: [{ startsIn: AHEAD }] }, 0, CAN_EDIT, false],
    ['a contest in Set up', { contestType: PICK_EM, status: ContestStatus.DRAFT, weeks: [{ startsIn: AHEAD }] }, 0, refused('CONTEST_ENTRY_LOCKED'), false],
    ['the last week of a submitted pick\'em with its first game locked and its second not', { contestType: PICK_EM, weeks: [{ startsIn: BETWEEN_GAMES }], submitted: { side: HOME_SIDE } }, 0, CAN_EDIT, false],
    ['a week left in draft at its first lock', { contestType: PICK_EM, weeks: [{ startsIn: BETWEEN_GAMES }] }, 0, refused('CONTEST_ENTRY_LOCKED'), false],
    ['a submitted week whose every game has locked', { contestType: PICK_EM, weeks: [{ startsIn: ALL_PLAYED }], submitted: { side: HOME_SIDE } }, 0, refused('PREDICTION_GAME_STARTED'), true],
    ['a later week while an earlier one is played', { contestType: PICK_EM, weeks: [{ startsIn: ALL_PLAYED }, { startsIn: AHEAD }] }, 1, CAN_EDIT, false],
    ['a final contest', { contestType: PICK_EM, status: ContestStatus.COMPLETED, weeks: [{ startsIn: AHEAD }] }, 0, refused('CONTEST_ENTRY_LOCKED'), true],
    ['another team\'s entry', { contestType: PICK_EM, weeks: [{ startsIn: AHEAD }], asOther: true }, 0, refused('ENTRY_ACCESS_DENIED'), false],
    ['a week whose games have no lock yet', { contestType: PICK_EM, status: ContestStatus.OPEN, weeks: [{ startsIn: AHEAD }], noLockYet: true }, 0, refused('PREDICTION_GAME_STARTED'), false],
    ['a contest of an inactive league', { contestType: PICK_EM, status: ContestStatus.OPEN, weeks: [{ startsIn: AHEAD }], leagueStatus: LeagueStatus.INACTIVE }, 0, refused('LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE'), false],
    ['a ranked week whose slate has all locked, a game off the slate still to come', { contestType: PICK_EM, weeks: [{ startsIn: BETWEEN_GAMES }], submitted: { side: HOME_SIDE }, ranked: [0] }, 0, refused('PREDICTION_GAME_NOT_IN_SLATE'), true],
    ['a ranked week whose slate has all locked, its tiebreaker\'s game off the slate still to come', { contestType: PICK_EM, weeks: [{ startsIn: BETWEEN_GAMES }], submitted: { side: HOME_SIDE }, ranked: [0], tiebreaker: true, savesTiebreaker: true }, 0, CAN_EDIT, false],
    ['a ranked week with a slate game still to come', { contestType: PICK_EM, weeks: [{ startsIn: BETWEEN_GAMES }], submitted: { side: HOME_SIDE }, ranked: [0, 1] }, 0, CAN_EDIT, false],
    // Open as an unranked week is, with nothing to pick until the poll says which games it picks.
    ['a ranked week still to start whose poll has not arrived', { contestType: PICK_EM, weeks: [{ startsIn: AHEAD }], ranked: 'NO_POLL' }, 0, { slot: true, pickScreen: true, save: 'PREDICTION_SLATE_NOT_SET' }, false],
    ['a survivor week whose one pick is on a game that has locked', { contestType: SURVIVOR, weeks: [{ startsIn: BETWEEN_GAMES }], submitted: { side: HOME_SIDE } }, 0, refused('PREDICTION_GAME_STARTED'), false],
    ['a survivor week whose one pick is on a game that locked and was then cancelled', { contestType: SURVIVOR, weeks: [{ startsIn: BETWEEN_GAMES }], submitted: { side: HOME_SIDE }, firstGame: MatchStatus.CANCELLED }, 0, CAN_EDIT, false],
    ['a survivor week whose one pick is on a game that locked and was then postponed, the pick not yet voided', { contestType: SURVIVOR, weeks: [{ startsIn: BETWEEN_GAMES }], submitted: { side: HOME_SIDE }, firstGame: MatchStatus.POSTPONED }, 0, CAN_EDIT, false],
    ['a survivor week after the one that put the entry out, before that week settles', { contestType: SURVIVOR, weeks: [{ startsIn: BETWEEN_GAMES, played: 1 }, { startsIn: AHEAD }], submitted: { side: AWAY_SIDE } }, 1, refused('PREDICTION_ENTRY_ELIMINATED'), false],
    ['a survivor week after one the entry survived', { contestType: SURVIVOR, weeks: [{ startsIn: BETWEEN_GAMES, played: 1 }, { startsIn: AHEAD }], submitted: { side: HOME_SIDE } }, 1, CAN_EDIT, false],
    ['a pick\'em week whose every game is postponed before its first lock', { contestType: PICK_EM, weeks: [{ startsIn: AHEAD }, { startsIn: 2 * AHEAD }], firstWeekPostponed: true }, 0, refused('PREDICTION_GAME_NOT_FOUND'), false],
    ['a survivor entry that submitted no week, once the first has locked', { contestType: SURVIVOR, weeks: [{ startsIn: ALL_PLAYED, played: 2 }, { startsIn: AHEAD }] }, 1, refused('PREDICTION_ENTRY_ELIMINATED'), false],
    ['a bracket still to start', { contestType: BRACKET, status: ContestStatus.OPEN, weeks: [{ startsIn: AHEAD }] }, 0, CAN_EDIT, false],
    ['a submitted bracket once its first game locks, its later games still to come', { contestType: BRACKET, weeks: [{ startsIn: BETWEEN_GAMES }], submitted: { side: HOME_SIDE } }, 0, refused('PREDICTION_GAME_STARTED'), true],
  ])('for %s', async (_state, state, weekIndex, expected, pickingOver) => {
    const { answers, isPickingOver, listedWeek, firstEditableWeek, isWeekly } = await seedGamePicks(state);

    expect(await isPickingOver()).toBe(pickingOver);
    // The list names a week exactly when this entry's own page says that week can change (#4148).
    expect(await listedWeek()).toBe(isWeekly ? await firstEditableWeek() : null);
    expect(await answers(weekIndex)).toEqual(expected);
  });
});

describe('the viewer\'s own entries name no week for a survivor entry its pick has just put out (#4148)', () => {
  const FAKED: Parameters<typeof jest.useFakeTimers>[0] = { doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] };

  it('names the next week while the entry is in, and none in the first read after the losing result once the kept board\'s hold has passed, though the board was kept before it', async () => {
    const { listedWeek, firstEditableWeek, season } = await seedGamePicks({ contestType: SURVIVOR, weeks: [{ startsIn: BETWEEN_GAMES }, { startsIn: AHEAD }], submitted: { side: HOME_SIDE } });
    const pickedGame = expectDefined(season[0]?.games[0]);
    expect(await listedWeek()).toBe(1);

    // The feed's final, derived as its batch derives it: the week's results version moves, and the board's key with it.
    await recordFinal(testMatchResults(getPrisma()), pickedGame.sportEventId, { roundNumber: 1, matchNumber: pickedGame.matchNumber }, { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 24 }, { sideNumber: HOME_SIDE, score: 10 }] }, FED_FACTS);
    await integrationEventDerivations().afterWrite([pickedGame.sportEventId], [EventWrite.GAME_DECIDED]);

    expect(await firstEditableWeek()).toBeNull();
    jest.useFakeTimers(FAKED);
    try {
      jest.setSystemTime(Date.now() + LONGEST_HOLD_MS);
      expect(await listedWeek()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('an entry\'s slot says its picks can change exactly when the roster pick save accepts one (#4110)', () => {
  it.each<[string, { startsInDays: number; status: ContestStatus; drawn?: boolean; noLockYet?: boolean; leagueStatus?: LeagueStatus; asOther?: boolean }, Answers]>([
    ['a lineup before its event locks', { startsInDays: 30, status: ContestStatus.OPEN }, CAN_EDIT],
    ['a lineup once its event has locked', { startsInDays: -1, status: ContestStatus.ACTIVE }, refused('CONTEST_ENTRY_LOCKED')],
    ['a contest in Set up', { startsInDays: 30, status: ContestStatus.DRAFT }, refused('CONTEST_ENTRY_LOCKED')],
    ['a drawn contest before its event starts', { startsInDays: 30, status: ContestStatus.OPEN, drawn: true }, refused('SELECTION_DEALT_BY_DRAW')],
    ['an event with no lock yet', { startsInDays: 30, status: ContestStatus.OPEN, noLockYet: true }, refused('CONTEST_ENTRY_LOCKED')],
    ['a contest of an inactive league', { startsInDays: 30, status: ContestStatus.OPEN, leagueStatus: LeagueStatus.INACTIVE }, refused('LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE')],
    ['a final contest', { startsInDays: 30, status: ContestStatus.COMPLETED }, refused('CONTEST_ENTRY_LOCKED')],
    // The room answers for its contest, whoever asks: the slot row and the save answer for the entry.
    ['another team\'s lineup', { startsInDays: 30, status: ContestStatus.OPEN, asOther: true }, { slot: false, pickScreen: true, save: 'ENTRY_ACCESS_DENIED' }],
  ])('for %s', async (_state, { startsInDays, status, drawn, noLockYet, leagueStatus, asOther }, expected) => {
    const prisma = getPrisma();
    const seeded = await seedLeagueWithTeams(2);
    const { event, field } = await seedEventWithField(4, { startsInDays, status: startsInDays > 0 ? SportEventStatus.SCHEDULED : SportEventStatus.IN_PROGRESS });
    await seedTiers(event.id, field, 2);
    const contest = await prisma.contest.create({
      data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Can edit ${seeded.suffix}`, status, contestType: ContestType.TIERED },
    });
    const templateId = await contestTemplateId(prisma, contest.id);
    await prisma.contestConfiguration.create({
      data: {
        contestId: contest.id, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
      },
    });
    const [squad, otherSquad] = seeded.squads;
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: expectDefined(squad).id, entryNumber: 1, name: 'Mine', slots: await entrySlotsCreate(prisma, contest.id) },
    });
    const viewer = await viewerOn(expectDefined(asOther === true ? otherSquad : squad), contest.status);
    if (noLockYet === true) await clearLocks([event.id]);
    if (leagueStatus !== undefined) await prisma.league.update({ where: { id: seeded.league.id }, data: { status: leagueStatus } });
    if (drawn === true) await prisma.contestDraw.create({ data: { contestId: contest.id, seed: 'seed', fieldOrder: field.map((row) => row.id), entryOrder: [entry.id] } });
    const headers = authHeaders(viewer.id, viewer.email);

    const { entry: detail } = okBody(await json('GET', `/api/v1/contests/${contest.id}/entries/${entry.id}`, headers), ContestEntryDetailResponseSchema);
    const { isPickingOver } = okBody(await json('GET', `/api/v1/contests/${contest.id}`, headers), ContestResponseSchema).contest;
    const room = okBody(await json('GET', `/api/v1/selections/${contest.id}`, headers), SelectionStateResponseSchema);
    const saved = await json('PUT', `/api/v1/selections/${contest.id}/entries/${entry.id}/picks/${expectDefined(field[0]).id}`, headers);

    expect(isPickingOver).toBe(startsInDays < 0 || drawn === true || status === ContestStatus.COMPLETED);
    expect({
      slot: expectDefined(detail.slots[0]).editRefusal === null,
      pickScreen: room.acceptsPicks,
      save: saved.statusCode === 200 ? 'SAVED' : saved.json<{ error: { code: string } }>().error.code,
    }).toEqual(expected);
  });
});

/** `count` weeks: the first under way with a game still to lock, the rest to come. */
const seasonOf = (count: number) => Array.from({ length: count }, (_week, index) => ({ startsIn: index === 0 ? BETWEEN_GAMES : index * AHEAD, played: index === 0 ? 1 : 0 }));

describe('what "can these picks change" costs a read: the same statements for a season of 18 slots as for 2 (#4110)', () => {
  it.each<[string, Omit<GamePickState, 'weeks'>, number]>([
    ['the team\'s own pick\'em entry', { contestType: PICK_EM, submitted: { side: HOME_SIDE } }, 11],
    ['the team\'s own ranked pick\'em entry', { contestType: PICK_EM, submitted: { side: HOME_SIDE }, ranked: [0, 1], tiebreaker: true }, 17],
    ['the team\'s own survivor entry', { contestType: SURVIVOR, submitted: { side: HOME_SIDE } }, 18],
    ['another team\'s survivor entry, which reads nothing to answer it', { contestType: SURVIVOR, submitted: { side: HOME_SIDE }, asOther: true }, 9],
  ])('%s', async (_entry, state, statements) => {
    const counts = [];
    for (const weeks of [2, 18]) {
      const { entryUrl, headers } = await seedGamePicks({ ...state, weeks: seasonOf(weeks) });
      await json('GET', entryUrl, headers); // The viewer's membership is cached from here.
      const { result, statements: sent } = await recordStatements(() => json('GET', entryUrl, headers));
      expect(okBody(result, ContestEntryDetailResponseSchema).entry.slots).toHaveLength(weeks);
      counts.push(sent.length);
    }
    expect(counts).toEqual([statements, statements]);
  });

  it('the team\'s own bracket, whose one slot is its event', async () => {
    const { entryUrl, headers } = await seedGamePicks({ contestType: BRACKET, status: ContestStatus.OPEN, weeks: [{ startsIn: AHEAD }] });
    await json('GET', entryUrl, headers);

    const { statements } = await recordStatements(() => json('GET', entryUrl, headers));

    expect(statements).toHaveLength(9);
  });

  it('the contest page asks whether a slot still takes picks in two statements, its games\' locks and the contest\'s rules, and only while a slot has locked and is not finished', async () => {
    const counts = [];
    for (const weeks of [seasonOf(2), seasonOf(18), [{ startsIn: AHEAD }, { startsIn: 2 * AHEAD }]]) {
      const { contestUrl, headers } = await seedGamePicks({ contestType: PICK_EM, weeks });
      await json('GET', contestUrl, headers);
      const { result, statements } = await recordStatements(() => json('GET', contestUrl, headers));
      expect(okBody(result, ContestResponseSchema).contest.isPickingOver).toBe(false);
      counts.push(statements.length);
    }
    expect(counts).toEqual([11, 11, 9]);
  });
});
