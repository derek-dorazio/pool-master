import {
  acceptInvitation,
  createContest,
  enterContest,
  generateInviteLink,
  getBracketLeaderboard,
  getContest,
  getEventBracket,
  getGamePicks,
  getPickEmLeaderboard,
  getSurvivorLeaderboard,
  listEventParticipants,
  listEvents,
  listSportLeagues,
  openContest,
  saveGamePicks,
  submitGamePicks,
} from '@poolmaster/shared/generated/hey-api';
import { ContestEntryStatus, ContestStatus, PickEmMode, ContestType, Sport } from '@poolmaster/shared/domain';
import {
  BracketLeaderboardResponseSchema,
  GamePicksResponseSchema,
  PickEmLeaderboardResponseSchema,
  SportEventBracketResponseSchema,
  SurvivorLeaderboardResponseSchema,
  type GamePicksResponse,
  type SportEventRoundMatchDto,
} from '@poolmaster/shared/dto';
import { LoadMode } from '../../packages/core-api/scripts/seed-golf/load-report';
import { loadSportData } from '../../packages/core-api/scripts/seed-golf/seed-golf';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, type RegisteredUserContext, contestTemplateFor, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { entrySlotIdOf } from '../support/entry-slots';
import { expectDefined } from '../support/expect-defined';
import { HOME_SIDE, MatchSide, pickSideOf } from '../support/match-sides';
import { withCurrentSeason } from '../support/event-edition';
import { removeTestDefinition, TEST_DEFINITION_KEY, withTestDefinition } from '../support/test-slots';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { enterSeedRound, EVERY_GAME_PLAYED, oneEventOf, placeSeedRound, playedSeedEvent } from '../support/sport-test-seed';
import { fileScoreOn, fileTeamOn, fileWinnerSide, type HomeAwayRead, withHomeAwayRead } from '../support/match-requests';
import { deleteRunParticipants } from './season-seats';
import { putBackCurrentSeasons } from '../support/current-season';

// One bracket pool and one playoff survivor pool on every playoff league's last-season test seed
// (#785, #786), through the SDK: the College Football Playoff with its four byes, the NFL reseeded
// after Wild Card weekend and the Divisional round, the NBA with its play-in places filled, the
// WNBA, and men's and women's March Madness with their First Four places.
//
// Each row loads the event twice: once as played, to read which team won each game, and once
// released and unplayed, to run the contest on. The contest's entries pick before the event
// starts, then each round's real results go in, a reseeded round placed first as an admin would.
//
// - Bracket: one entry picks every real winner and gives the final's real total as its
//   tiebreaker; the other picks the better seed in every game it predicts. A bye is no game, so it
//   is never picked and scores nothing. The perfect entry takes every point; the other scores the
//   round value of each pick whose team won its game in that round, which is the knockout rule
//   whether the bracket links its rounds or reseeds them.
// - Survivor: one entry picks, in each round, a winner it has not used that goes out in the next
//   round (the champion in the final), so it survives every round; the other picks a first-round
//   loser and is out in week 1.
//
// A straight-up pick'em pool runs on week 1 of the 2025 NFL season the same way: one entry picks
// every real winner, the other every home team, and each scores a point for each game it called.
// Soccer weeks (#787) do too, the Premier League's matchweek 1 and the Women's World Cup's first
// group matchday (round 1 of the tournament's one event, #2562). There is no draw pick, so a drawn
// game scores no entry a point; and a Last Man Standing pool on matchweek 1 puts out the entry whose
// team drew, since a draw costs a life.

// The suites are split across three files (bracket, survivor, the week pools) so the functional
// shards can balance them: as one file they ran over ten minutes, longer than any shard. Each file
// that imports this module gets its own run tag, admin and clean-up.

const RUN = `playoff-scenario-${Date.now()}`;

interface PlayoffLeague {
  sport: Sport;
  file: string;
  league: string;
  event: string;
}

