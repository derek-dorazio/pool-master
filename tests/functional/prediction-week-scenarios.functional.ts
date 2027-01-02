import { gameOneScores } from '../support/game-results';
import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getEventSchedule,
  getGamePicks,
  getContestTopStandings,
  getPickEmLeaderboard,
  getSurvivorLeaderboard,
  listEventParticipants,
  openContest,
  releaseEvent,
  saveGamePicks,
  submitGamePicks,
  updateEvent,
} from '@poolmaster/contract/sdk';
import { ContestEntryStatus, ContestStatus, PickEmMode, ContestType } from '@poolmaster/shared/domain';
import {
  GamePicksResponseSchema,
  SportEventScheduleResponseSchema,
  type GamePicksResponse,
  type SportEventRoundMatchDto,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, type RegisteredUserContext, contestTemplateFor, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { entrySlotIdOf } from '../support/entry-slots';
import { expectDefined } from '../support/expect-defined';
import { AWAY_SIDE, HOME_SIDE, MatchSide, pickSideOf } from '../support/match-sides';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { pickEmLeaderboardSchema, survivorLeaderboardSchema, topStandingsSchema } from '../support/registered-schema';
import { type HomeAwayRead, withHomeAwayRead } from '../support/match-requests';
import { tierSetSlotPath } from './tier-set-slot';
import { committedEventLeague, deleteTestDataLeagues, loadedEventId, sendCommittedSet } from '../support/test-data-league';

// The week pools through the SDK, each on one week of a committed test data set (#3290), in a
// league of this run's own that copies the real league's definition of that week.
//
// A straight-up pick'em pool runs on week 1 of the 2025 NFL season: one entry picks every real
// winner, the other every home team, and each scores a point for each game it called. Soccer weeks
// (#787) do too, the Premier League's matchweek 1 and the Women's World Cup's first group matchday.
// There is no draw pick, so a drawn game scores no entry a point; and a Last Man Standing pool on
// matchweek 1 puts out the entry whose team drew, since a draw costs a life.
//
// Each row loads its week twice, each copy in a league of its own: once played to its end, to read
// which team won each game, and once released and unplayed, to run the contest on. The entries
// pick before the games start; then the week starts, its results load as the set states them, and
// it completes.

const RUN = `week-scenario-${Date.now()}`;

interface Week {
  label: string;
  setFolder: string;
  eventExternalId: string;
  slotKey: string;
}

const NFL_WEEK_1: Week = { label: 'NFL Week 1', setFolder: 'american-football-2025-nfl-weeks/nfl', eventExternalId: 'nfl-2025-week-1', slotKey: 'WEEK_1' };
const SOCCER_WEEKS: readonly Week[] = [
  { label: 'Premier League Matchweek 1', setFolder: 'soccer-2025-premier-league-weeks/epl', eventExternalId: 'premier-league-2025-26-matchweek-1', slotKey: 'WEEK_1' },
  { label: 'FIFA Women\'s World Cup Matchday 1', setFolder: 'soccer-2023-fifa-womens-world-cup/womens-world-cup', eventExternalId: 'fifa-womens-world-cup-2023-matchday-1', slotKey: 'WEEK_1' },
];

let admin: RegisteredUserContext;

beforeAll(async () => {
  admin = await buildRegisteredUser({ displayName: 'Week Scenario Director' });
  await promoteToRootAdmin(admin);
});

afterAll(async () => {
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

type Game = SportEventRoundMatchDto & HomeAwayRead;

/** The event's games, each read in home and away beside its sides. */
async function gamesOf(eventId: string): Promise<Game[]> {
  return expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: admin.client, path: { eventId } })).data).matches.map(withHomeAwayRead);
}

/** The event's field, as a lookup of each row's team name. */
async function namesOf(eventId: string): Promise<(rowId: string | null) => string> {
  const field = expectDefined((await listEventParticipants({ client: admin.client, path: { eventId } })).data).participants;
  return (rowId) => expectDefined(field.find((each) => each.id === rowId), `field row ${rowId ?? 'none'}`).participant.name;
}