const LEAGUES: readonly PlayoffLeague[] = [
  { sport: Sport.FOOTBALL, file: 'american-football-2025-cfp-test.json', league: 'NCAA Men\'s Football', event: 'College Football Playoff' },
  { sport: Sport.FOOTBALL, file: 'american-football-2026-nfl-playoffs-test.json', league: 'NFL', event: 'NFL Playoffs' },
  { sport: Sport.BASKETBALL, file: 'basketball-2026-nba-playoffs-test.json', league: 'NBA', event: 'NBA Playoffs' },
  { sport: Sport.BASKETBALL, file: 'basketball-2026-wnba-playoffs-test.json', league: 'WNBA', event: 'WNBA Playoffs' },
  { sport: Sport.BASKETBALL, file: 'basketball-2026-ncaa-tournaments-test.json', league: 'NCAA Men\'s Basketball', event: 'NCAA Men\'s Tournament' },
  { sport: Sport.BASKETBALL, file: 'basketball-2026-ncaa-tournaments-test.json', league: 'NCAA Women\'s Basketball', event: 'NCAA Women\'s Tournament' },
  { sport: Sport.HOCKEY, file: 'hockey-2026-nhl-playoffs-test.json', league: 'NHL', event: 'Stanley Cup Playoffs' },
  { sport: Sport.HOCKEY, file: 'hockey-2026-pwhl-playoffs-test.json', league: 'PWHL', event: 'Walter Cup Playoffs' },
  { sport: Sport.HOCKEY, file: 'hockey-2026-ncaa-tournaments-test.json', league: 'NCAA Men\'s Hockey', event: 'NCAA Men\'s Ice Hockey Tournament' },
  { sport: Sport.HOCKEY, file: 'hockey-2026-ncaa-tournaments-test.json', league: 'NCAA Women\'s Hockey', event: 'NCAA Women\'s Ice Hockey Tournament' },
  { sport: Sport.BASEBALL, file: 'baseball-2026-mlb-postseason-test.json', league: 'MLB', event: 'MLB Postseason' },
  { sport: Sport.SOCCER, file: 'soccer-2022-fifa-world-cup-test.json', league: 'FIFA World Cup', event: 'FIFA World Cup' },
  { sport: Sport.SOCCER, file: 'soccer-2023-fifa-womens-world-cup-test.json', league: 'FIFA Women\'s World Cup', event: 'FIFA Women\'s World Cup' },
  { sport: Sport.SOCCER, file: 'soccer-2024-uefa-euro-test.json', league: 'UEFA European Championship', event: 'UEFA Euro' },
  { sport: Sport.SOCCER, file: 'soccer-2024-copa-america-test.json', league: 'Copa América', event: 'Copa América' },
  { sport: Sport.SOCCER, file: 'soccer-2026-uefa-champions-league-test.json', league: 'UEFA Champions League', event: 'UEFA Champions League' },
  { sport: Sport.SOCCER, file: 'soccer-2025-mls-cup-playoffs-test.json', league: 'MLS', event: 'MLS Cup Playoffs' },
  { sport: Sport.SOCCER, file: 'soccer-2025-nwsl-playoffs-test.json', league: 'NWSL', event: 'NWSL Playoffs' },
  { sport: Sport.SOCCER, file: 'soccer-2025-ncaa-tournaments-test.json', league: 'NCAA Men\'s Soccer', event: 'NCAA Men\'s Soccer Tournament' },
  { sport: Sport.SOCCER, file: 'soccer-2025-ncaa-tournaments-test.json', league: 'NCAA Women\'s Soccer', event: 'NCAA Women\'s Soccer Tournament' },
];

/**
 * Each copy of an event loads into a year of its own, so the played copy and the two contests'
 * copies, which share the file's event name, never find each other's event, nor another suite's.
 */
const SEASON = { played: 2095, [ContestType.BRACKET]: 2096, [ContestType.SURVIVOR]: 2097, [ContestType.PICK_EM]: 2098 } as const;

type PlayoffPoolType = typeof ContestType.BRACKET | typeof ContestType.SURVIVOR;

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = (await db.sportEvent.findMany({ where: { name: { contains: RUN } }, select: { id: true } })).map((event) => event.id);
  // The run's players, read before its fields go (the loader finds a player by name, #2040).
  const runParticipantIds = (await db.sportEventParticipant.findMany({ where: { sportEventId: { in: eventIds } }, select: { participantId: true } }))
    .map((row) => row.participantId);
  if (eventIds.length) {
    const field = { sportEventParticipant: { sportEventId: { in: eventIds } } };
    await db.contestEntryRoundMatchPrediction.deleteMany({ where: { sportEventRoundMatch: { sportEventId: { in: eventIds } } } });
    await unlinkContestsFromSportEvents(db, eventIds);
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: field });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: field });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  // Only those no other event's field still holds.
  await deleteRunParticipants(db, runParticipantIds, { unfieldedOnly: true });
}

let admin: RegisteredUserContext;

beforeAll(async () => {
  admin = await buildRegisteredUser({ displayName: 'Playoff Scenario Director' });
  await promoteToRootAdmin(admin);
});

/** Each league's current Season before this suite moved it, put back afterwards. */
const originalSeasons = new Map<string, string | null>();
/** The migration leagues this suite gave a test definition. */
const testDefinitionLeagueIds = new Set<string>();

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  const db = getFunctionalPrisma();
  for (const sportLeagueId of testDefinitionLeagueIds) await removeTestDefinition(db, sportLeagueId);
  await putBackCurrentSeasons(db, originalSeasons);
  await disconnectFunctionalPrisma();
});

/** Loads one copy of the row's event, tagged `tag`, and answers its id and its field by participant name. */
async function loadCopy(row: PlayoffLeague, tag: string, season: number, withoutResults: boolean) {
  const file = oneEventOf(row.file, row.league, row.event, { withoutResults })(tag, season);
  const sportLeague = expectDefined(expectDefined((await listSportLeagues({ client: admin.client, query: { sport: row.sport } })).data).sportLeagues
    .find((each) => each.name === row.league), row.league);
  // A test event goes in its league's current Season (#2004), so each copy's year is made current
  // first; a file event the league has no definition for yet is played on a test definition.
  const db = getFunctionalPrisma();
  if (!originalSeasons.has(sportLeague.id)) originalSeasons.set(sportLeague.id, sportLeague.currentSeasonId);
  await withCurrentSeason(db, sportLeague.id, season);
  for (const event of file.sportLeagues[0].events.filter((each) => each.slotKey === undefined)) {
    await withTestDefinition(db, sportLeague.id, TEST_DEFINITION_KEY);
    testDefinitionLeagueIds.add(sportLeague.id);
    event.slotKey = TEST_DEFINITION_KEY;
  }
  await loadSportData(file, { getClient: () => Promise.resolve(admin.client), now: new Date(), mode: LoadMode.APPLY, resultsThrough: EVERY_GAME_PLAYED });
  const eventId = expectDefined(expectDefined((await listEvents({ client: admin.client, query: { sportLeagueId: sportLeague.id } })).data).events
    .find((each) => each.name === file.sportLeagues[0].events[0].name), file.sportLeagues[0].events[0].name).id;
  const field = expectDefined((await listEventParticipants({ client: admin.client, path: { eventId } })).data).participants;
  return { eventId, field };
}

/** The event's bracket, each match read in home and away beside its sides. */
async function bracketOf(eventId: string): Promise<(SportEventRoundMatchDto & HomeAwayRead)[]> {
  return expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: admin.client, path: { eventId } })).data).matches.map(withHomeAwayRead);
}

/** The played event's winners and losers of each round, by team name, and the final's total points. */
async function playedResults(row: PlayoffLeague, tag: string) {
  const { eventId, field } = await loadCopy(row, `${tag}-played`, SEASON.played, false);
  const nameOf = (rowId: string | null) => expectDefined(field.find((each) => each.id === rowId), `field row ${rowId ?? 'none'}`).participant.name;
  const winners = new Map<number, Set<string>>();
  const losers = new Map<number, Set<string>>();
  const matches = await bracketOf(eventId);
  for (const match of matches) {
    // A group matchday's game left level (#2562) has no winner and no loser.
    if (match.winnerSide === null) continue;
    const home = nameOf(match.homeSportEventParticipantId);
    const away = nameOf(match.awaySportEventParticipantId);
    const [won, lost] = match.winnerSide === MatchSide.HOME ? [home, away] : [away, home];
    winners.set(match.roundNumber, (winners.get(match.roundNumber) ?? new Set()).add(won));
    losers.set(match.roundNumber, (losers.get(match.roundNumber) ?? new Set()).add(lost));
  }
  const rounds = Math.max(...matches.map((match) => match.roundNumber));
  const final = expectDefined(matches.find((match) => match.roundNumber === rounds), 'the final');
  // A series loaded from a test data file has its result but none of its Games (#2046), so its
  // final has no score until the file gives each Game (#2184).
  const finalTotal = final.homeScore === null || final.awayScore === null ? null : final.homeScore + final.awayScore;
  /** How many games the rounds hold: a bracket pool's are its covered rounds. */
  const gameCountIn = (roundNumbers: readonly number[]) => matches.filter((match) => roundNumbers.includes(match.roundNumber)).length;
  return { winners, losers, rounds, gameCountIn, finalTotal };
}