/** One copy of the week in a league of its own, released with its event and field loaded a few days out. */
async function loadWeek(week: Week, copy: string, tag: string): Promise<{ eventId: string; set: Parameters<typeof sendCommittedSet>[1] }> {
  const a = admin.client;
  const { league, set } = await committedEventLeague(getFunctionalPrisma(), {
    setFolder: week.setFolder, eventExternalId: week.eventExternalId, slotKeys: [week.slotKey], name: `${copy} ${tag}`,
  });
  await sendCommittedSet(a, set, 'BEFORE_PLAY');
  const eventId = await loadedEventId(a, league, week.eventExternalId);
  // The lifecycle is held, so the week starts and completes only when the suite moves it.
  await updateEvent({ client: a, path: { eventId }, body: { autoLifecycleEnabled: false } });
  await autoAssignEventSlotTiers({ client: a, path: await tierSetSlotPath(a, eventId), body: {} });
  await autoAssignEventSlotPrices({ client: a, path: await tierSetSlotPath(a, eventId) });
  expect((await releaseEvent({ throwOnError: false, client: a, path: { eventId } })).error).toBeUndefined();
  return { eventId, set };
}

/** A game's teams by name, home first: the key both copies of the week share. */
const pairOf = (game: Game, nameOf: (rowId: string | null) => string) => `${nameOf(game.homeSportEventParticipantId)} v ${nameOf(game.awaySportEventParticipantId)}`;

/**
 * The week as played, from a copy that takes every result the set states: each game's winner by
 * name (null for a draw) by its teams, and the played games in the order of their numbers.
 */
async function playedWeek(week: Week, tag: string) {
  const { eventId, set } = await loadWeek(week, 'Played', tag);
  await sendCommittedSet(admin.client, set, 'AFTER_PLAY');
  const nameOf = await namesOf(eventId);
  const games = (await gamesOf(eventId)).sort((left, right) => left.matchNumber - right.matchNumber);
  const winnerOf = (game: Game) => (game.winnerSide === null ? null : nameOf(game.winnerSide === MatchSide.HOME ? game.homeSportEventParticipantId : game.awaySportEventParticipantId));
  const winnerByPair = new Map(games.map((game) => [pairOf(game, nameOf), winnerOf(game)]));
  return { games, winnerOf, winnerByPair };
}

/**
 * The copy a contest runs on, unplayed, a league of two, and the real winner of each of its games
 * by team name (null for a draw).
 */