/** A bracket pool or a playoff survivor pool on every playoff league's test seed. */
export function describePlayoffPools(contestType: PlayoffPoolType): void {
  describe(`SDK Functional: a ${contestType === ContestType.BRACKET ? 'bracket pool' : 'playoff survivor pool'} on every playoff league's test seed`, () => {
    it.each(LEAGUES.map((league) => [league.event, contestType, { ...league, contestType }] as const))(
      '%s, %s: the entry that picks the real winners takes every point or survives every round, and the other is scored by the knockout rule',
      async (_event, contestType, row) => {
        const tag = `${RUN}-${row.event}-${contestType}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        const played = await playedResults(row, tag);
        const { eventId, field } = await loadCopy(row, tag, SEASON[contestType], true);
        const seed = playedSeedEvent(row.file, row.league, row.event);
        const a = admin.client;
        const nameOfRow = (rowId: string) => expectDefined(field.find((each) => each.id === rowId), rowId).participant.name;
        const seedOfRow = (rowId: string) => field.find((each) => each.id === rowId)?.seedNumber ?? Number.MAX_SAFE_INTEGER;
        const won = (roundNumber: number, rowId: string) => expectDefined(played.winners.get(roundNumber)).has(nameOfRow(rowId));

        // --- A league of two, and a contest on the unplayed event -----------------------------------
        const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Playoff Scenario Perfect', leagueName: `Playoff Scenario ${tag}` });
        const other = await buildRegisteredUser({ displayName: 'Playoff Scenario Other' });
        const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
        await acceptInvitation({ client: other.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
        // A win scores 1 in the first round, doubling each round after.
        const roundValues = Array.from({ length: played.rounds }, (_, index) => 2 ** index);
        const contest = await createContest({
          throwOnError: false,
          client: commissioner.client,
          path: { id: league.id },
          body: {
            name: `Playoff Scenario ${tag}`,
            sportEventIds: [eventId],
            templateId: await contestTemplateFor([eventId], contestType),
            contestType,
            configuration: contestType === ContestType.BRACKET
              ? {
                contestType,
                maxEntriesPerSquad: 1,
                scoring: { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } },
              }
              : { contestType, maxEntriesPerSquad: 1 },
          },
        });
        expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
        const contestId = expectDefined(contest.data).contest.id;
        expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data?.contest.status).toBe(ContestStatus.OPEN);
        const perfect = { client: commissioner.client, entryId: expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry.id };
        const rival = { client: other.client, entryId: expectDefined((await enterContest({ client: other.client, path: { contestId } })).data).entry.id };
        const path = (entryId: string) => ({ contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, eventId) });
        const view = async (entrant: typeof perfect) =>
          expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: entrant.client, path: path(entrant.entryId) })).data);

        if (contestType === ContestType.BRACKET) {
          // A bracket covers its knockout rounds; a play-in round is no round of it (#2014), and a side a
          // play-in feeds is picked as its seat, whose candidates are the play-in game's teams (10h.2f.2).
          const coveredRounds = [...new Set((await view(perfect)).games.map((game) => game.roundNumber))].sort((left, right) => left - right);
          const valueOf = (roundNumber: number) => roundValues[coveredRounds.indexOf(roundNumber)];
          /** What a side offers a pick: its team, or the play-in-fed seat with the teams that may come through it. */
          const optionOf = (side: GamePicksResponse['games'][number]['sides'][number]) => {
            if (side.predictedFedSeat !== null) {
              const { seasonSeatId, seedNumber, candidates } = side.predictedFedSeat;
              return { write: { fedSeasonSeatId: seasonSeatId }, seed: seedNumber ?? Number.MAX_SAFE_INTEGER, rowIds: candidates.map((team) => team.sportEventParticipantId) };
            }
            const team = expectDefined(side.predictedTeam, `side ${side.sideNumber}'s team`);
            return { write: { sportEventParticipantId: team.sportEventParticipantId }, seed: seedOfRow(team.sportEventParticipantId), rowIds: [team.sportEventParticipantId] };
          };
          type Option = ReturnType<typeof optionOf>;
          /** Whether the option won its round: its team, or a team that came through its seat. */
          const optionWon = (roundNumber: number, option: Pick<Option, 'rowIds'>) => option.rowIds.some((rowId) => won(roundNumber, rowId));
          // --- Both brackets filled in round by round, each round's games built on the picks before ---
          const fill = async (entrant: typeof perfect, choose: (roundNumber: number, options: Option[]) => Option, tiebreakerValue: number) => {
            for (const roundNumber of coveredRounds) {
              const games = (await view(entrant)).games.filter((game) => game.roundNumber === roundNumber);
              const picks = games.map((game) => {
                const options = game.sides.map(optionOf);
                expect(options).toHaveLength(2);
                return { sportEventRoundMatchId: game.sportEventRoundMatchId, ...choose(roundNumber, options).write, confidence: null };
              });
              const saved = await saveGamePicks({ throwOnError: false, client: entrant.client, path: path(entrant.entryId), body: { picks, ...(roundNumber === played.rounds ? { tiebreakerValue } : {}) } });
              expect(saved.error).toBeUndefined();
            }
            const filled = await view(entrant);
            // Every game is picked; a team on a bye is in no first-round game, so it is never picked there.
            expect([filled.gameCount, filled.pickedCount]).toEqual([played.gameCountIn(coveredRounds), played.gameCountIn(coveredRounds)]);
            expect((await submitGamePicks({ client: entrant.client, path: path(entrant.entryId) })).data?.status).toBe(ContestEntryStatus.SUBMITTED);
            return filled;
          };
          await fill(perfect, (roundNumber, options) => expectDefined(options.find((option) => optionWon(roundNumber, option)), `round ${roundNumber}'s winner`), played.finalTotal ?? 0);
          const rivalBracket = await fill(rival, (_roundNumber, options) => [...options].sort((left, right) => left.seed - right.seed)[0], 0);

          await playOut(eventId, seed, played.rounds);

          const board = expectMatchesSchema(BracketLeaderboardResponseSchema, (await getBracketLeaderboard({ client: other.client, path: { contestId } })).data);
          const perfectPoints = coveredRounds.reduce((sum, roundNumber) => sum + valueOf(roundNumber) * expectDefined(played.winners.get(roundNumber)).size, 0);
          const rivalPoints = rivalBracket.games.reduce((sum, game) => {
            const pick = expectDefined(game.pick, `game ${game.matchNumber}'s pick`);
            const seat = game.sides.find((side) => side.predictedFedSeat !== null && side.predictedFedSeat.seasonSeatId === pick.fedSeasonSeatId)?.predictedFedSeat;
            const rowIds = pick.sportEventParticipantId !== null ? [pick.sportEventParticipantId] : expectDefined(seat, `game ${game.matchNumber}'s picked seat`).candidates.map((team) => team.sportEventParticipantId);
            return sum + (optionWon(game.roundNumber, { rowIds }) ? valueOf(game.roundNumber) : 0);
          }, 0);
          expect(board.finalTotalPoints).toBe(played.finalTotal);
          expect(board.entries.map((entry) => [entry.entryId, entry.points, entry.maxPossiblePoints])).toEqual([
            [perfect.entryId, perfectPoints, perfectPoints],
            [rival.entryId, rivalPoints, rivalPoints],
          ]);
          expect(board.entries[0].correctPickCount).toBe(played.gameCountIn(coveredRounds));
          expect(rivalPoints).toBeLessThan(perfectPoints);
          await expectSettled(contestId, other.client, [[perfect.entryId, perfectPoints], [rival.entryId, rivalPoints]]);
          return;
        }

        // --- Survivor: one pick a round, the rival out on a first-round loser ---------------------------
        const used = new Set<string>();
        // The contest's covered slots, in play order: its weeks.
        const coveredSlots = expectDefined(contest.data).contest.coveredSlots;
        /** Each round is a week of its own (18.A0): picked and submitted on its own covered slot's entry slot. */
        const roundPath = (entryId: string, seasonSlotId: string) => ({
          contestId, entryId, contestSeasonSlotId: expectDefined(coveredSlots.find((slot) => slot.seasonSlotId === seasonSlotId), `the covered slot ${seasonSlotId}`).entrySlotId,
        });
        const survivorPick = async (entrant: typeof perfect, roundNumber: number, choose: (teams: string[]) => string) => {
          const games = (await bracketOf(eventId)).filter((match) => match.roundNumber === roundNumber);
          const teams = games.flatMap((match) => [match.homeSportEventParticipantId, match.awaySportEventParticipantId]).filter((id): id is string => id !== null);
          const team = choose(teams);
          const game = expectDefined(games.find((match) => match.homeSportEventParticipantId === team || match.awaySportEventParticipantId === team));
          const weekPath = roundPath(entrant.entryId, game.slot.seasonSlotId);
          const saved = await saveGamePicks({ throwOnError: false, client: entrant.client, path: weekPath, body: { picks: [{ sportEventRoundMatchId: game.id, sportEventParticipantId: team }] } });
          expect(saved.error).toBeUndefined();
          expect((await submitGamePicks({ client: entrant.client, path: weekPath })).data?.status).toBe(ContestEntryStatus.SUBMITTED);
          used.add(team);
        };
        /** A round's winner not used yet, one that goes out in the next round, or the champion in the final. */
        const perfectChoice = (roundNumber: number) => (teams: string[]) => expectDefined(teams.find((team) => !used.has(team) && won(roundNumber, team)
          && (roundNumber === played.rounds || !won(roundNumber + 1, team))), `a round ${roundNumber} pick`);

        const firstCoveredSeasonSlotId = expectDefined(coveredSlots.at(0)).seasonSlotId;
        // A survivor's weeks are the slots the contest covers (#2016): a play-in it leaves out is no
        // week, so the picks start at the first covered round, its teams placed before the event starts.
        const firstWeek = (await view(perfect)).games.filter((game) => game.slot.seasonSlotId === firstCoveredSeasonSlotId);
        const firstRound = Math.min(...firstWeek.map((game) => game.roundNumber));
        for (let roundNumber = 2; roundNumber <= firstRound; roundNumber += 1) await placeSeedRound(a, eventId, seed, roundNumber);
        await survivorPick(perfect, firstRound, perfectChoice(firstRound));
        await survivorPick(rival, firstRound, (teams) => expectDefined(teams.find((team) => expectDefined(played.losers.get(firstRound)).has(nameOfRow(team))), 'a first-week loser'));
        expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data?.event.status).toBe('IN_PROGRESS');
        for (let roundNumber = 1; roundNumber <= played.rounds; roundNumber += 1) {
          if (roundNumber > firstRound) {
            await placeSeedRound(a, eventId, seed, roundNumber);
            await survivorPick(perfect, roundNumber, perfectChoice(roundNumber));
          }
          await enterSeedRound(a, eventId, seed, roundNumber);
        }
        expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data?.event.status).toBe('COMPLETED');

        const board = expectMatchesSchema(SurvivorLeaderboardResponseSchema, (await getSurvivorLeaderboard({ client: other.client, path: { contestId } })).data);
        const weeksPlayed = played.rounds - firstRound + 1;
        expect(board.weeks.map((week) => week.contestSeasonSlotId)).toEqual(coveredSlots.map((slot) => slot.contestSeasonSlotId));
        expect(coveredSlots).toHaveLength(weeksPlayed);
        expect(board.entries.map((entry) => [entry.entryId, entry.alive, entry.eliminatedInSlotId, entry.weeksSurvived])).toEqual([
          [perfect.entryId, true, null, weeksPlayed],
          [rival.entryId, false, board.weeks.at(0)?.contestSeasonSlotId, 0],
        ]);
        await expectSettled(contestId, other.client, [[perfect.entryId, weeksPlayed], [rival.entryId, 0]]);
      },
      180_000,
    );
  });
}