async function contestWeek(week: Week, tag: string) {
  const played = await playedWeek(week, tag);
  const { eventId, set } = await loadWeek(week, 'Contest', tag);
  const nameOf = await namesOf(eventId);
  const games = await gamesOf(eventId);
  expect(games).toHaveLength(played.games.length);
  /** The real winner's name of the contest copy's game, by its teams. */
  const winnerName = (game: Pick<Game, 'homeSportEventParticipantId' | 'awaySportEventParticipantId'>) => {
    const key = `${nameOf(game.homeSportEventParticipantId)} v ${nameOf(game.awaySportEventParticipantId)}`;
    if (!played.winnerByPair.has(key)) throw new Error(`The played week has no game ${key}`);
    return played.winnerByPair.get(key) ?? null;
  };
  const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Week Scenario Perfect', leagueName: `Week Scenario ${tag}` });
  const other = await buildRegisteredUser({ displayName: 'Week Scenario Other' });
  const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
  await acceptInvitation({ client: other.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
  /** Starts the week, loads every result the set states, and completes it. */
  const playOut = async () => {
    expect((await setEventSlotsStatus(admin.client, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await sendCommittedSet(admin.client, set, 'AFTER_PLAY');
    expect((await setEventSlotsStatus(admin.client, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
  };
  return { eventId, games, played, nameOf, winnerName, commissioner, other, league, playOut };
}

/** A pick'em or Last Man Standing contest on the week, opened. */
async function openWeekContest(week: Awaited<ReturnType<typeof contestWeek>>, tag: string, contestType: typeof ContestType.PICK_EM | typeof ContestType.SURVIVOR) {
  const contest = await createContest({
    throwOnError: false,
    client: week.commissioner.client,
    path: { id: week.league.id },
    body: {
      name: `Week Scenario ${tag}`,
      sportEventIds: [week.eventId],
      templateId: await contestTemplateFor([week.eventId], contestType),
      contestType,
      configuration: contestType === ContestType.PICK_EM
        ? { contestType, mode: PickEmMode.STRAIGHT_UP, maxEntriesPerSquad: 1 }
        : { contestType, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: 1 },
    },
  });
  expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
  const created = expectDefined(contest.data).contest;
  expect((await openContest({ client: week.commissioner.client, path: { id: week.league.id, contestId: created.id } })).data.contest.status).toBe(ContestStatus.OPEN);
  return created;
}

type PickGame = GamePicksResponse['games'][number];

/** Enters the contest and picks every game of the week, the side `choose` names, then submits. */
async function pickWeek(contest: Awaited<ReturnType<typeof openWeekContest>>, eventId: string, gameCount: number, client: RegisteredUserContext['client'], choose: (game: PickGame) => string, tiebreakerValue: number) {
  const contestId = contest.id;
  const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
  const path = { contestId, entryId, contestSeasonSlotId: entrySlotIdOf(contest, eventId) };
  const games = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client, path })).data).games;
  expect(games).toHaveLength(gameCount);
  const picks = games.map((game) => ({ sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: choose(game), confidence: null }));
  expect((await saveGamePicks({ throwOnError: false, client, path, body: { picks, tiebreakerValue } })).error).toBeUndefined();
  expect((await submitGamePicks({ body: {}, client, path })).data.status).toBe(ContestEntryStatus.SUBMITTED);
  return entryId;
}

/** The contest is COMPLETED with each entry's settled total, best first. */
async function expectSettled(contestId: string, client: RegisteredUserContext['client'], totals: Array<[string, number]>): Promise<void> {
  expect(expectDefined((await getContest({ client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
  const settled = await getFunctionalPrisma().contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
  expect(settled.map((standing) => [standing.contestEntryId, standing.totalScore])).toEqual(totals);
}

const homeTeamOf = (game: PickGame) => expectDefined(pickSideOf(game, HOME_SIDE).team).sportEventParticipantId;

describe('SDK Functional: a pick\'em pool on the NFL weeks test seed', () => {
  it('scores a point for each game an entry called on week 1 as played: every point to the entry that picked the winners, the home teams\' wins to the other', async () => {
    const tag = `${RUN}-nfl-week-1-pick-em`;
    const week = await contestWeek(NFL_WEEK_1, tag);
    const { played, nameOf } = week;
    const last = expectDefined(played.games.at(-1));
    const lastScores = await gameOneScores(admin.client, last);
    const lastTotal = expectDefined(lastScores.homeScore) + expectDefined(lastScores.awayScore);
    const homeWins = played.games.filter((game) => game.winnerSide === MatchSide.HOME).length;

    const contest = await openWeekContest(week, tag, ContestType.PICK_EM);
    const winnerRow = (game: PickGame) => expectDefined(
      game.sides.map((side) => side.team).find((team) => team !== null && nameOf(team.sportEventParticipantId) === week.winnerName(predictedPair(game))),
      `game ${game.matchNumber}'s winner`,
    ).sportEventParticipantId;
    const perfect = await pickWeek(contest, week.eventId, played.games.length, week.commissioner.client, winnerRow, lastTotal);
    const rival = await pickWeek(contest, week.eventId, played.games.length, week.other.client, homeTeamOf, 0);

    await week.playOut();

    const board = expectMatchesSchema(pickEmLeaderboardSchema, (await getPickEmLeaderboard({ client: week.other.client, path: { contestId: contest.id } })).data);
    expect(board.entries.map((entry) => [entry.id, entry.displayPosition, entry.totalText])).toEqual([
      [perfect, '1', String(played.games.length)],
      [rival, '2', String(homeWins)],
    ]);
    // League Home's hero shows the top of this board, each row as the board has it, whose it is beside it.
    const top = expectMatchesSchema(topStandingsSchema, (await getContestTopStandings({ client: week.other.client, path: { contestId: contest.id } })).data);
    expect(top.ranksEntries).toBe(true);
    expect(top.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.totalText, entry.isMine])).toEqual([
      [perfect, '1', String(played.games.length), false],
      [rival, '2', String(homeWins), true],
    ]);
    await expectSettled(contest.id, week.other.client, [[perfect, played.games.length], [rival, homeWins]]);
  }, 120_000);
});

/** A pick game's teams as row ids, home and away, for the winner lookup. */
function predictedPair(game: PickGame): { homeSportEventParticipantId: string | null; awaySportEventParticipantId: string | null } {
  return { homeSportEventParticipantId: pickSideOf(game, HOME_SIDE).team?.sportEventParticipantId ?? null, awaySportEventParticipantId: pickSideOf(game, AWAY_SIDE).team?.sportEventParticipantId ?? null };
}

describe('SDK Functional: soccer week pools, where a draw earns no pick a point, on the Premier League and Women\'s World Cup matchday test seeds', () => {
  it.each(SOCCER_WEEKS.map((week) => [week.label, week] as const))(
    '%s, pick\'em: there are no draw picks, so the entry that calls every winner scores a point for each decided game and nothing for a draw, and the entry that picks every home team only for home wins',
    async (_label, row) => {
      const tag = `${RUN}-${row.label}-pick-em`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      const week = await contestWeek(row, tag);
      const { played, nameOf } = week;
      const draws = played.games.filter((game) => played.winnerOf(game) === null).length;
      const homeWins = played.games.filter((game) => game.winnerSide === MatchSide.HOME).length;
      expect(draws).toBeGreaterThan(0);
      // The week is one Season slot.
      expect(new Set(week.games.map((game) => game.slot.seasonSlotId)).size).toBe(1);

      const contest = await openWeekContest(week, tag, ContestType.PICK_EM);
      const realResult = (game: PickGame) => {
        const winner = week.winnerName(predictedPair(game));
        // A drawn game has no winner to call: the home side is picked, and earns nothing.
        if (winner === null) return homeTeamOf(game);
        return expectDefined(game.sides.map((side) => side.team).find((side) => side !== null && nameOf(side.sportEventParticipantId) === winner), `game ${game.matchNumber}'s winner`).sportEventParticipantId;
      };
      const perfect = await pickWeek(contest, week.eventId, played.games.length, week.commissioner.client, realResult, 0);
      const rival = await pickWeek(contest, week.eventId, played.games.length, week.other.client, homeTeamOf, 0);

      await week.playOut();

      const board = expectMatchesSchema(pickEmLeaderboardSchema, (await getPickEmLeaderboard({ client: week.other.client, path: { contestId: contest.id } })).data);
      const decided = played.games.length - draws;
      expect(homeWins).toBeLessThan(decided);
      expect(board.entries.map((entry) => [entry.id, entry.displayPosition, entry.totalText])).toEqual([
        [perfect, '1', String(decided)],
        [rival, '2', String(homeWins)],
      ]);
      await expectSettled(contest.id, week.other.client, [[perfect, decided], [rival, homeWins]]);
    },
    120_000,
  );

  it('Premier League Matchweek 1, Last Man Standing: a pick that wins survives the week, and a pick on a team that drew is out', async () => {
    const tag = `${RUN}-premier-league-matchweek-1-survivor`;
    const week = await contestWeek(SOCCER_WEEKS[0], tag);
    const contest = await openWeekContest(week, tag, ContestType.SURVIVOR);
    const contestId = contest.id;

    const won = expectDefined(week.games.find((game) => week.winnerName(game) !== null), 'a game with a winner');
    const winner = expectDefined([won.homeSportEventParticipantId, won.awaySportEventParticipantId]
      .find((rowId) => rowId !== null && week.nameOf(rowId) === week.winnerName(won)));
    const drawn = expectDefined(week.games.find((game) => week.winnerName(game) === null), 'a drawn game');
    const pick = async (client: RegisteredUserContext['client'], gameId: string, team: string) => {
      const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
      const path = { contestId, entryId, contestSeasonSlotId: entrySlotIdOf(contest, week.eventId) };
      expect((await saveGamePicks({ throwOnError: false, client, path, body: { picks: [{ sportEventRoundMatchId: gameId, sportEventParticipantId: team }] } })).error).toBeUndefined();
      expect((await submitGamePicks({ body: {}, client, path })).data.status).toBe(ContestEntryStatus.SUBMITTED);
      return entryId;
    };
    const survivor = await pick(week.commissioner.client, won.id, winner);
    const drew = await pick(week.other.client, drawn.id, expectDefined(drawn.homeSportEventParticipantId));
    expect(week.played.games.length).toBe(week.games.length);

    await week.playOut();

    const board = expectMatchesSchema(survivorLeaderboardSchema, (await getSurvivorLeaderboard({ client: week.other.client, path: { contestId } })).data);
    expect(board.entries.map((entry) => [entry.id, entry.totalText, entry.standing])).toEqual([
      [survivor, '1', expect.objectContaining({ alive: true, eliminatedInSlotId: null })],
      [drew, '0', expect.objectContaining({ alive: false, eliminatedInSlotId: board.weeks.at(0)?.contestSeasonSlotId })],
    ]);
    // League Home's hero shows the top of this board, each row as the board has it, whose it is beside it.
    const top = expectMatchesSchema(topStandingsSchema, (await getContestTopStandings({ client: week.other.client, path: { contestId } })).data);
    expect(top.ranksEntries).toBe(true);
    expect(top.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.totalText, entry.isMine])).toEqual([
      [survivor, '1', '1', false],
      [drew, '2', '0', true],
    ]);
    await expectSettled(contestId, week.other.client, [[survivor, 1], [drew, 0]]);
  }, 120_000);
});