const SOCCER_WEEKS: readonly PlayoffLeague[] = [
  { sport: Sport.SOCCER, file: 'soccer-2025-premier-league-weeks-test.json', league: 'Premier League', event: 'Premier League Matchweek 1' },
  // The Women's World Cup's first group matchday is round 1 of the tournament's one event (#2562),
  // and the pool a one-slot matchday pick'em on it.
  { sport: Sport.SOCCER, file: 'soccer-2023-fifa-womens-world-cup-test.json', league: 'FIFA Women\'s World Cup', event: 'FIFA Women\'s World Cup' },
];

/**
 * A week of the seed loaded unplayed, a league of two on it, and the real result of each of its
 * games by team name. The week is the event's round 1: a league's matchweek, or a tournament's
 * first group matchday (#2562), whose knockout rounds the pool does not cover.
 */
async function soccerWeek(week: PlayoffLeague, tag: string, season: number) {
  const { eventId, field } = await loadCopy(week, tag, season, true);
  const seed = playedSeedEvent(week.file, week.league, week.event);
  const players = new Map(oneEventOf(week.file, week.league, week.event)(tag, season).sportLeagues[0].players
    .map((player) => [player.key.replace(`${tag}-`, ''), player.name]));
  const matches = (seed.matches ?? []).filter((match) => match.roundNumber === 1);
  const nameOfRow = (rowId: string) => expectDefined(field.find((each) => each.id === rowId), rowId).participant.name;
  /** The game's real winner by name, or null for a draw. */
  const winnerName = (matchNumber: number) => {
    const result = expectDefined(expectDefined(matches.find((each) => each.matchNumber === matchNumber)).result);
    const match = expectDefined(matches.find((each) => each.matchNumber === matchNumber));
    const winnerSide = fileWinnerSide({ ...match, result });
    return winnerSide === null ? null : expectDefined(players.get(expectDefined(fileTeamOn(match, winnerSide))));
  };
  const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Soccer Week Perfect', leagueName: `Soccer Week ${tag}` });
  const other = await buildRegisteredUser({ displayName: 'Soccer Week Other' });
  const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
  await acceptInvitation({ client: other.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
  return { eventId, seed, matches, nameOfRow, winnerName, commissioner, other, league };
}

/** The week pools: a pick'em pool on the NFL weeks seed, and the soccer week pools. */
export function describeWeekPools(): void {
  describe('SDK Functional: a pick\'em pool on the NFL weeks test seed', () => {
    it('scores a point for each game an entry called on week 1 as played: every point to the entry that picked the winners, the home teams\' wins to the other', async () => {
      const week: PlayoffLeague = { sport: Sport.FOOTBALL, file: 'american-football-2025-nfl-weeks-test.json', league: 'NFL', event: 'NFL Week 1' };
      const tag = `${RUN}-nfl-week-1-pick-em`;
      const { eventId, field } = await loadCopy(week, tag, SEASON[ContestType.PICK_EM], true);
      const seed = playedSeedEvent(week.file, week.league, week.event);
      const nameOfRow = (rowId: string) => expectDefined(field.find((each) => each.id === rowId), rowId).participant.name;
      const players = new Map(oneEventOf(week.file, week.league, week.event)(tag, SEASON[ContestType.PICK_EM]).sportLeagues[0].players
        .map((player) => [player.key.replace(`${tag}-`, ''), player.name]));
      const matches = seed.matches ?? [];
      const winnerName = (matchNumber: number) => {
        const match = expectDefined(matches.find((each) => each.matchNumber === matchNumber));
        return players.get(expectDefined(fileTeamOn(match, expectDefined(fileWinnerSide(match)))));
      };
      const last = expectDefined(matches.at(-1));
      const lastTotal = expectDefined(fileScoreOn(last, MatchSide.HOME)) + expectDefined(fileScoreOn(last, MatchSide.AWAY));
      const homeWins = matches.filter((match) => fileWinnerSide(match) === MatchSide.HOME).length;

      const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Pick\'em Scenario Perfect', leagueName: `Pick'em Scenario ${tag}` });
      const other = await buildRegisteredUser({ displayName: 'Pick\'em Scenario Home' });
      const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
      await acceptInvitation({ client: other.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
      const contest = await createContest({
        throwOnError: false,
        client: commissioner.client,
        path: { id: league.id },
        body: {
          name: `Pick'em Scenario ${tag}`,
          sportEventIds: [eventId],
          templateId: await contestTemplateFor([eventId], ContestType.PICK_EM),
          contestType: ContestType.PICK_EM,
          configuration: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, maxEntriesPerSquad: 1 },
        },
      });
      expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
      const contestId = expectDefined(contest.data).contest.id;
      expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data?.contest.status).toBe(ContestStatus.OPEN);

      const pickWeek = async (client: RegisteredUserContext['client'], choose: (game: GamePicksResponse['games'][number]) => string, tiebreakerValue: number) => {
        const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
        const path = { contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, eventId) };
        const games = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client, path })).data).games;
        expect(games).toHaveLength(matches.length);
        const picks = games.map((game) => ({ sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventParticipantId: choose(game), confidence: null }));
        expect((await saveGamePicks({ throwOnError: false, client, path, body: { picks, tiebreakerValue } })).error).toBeUndefined();
        expect((await submitGamePicks({ client, path })).data?.status).toBe(ContestEntryStatus.SUBMITTED);
        return entryId;
      };
      const winnerRow = (game: GamePicksResponse['games'][number]) => expectDefined(
        game.sides.map((side) => side.team).find((team) => team !== null && nameOfRow(team.sportEventParticipantId) === winnerName(game.matchNumber)),
        `game ${game.matchNumber}'s winner`,
      ).sportEventParticipantId;
      const perfect = await pickWeek(commissioner.client, winnerRow, lastTotal);
      const rival = await pickWeek(other.client, (game) => expectDefined(pickSideOf(game, HOME_SIDE).team).sportEventParticipantId, 0);

      await playOut(eventId, seed, 1);

      const board = expectMatchesSchema(PickEmLeaderboardResponseSchema, (await getPickEmLeaderboard({ client: other.client, path: { contestId } })).data);
      expect(board.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.totalPoints])).toEqual([
        [perfect, '1', matches.length],
        [rival, '2', homeWins],
      ]);
      await expectSettled(contestId, other.client, [[perfect, matches.length], [rival, homeWins]]);
    }, 120_000);
  });

  describe('SDK Functional: soccer week pools, where a draw earns no pick a point, on the Premier League and Women\'s World Cup matchday test seeds', () => {
    it.each(SOCCER_WEEKS.map((week) => [week.event, week] as const))(
      '%s, pick\'em: there are no draw picks, so the entry that calls every winner scores a point for each decided game and nothing for a draw, and the entry that picks every home team only for home wins',
      async (_event, week) => {
        const tag = `${RUN}-${week.event}-pick-em`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        const { eventId, seed, matches, nameOfRow, winnerName, commissioner, other, league } = await soccerWeek(week, tag, SEASON[ContestType.PICK_EM]);
        const draws = matches.filter((match) => expectDefined(match.result).winnerSideNumber === null).length;
        const homeWins = matches.filter((match) => fileWinnerSide(match) === MatchSide.HOME).length;
        expect(draws).toBeGreaterThan(0);
        // The week is the Season slot round 1's games play in: a tournament event holds several.
        const weekSlotIds = new Set((await bracketOf(eventId)).filter((match) => match.roundNumber === 1).map((match) => match.slot.seasonSlotId));
        expect(weekSlotIds.size).toBe(1);

        const contest = await createContest({
          throwOnError: false,
          client: commissioner.client,
          path: { id: league.id },
          body: {
            name: `Soccer Week ${tag}`,
            sportEventIds: [eventId],
            startingSlotId: expectDefined([...weekSlotIds].at(0)),
            templateId: await contestTemplateFor([eventId], ContestType.PICK_EM),
            contestType: ContestType.PICK_EM,
            configuration: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, maxEntriesPerSquad: 1 },
          },
        });
        expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
        const contestId = expectDefined(contest.data).contest.id;
        expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data?.contest.status).toBe(ContestStatus.OPEN);

        type Game = GamePicksResponse['games'][number];
        const pickWeek = async (client: RegisteredUserContext['client'], choose: (game: Game) => { sportEventParticipantId: string }) => {
          const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
          const path = { contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, eventId) };
          const games = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client, path })).data).games;
          expect(games).toHaveLength(matches.length);
          const picks = games.map((game) => ({ sportEventRoundMatchId: game.sportEventRoundMatchId, ...choose(game), confidence: null }));
          expect((await saveGamePicks({ throwOnError: false, client, path, body: { picks, tiebreakerValue: 0 } })).error).toBeUndefined();
          expect((await submitGamePicks({ client, path })).data?.status).toBe(ContestEntryStatus.SUBMITTED);
          return entryId;
        };
        const realResult = (game: Game) => {
          const winner = winnerName(game.matchNumber);
          // A drawn game has no winner to call: the home side is picked, and earns nothing.
          if (winner === null) return { sportEventParticipantId: expectDefined(pickSideOf(game, HOME_SIDE).team).sportEventParticipantId };
          const team = expectDefined(game.sides.map((side) => side.team).find((side) => side !== null && nameOfRow(side.sportEventParticipantId) === winner), `game ${game.matchNumber}'s winner`);
          return { sportEventParticipantId: team.sportEventParticipantId };
        };
        const perfect = await pickWeek(commissioner.client, realResult);
        const rival = await pickWeek(other.client, (game) => ({ sportEventParticipantId: expectDefined(pickSideOf(game, HOME_SIDE).team).sportEventParticipantId }));

        await playOut(eventId, seed, seed.rounds);

        const board = expectMatchesSchema(PickEmLeaderboardResponseSchema, (await getPickEmLeaderboard({ client: other.client, path: { contestId } })).data);
        const decided = matches.length - draws;
        expect(homeWins).toBeLessThan(decided);
        expect(board.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.totalPoints])).toEqual([
          [perfect, '1', decided],
          [rival, '2', homeWins],
        ]);
        await expectSettled(contestId, other.client, [[perfect, decided], [rival, homeWins]]);
      },
      120_000,
    );

    it('Premier League Matchweek 1, Last Man Standing: a pick that wins survives the week, and a pick on a team that drew is out', async () => {
      const week = SOCCER_WEEKS[0];
      const tag = `${RUN}-premier-league-matchweek-1-survivor`;
      const { eventId, seed, matches, nameOfRow, winnerName, commissioner, other, league } = await soccerWeek(week, tag, SEASON[ContestType.SURVIVOR]);
      const contest = await createContest({
        throwOnError: false,
        client: commissioner.client,
        path: { id: league.id },
        body: {
          name: `Soccer Week ${tag}`,
          sportEventIds: [eventId],
          templateId: await contestTemplateFor([eventId], ContestType.SURVIVOR),
          contestType: ContestType.SURVIVOR,
          configuration: { contestType: ContestType.SURVIVOR, reuseTeamsOnceAllUsed: true, maxEntriesPerSquad: 1 },
        },
      });
      expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
      const contestId = expectDefined(contest.data).contest.id;
      expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data?.contest.status).toBe(ContestStatus.OPEN);

      const games = await bracketOf(eventId);
      const won = expectDefined(games.find((game) => winnerName(game.matchNumber) !== null), 'a game with a winner');
      const winner = expectDefined([won.homeSportEventParticipantId, won.awaySportEventParticipantId]
        .find((rowId) => rowId !== null && nameOfRow(rowId) === winnerName(won.matchNumber)));
      const drawn = expectDefined(games.find((game) => winnerName(game.matchNumber) === null), 'a drawn game');
      const pick = async (client: RegisteredUserContext['client'], gameId: string, team: string) => {
        const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
        const path = { contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, eventId) };
        expect((await saveGamePicks({ throwOnError: false, client, path, body: { picks: [{ sportEventRoundMatchId: gameId, sportEventParticipantId: team }] } })).error).toBeUndefined();
        expect((await submitGamePicks({ client, path })).data?.status).toBe(ContestEntryStatus.SUBMITTED);
        return entryId;
      };
      const survivor = await pick(commissioner.client, won.id, winner);
      const drew = await pick(other.client, drawn.id, expectDefined(drawn.homeSportEventParticipantId));
      expect(matches.length).toBe(games.length);

      await playOut(eventId, seed, 1);

      const board = expectMatchesSchema(SurvivorLeaderboardResponseSchema, (await getSurvivorLeaderboard({ client: other.client, path: { contestId } })).data);
      expect(board.entries.map((entry) => [entry.entryId, entry.alive, entry.eliminatedInSlotId, entry.weeksSurvived])).toEqual([
        [survivor, true, null, 1],
        [drew, false, board.weeks.at(0)?.contestSeasonSlotId, 0],
      ]);
      await expectSettled(contestId, other.client, [[survivor, 1], [drew, 0]]);
    }, 120_000);
  });
}

/** Starts the event, enters each round's real results (placing a reseeded round first), and completes it. */
async function playOut(eventId: string, seed: ReturnType<typeof playedSeedEvent>, rounds: number): Promise<void> {
  const a = admin.client;
  expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data?.event.status).toBe('IN_PROGRESS');
  for (let roundNumber = 1; roundNumber <= rounds; roundNumber += 1) {
    await placeSeedRound(a, eventId, seed, roundNumber);
    await enterSeedRound(a, eventId, seed, roundNumber);
  }
  expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data?.event.status).toBe('COMPLETED');
}

/** The contest is COMPLETED with each entry's settled total, best first. */
async function expectSettled(contestId: string, client: RegisteredUserContext['client'], totals: Array<[string, number]>): Promise<void> {
  expect(expectDefined((await getContest({ client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
  const settled = await getFunctionalPrisma().contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
  expect(settled.map((standing) => [standing.contestEntryId, standing.totalScore])).toEqual(totals);
}
