/**
 * A bracket pool and a playoff survivor pool on a playoff league's committed test data set (test
 * code, #785, #786, #3290 slice D2): what the playoff pool rows share. Each row names its sets; each
 * set's league is the reference data's own, with its rounds, seats, play-in links and setups.
 *
 * Each set is sent twice, each time to a fresh site: once played to its end in one send, to read
 * from the API who won each meeting of two teams and each team's meetings in order (`Meetings`,
 * by the teams' test data ids), and once released and unplayed, to run the contests on. A league
 * runs a bracket pool and another a playoff survivor pool on the set's postseason event, with two
 * and three entries; then the set is played in parts, as a site is sent it while its games come due: up to each round's first
 * start, the round's survivor picks going in between. The points, game counts and the final's
 * total each board is checked against are read from the event once it is played.
 *
 * - Bracket: the pool is the league's default bracket setup as it stands, so it scores what most
 *   commissioners keep: in most leagues a doubling round value and an upset bonus for each seed a
 *   winner was worse than the team it beat (an unseeded team the field's worst seed). One entry
 *   picks every real winner and gives the final game's real total as its tiebreaker; the other
 *   picks the better seed in every game it predicts. A bye is no game, so it is never picked and
 *   scores nothing. The perfect entry takes every point; the other scores each pick whose team won
 *   its game in that round, the round's value and that game's upset bonus, which is the knockout
 *   rule whether the bracket links its rounds or reseeds them.
 * - Survivor: one entry picks, in each round, a winner it has not used that goes out in the next
 *   round (the champion in the final), so it survives every round; another makes the same picks,
 *   since a pool with one entry left would end there (#4625), and shares first with it; the third
 *   picks a first-round loser and is out in week 1.
 */
import { teamHolder } from '../support/pick-holders';
import { playedTotalsOf } from '../support/game-results';
import {
  createContest,
  createTestDataProvider,
  getBracketLeaderboard,
  getContest,
  getEvent,
  getEventSchedule,
  getGamePicks,
  getSurvivorLeaderboard,
  listContestConfigTemplateChoices,
  listEventFieldTeams,
  listEventParticipants,
  listSportLeagueProviderMappings,
  openContest,
  releaseEvent,
  runContestDraw,
  saveGamePicks,
  submitGamePicks,
  type Client,
} from '@poolmaster/contract/sdk';
import { ContestEntryStatus, ContestStatus, ContestType, LeaderboardKind, ScoringDefinition, SlotKind, type KnockoutRoundPointsSettings } from '@poolmaster/shared/domain';
import {
  GamePicksResponseSchema,
  SportEventScheduleResponseSchema,
  type ContestDetailDto,
  type GamePicksResponse,
  type SportEventRoundMatchDto,
} from '@poolmaster/shared/dto';
import { loadedOffsetOf, WEEK_MS, type PlayStep } from '@poolmaster/test-data-documents';
import { PrismaClient } from '@prisma/client';
import { expectDefined } from '../support/expect-defined';
import { bracketLeaderboardSchema, survivorLeaderboardSchema } from '../support/registered-schema';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { scoreOfText } from '../support/score-text';
import { type HomeAwayRead, withHomeAwayRead } from '../support/match-requests';
import { MatchSide } from '../support/match-sides';
import { dueMomentsOf, loadCommittedSet, playCommittedSet } from './committed-set';
import { must, SEASON_DATABASE_URL } from './harness';
import { enter, seasonCast, type Member } from './journey';
import { SeasonRun } from './run';
import { openedLineupBoard } from '../support/opened-lineups';


/**
 * A knockout round's points as the setup states them, written out here rather than read from the
 * scoring code it checks: the first round's points per win, times the round multiplier for each
 * round after.
 */
function roundPoints(settings: KnockoutRoundPointsSettings, roundNumber: number): number {
  return settings.pointsPerWin * settings.roundMultiplier ** (roundNumber - 1);
}

/** A playoff league's committed set and the id its documents give the postseason event. */
export interface PlayoffSet {
  /** The set's folder under the package's `sets`, as `<family>/<league>`. */
  folder: string;
  eventExternalId: string;
  /**
   * The pools the set runs, both unless it says: a league that offers no setup of a kind has none
   * to run, and a set waiting on a ticket names it beside its entry.
   */
  pools?: readonly PoolType[];
  /**
   * Also runs the league's default sweepstakes (random draw) setup, two entries dealt every team:
   * each dealt team scores the knockout rule for a team an entry holds, a bye counted as a win where
   * the setup says so and an upset bonus on a win over a better seed. One set with byes and upsets
   * stands for every league whose default sweepstakes scores so.
   */
  sweepstake?: true;
  /**
   * The postseason is sent and played as its one event (`oneEventOfSet`): the set seats it itself,
   * and the set's other events (a regular season) are played to its end by the row its `rows.ts`
   * entry names. A set whose earlier events feed the postseason (a group stage) plays whole.
   */
  postseasonAlone?: true;
}

type PoolType = typeof ContestType.BRACKET | typeof ContestType.SURVIVOR;

const CASE_OF: Readonly<Record<PoolType, string>> = {
  [ContestType.BRACKET]: 'a bracket pool\'s entry that picks the real winners takes every point and the other is scored by the knockout rule',
  [ContestType.SURVIVOR]: 'a playoff survivor pool\'s two entries that pick a winner not used yet each round survive every round and share first while the third is out in week 1',
};

/** The played event's winners of each round, by field row, and the final's total points. */
interface PlayedResults {
  winners: Map<number, Set<string>>;
  /** Each round's beaten team, by the field row of the team that beat it there. */
  beatenBy: Map<number, Map<string, string>>;
  rounds: number;
  finalTotal: number | null;
}

type Match = SportEventRoundMatchDto & HomeAwayRead;

/** When the set's EVENTS documents say the event starts, in the set's own time. */
function startDateOf(committed: Parameters<typeof dueMomentsOf>[0], externalId: string): string {
  const stated = committed.documents.flatMap(({ document }) => (document.kind === 'EVENTS' ? document.events : []))
    .find((event) => event.externalId === externalId);
  return expectDefined(stated, `the set's ${externalId} event`).startDate;
}

/**
 * The last moment of each day a document of the set is due, in order: a send through it sends every
 * document due that day. A round's teams are known a day or more before its games start.
 */
function dailyMomentsOf(committed: Parameters<typeof dueMomentsOf>[0]): string[] {
  const lastOfDay = new Map<string, string>();
  for (const moment of dueMomentsOf(committed)) lastOfDay.set(moment.slice(0, 10), moment);
  return [...lastOfDay.values()];
}

async function bracketOf(admin: Client, eventId: string): Promise<Match[]> {
  return expectMatchesSchema(SportEventScheduleResponseSchema, await must(getEventSchedule({ client: admin, path: { eventId } }), 'Read the bracket')).matches.map(withHomeAwayRead);
}

/** The total a final's tiebreaker asks for: the combined score of its last game played, which is its one game when it is no series; null while none is played. */
async function totalOf(admin: Client, match: Match): Promise<number | null> {
  return (await playedTotalsOf(admin, match)).at(-1) ?? null;
}

async function fieldOf(admin: Client, eventId: string) {
  return (await must(listEventParticipants({ client: admin, path: { eventId } }), 'Read the field')).participants;
}

/** The played event's results, read from its bracket once it is played. */
async function playedResultsOn(admin: Client, eventId: string): Promise<PlayedResults> {
  const winners = new Map<number, Set<string>>();
  const beatenBy = new Map<number, Map<string, string>>();
  const matches = await bracketOf(admin, eventId);
  for (const match of matches) {
    if (match.winnerSide === null) continue;
    const [won, lost] = (match.winnerSide === MatchSide.HOME ? [match.homeSportEventParticipantId, match.awaySportEventParticipantId] : [match.awaySportEventParticipantId, match.homeSportEventParticipantId])
      .map((rowId) => expectDefined(rowId, `match ${match.matchNumber}'s sides`));
    winners.set(match.roundNumber, (winners.get(match.roundNumber) ?? new Set()).add(won));
    beatenBy.set(match.roundNumber, (beatenBy.get(match.roundNumber) ?? new Map<string, string>()).set(won, lost));
  }
  const rounds = Math.max(...matches.map((match) => match.roundNumber));
  const final = expectDefined(matches.find((match) => match.roundNumber === rounds), 'the final');
  const finalTotal = await totalOf(admin, final);
  return { winners, beatenBy, rounds, finalTotal };
}

/** Who won each meeting of two teams in a played postseason, and each team's meetings in order, by the teams' test data ids. */
interface Meetings {
  /** The meeting's winner, or undefined where the two never met. */
  winnerOf: (team: string, other: string) => string | undefined;
  /** The team's next opponent after this one, or undefined where it played no one after. */
  nextOpponentOf: (team: string, after: string) => string | undefined;
  /** The final's home and away points. */
  finalTotal: number | null;
}

/** Each field row's team by the id the set's documents give it, from the league's test data provider mappings. */
async function testDataIdsOf(admin: Client, sportLeagueId: string, eventId: string): Promise<(rowId: string) => string> {
  const field = await fieldOf(admin, eventId);
  const { providerId } = await must(createTestDataProvider({ client: admin }), 'Read the test data provider');
  const { providerMappings } = await must(listSportLeagueProviderMappings({ client: admin, query: { providerId, sportLeagueId } }), 'Read the league\'s test data ids');
  return (rowId) => {
    const participantId = expectDefined(field.find((each) => each.id === rowId), rowId).participant.id;
    return expectDefined(providerMappings.find((mapping) => mapping.participantId === participantId), `row ${rowId}'s test data id`).externalId;
  };
}

/**
 * Each set sent to a fresh site of its own and played to its end in one send, and its meetings read
 * from the played bracket, by set folder: the API decides every winner, a series' and a shoot-out's
 * alike, and the contest site finds the same teams by their test data ids.
 */
async function playedMeetingsOf(sets: readonly PlayoffSet[]): Promise<Map<string, Meetings>> {
  const run = await SeasonRun.start([], () => ({}));
  try {
    const meetings = new Map<string, Meetings>();
    for (const set of sets) {
      const { committed, sportLeagueId, eventIds, eventIdOf } = await loadCommittedSet(run.admin, set.folder, { onlyEvent: set.postseasonAlone ? set.eventExternalId : undefined });
      const eventId = eventIdOf(set.eventExternalId);
      // Every event the set makes is released, as the QA load's root admin releases each: a draft takes no scores, so it would never finish.
      for (const each of eventIds) await must(releaseEvent({ client: run.admin, path: { eventId: each } }), `Release ${set.folder}'s event ${each}`);
      await playCommittedSet(run.admin, committed, dueMomentsOf(committed).slice(-1));
      const idOf = await testDataIdsOf(run.admin, sportLeagueId, eventId);
      const matches = (await bracketOf(run.admin, eventId)).sort((left, right) => left.roundNumber - right.roundNumber);
      const winners = new Map<string, Map<string, string>>();
      const opponents = new Map<string, string[]>();
      for (const match of matches) {
        if (match.homeSportEventParticipantId === null || match.awaySportEventParticipantId === null) continue;
        const [home, away] = [idOf(match.homeSportEventParticipantId), idOf(match.awaySportEventParticipantId)];
        for (const [team, other] of [[home, away], [away, home]] as const) {
          opponents.set(team, [...(opponents.get(team) ?? []), other]);
          if (match.winnerSide !== null) winners.set(team, (winners.get(team) ?? new Map<string, string>()).set(other, match.winnerSide === MatchSide.HOME ? home : away));
        }
      }
      const rounds = Math.max(...matches.map((match) => match.roundNumber));
      const final = matches.find((match) => match.roundNumber === rounds);
      meetings.set(set.folder, {
        winnerOf: (team, other) => winners.get(team)?.get(other),
        nextOpponentOf: (team, after) => {
          const played = opponents.get(team) ?? [];
          const at = played.indexOf(after);
          return at === -1 ? undefined : played[at + 1];
        },
        finalTotal: final === undefined ? null : await totalOf(run.admin, final),
      });
    }
    return meetings;
  } finally {
    await run.stop();
  }
}

/** The contest is COMPLETED with each entry's settled total, best first, read from the run's own database. */
async function expectSettled(contestId: string, client: Client, totals: Array<[string, number]>): Promise<void> {
  expect((await must(getContest({ client, path: { contestId } }), 'Read the contest')).contest.status).toBe(ContestStatus.COMPLETED);
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const settled = await prisma.contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
    // Entries that share a place have no order of their own, so they are read in entry order.
    const byPlace = (rows: ReadonlyArray<readonly [string, number | null]>) => [...rows].sort(([leftId, left], [rightId, right]) => (right ?? 0) - (left ?? 0) || (leftId < rightId ? -1 : 1));
    expect(byPlace(settled.map((standing) => [standing.contestEntryId, standing.totalScore] as const))).toEqual(byPlace(totals));
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * A contest of the type on the event, from the setup Create contest offers first for it (the
 * league's default, where it has one), as that setup stands, opened. Answers it with the setup's
 * knockout scoring, for a bracket: most leagues' default bracket adds an upset bonus, so a bracket
 * pool settles the scoring commissioners keep (#3864).
 */
async function openPool(commissioner: Member, leagueId: string, sportLeagueId: string, eventId: string, contestType: PoolType | typeof ContestType.RANDOM_DRAW, name: string, dealsEach?: number): Promise<{ contest: ContestDetailDto; knockout: KnockoutRoundPointsSettings | null; byeCountsAsWin: boolean }> {
  const { event } = await must(getEvent({ client: commissioner.client, path: { eventId } }), 'Read the event');
  const { templates } = await must(listContestConfigTemplateChoices({ client: commissioner.client, query: { sportLeagueId, slotDefinitionIds: event.slotDefinitionIds } }), 'List the setups');
  const ofType = templates.filter((each) => each.contestType === contestType);
  const template = expectDefined(ofType.find((each) => each.isDefault) ?? ofType.at(0), `a ${contestType} setup`);
  const contest = await createContest({
    throwOnError: false,
    client: commissioner.client,
    path: { id: leagueId },
    body: {
      name,
      sportEventIds: [eventId],
      templateId: template.id,
      contestType,
      // A sweepstake that deals the whole field, so every win, bye and upset of it is scored; its scoring stays the setup's.
      ...(dealsEach !== undefined && template.configuration.contestType === ContestType.RANDOM_DRAW
        ? { configuration: { ...template.configuration, picksPerEntry: dealsEach, countedScores: dealsEach } }
        : {}),
    },
  });
  expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
  const created = expectDefined(contest.data).contest;
  expect((await must(openContest({ client: commissioner.client, path: { id: leagueId, contestId: created.id } }), `Open ${name}`)).contest.status).toBe(ContestStatus.OPEN);
  const { scoring } = template.configuration;
  return { contest: created, knockout: scoring.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS ? scoring.settings : null, byeCountsAsWin: template.byeCountsAsWin };
}

/**
 * The row: the sets played once on a site of their own for their results, then each set's
 * postseason run as a bracket pool and a playoff survivor pool on a second site.
 */
export function describePlayoffPools(label: string, sets: readonly PlayoffSet[]): void {
  let meetingsBySet = new Map<string, Meetings>();
  let run: SeasonRun | undefined;

  beforeAll(async () => {
    meetingsBySet = await playedMeetingsOf(sets);
    run = await SeasonRun.start([], () => ({}));
  }, 40 * 60 * 1000);

  afterAll(async () => {
    await run?.stop();
  });

  test.each(sets.map((set) => [set.folder, (set.pools ?? [ContestType.BRACKET, ContestType.SURVIVOR]).map((pool) => CASE_OF[pool]).join(', and '), set] as const))(
    '%s: %s',
    async (_folder, _cases, set) => {
      const pools = set.pools ?? [ContestType.BRACKET, ContestType.SURVIVOR];
      const started = expectDefined(run, 'the run');
      const a = started.admin;
      const { committed, sportLeagueId, eventIds, eventIdOf } = await loadCommittedSet(a, set.folder, { onlyEvent: set.postseasonAlone ? set.eventExternalId : undefined });
      const eventId = eventIdOf(set.eventExternalId);
      await must(releaseEvent({ client: a, path: { eventId } }), 'Release the postseason');
      // The set's other events (a group stage) are released too, as the QA load's root admin releases each, so the set plays to its end.
      for (const each of eventIds.filter((id) => id !== eventId)) await must(releaseEvent({ client: a, path: { eventId: each } }), `Release ${set.folder}'s event ${each}`);
      // A postseason the set's earlier events feed (a group stage's places seat its knockout) opens
      // its pools once they are played: every document due before it starts is sent first.
      const startsAt = startDateOf(committed, set.eventExternalId);
      const earlierStage = dueMomentsOf(committed).filter((moment) => moment < startsAt).at(-1);
      const stageSteps = earlierStage === undefined ? [] : await playCommittedSet(a, committed, [earlierStage]);
      const field = await fieldOf(a, eventId);
      const seedOfRow = (rowId: string) => field.find((each) => each.id === rowId)?.seedNumber ?? Number.MAX_SAFE_INTEGER;
      const idOfRow = await testDataIdsOf(a, sportLeagueId, eventId);
      const meetings = expectDefined(meetingsBySet.get(set.folder), `${set.folder}'s meetings`);
      /** Whether the row's team beat the other row's team where they met, as the documents state it. */
      const beat = (rowId: string, otherRowId: string) => meetings.winnerOf(idOfRow(rowId), idOfRow(otherRowId)) === idOfRow(rowId);
      const rounds = (await must(getEvent({ client: a, path: { eventId } }), 'Read the postseason')).event.roundCount;
      /** The played event's results, read once the set is played; only the boards read them. */
      const played: { results?: PlayedResults } = {};
      const results = () => expectDefined(played.results, 'the played results');
      const won = (roundNumber: number, rowId: string) => (results().winners.get(roundNumber) ?? new Set()).has(rowId);
      const [north, south] = await seasonCast(started, `${label} ${set.eventExternalId}`);
      const [northPerfect, northRival] = [north.commissioner, expectDefined(north.members[1])];
      const [southPerfect, southRival, southShadow] = [south.commissioner, expectDefined(south.members[1]), expectDefined(south.members[2])];

      // --- The bracket pool, filled before the postseason starts ---------------------------------
      const bracketCase = !pools.includes(ContestType.BRACKET) ? null : await (async () => {
        const { contest: bracket, knockout } = await openPool(northPerfect, north.leagueId, sportLeagueId, eventId, ContestType.BRACKET, `Bracket ${set.eventExternalId}`);
        const scoring = expectDefined(knockout ?? undefined, 'the bracket setup\'s knockout scoring');
        const perfect = { client: northPerfect.client, entryId: await enter(northPerfect, bracket.id) };
        const rival = { client: northRival.client, entryId: await enter(northRival, bracket.id) };
        const bracketPath = (entryId: string) => ({ contestId: bracket.id, entryId, contestSeasonSlotId: expectDefined(bracket.coveredSlots.at(0)).entrySlotId });
        const view = async (entrant: typeof perfect) => expectMatchesSchema(GamePicksResponseSchema, await must(getGamePicks({ client: entrant.client, path: bracketPath(entrant.entryId) }), 'Read the picks'));
        // A bracket covers its knockout rounds; a play-in round is no round of it (#2014), and a side a
        // play-in feeds is picked as its seat, whose candidates are the play-in game's teams (10h.2f.2).
        const coveredRounds = [...new Set((await view(perfect)).games.map((game) => game.roundNumber))].sort((left, right) => left - right);
        // A third-place game is picked like any game and is no round (#3862): the rounds grow by the
        // multiplier without it, and its pick is worth what the round before it, whose losers play it, is worth.
        const thirdPlaceRounds = new Set((await bracketOf(a, eventId)).filter((match) => match.slot.slotKind === SlotKind.THIRD_PLACE).map((match) => match.roundNumber));
        const knockoutRounds = coveredRounds.filter((roundNumber) => !thirdPlaceRounds.has(roundNumber));
        /** What a win in the round scores before any upset bonus: the setup's points, growing by its multiplier each knockout round. */
        const valueOf = (roundNumber: number) => roundPoints(scoring, thirdPlaceRounds.has(roundNumber)
          ? knockoutRounds.filter((knockoutRound) => knockoutRound < roundNumber).length
          : knockoutRounds.indexOf(roundNumber) + 1);
        // An unseeded team counts as the field's worst seed.
        const worstSeed = Math.max(...field.map((row) => row.seedNumber ?? 0));
        const upsetSeedOf = (rowId: string) => field.find((each) => each.id === rowId)?.seedNumber ?? worstSeed;
        /** What a win by the row in the round scores: the round's points, and the setup's bonus for each seed it was worse than the team it beat. */
        const winScore = (roundNumber: number, rowId: string) => {
          const beaten = expectDefined(results().beatenBy.get(roundNumber)?.get(rowId), `the team row ${rowId} beat in round ${String(roundNumber)}`);
          return valueOf(roundNumber) + Math.max(0, upsetSeedOf(rowId) - upsetSeedOf(beaten)) * scoring.upsetBonusPerSeed;
        };
        /** What a side offers a pick: its team, or the play-in-fed seat with the teams that may come through it. */
        const optionOf = (side: GamePicksResponse['games'][number]['sides'][number]) => {
          // As a screen does: the pick sends back the holder the API gave the side.
          const holder = expectDefined(side.pickHolder, `side ${side.sideNumber}'s holder`);
          if (side.predictedFedSeat !== null) {
            const { seedNumber, candidates } = side.predictedFedSeat;
            return { holder, seed: seedNumber ?? Number.MAX_SAFE_INTEGER, rowIds: candidates.map((team) => team.sportEventParticipantId) };
          }
          const team = expectDefined(side.predictedTeam, `side ${side.sideNumber}'s team`);
          return { holder, seed: seedOfRow(team.sportEventParticipantId), rowIds: [team.sportEventParticipantId] };
        };
        type Option = ReturnType<typeof optionOf>;
        // Both brackets filled in round by round, each round's games built on the picks before.
        const fill = async (entrant: typeof perfect, choose: (roundNumber: number, options: Option[]) => Option, tiebreakerValue: number) => {
          for (const roundNumber of coveredRounds) {
            const games = (await view(entrant)).games.filter((game) => game.roundNumber === roundNumber);
            const picks = games.map((game) => {
              const options = game.sides.map(optionOf);
              expect(options).toHaveLength(2);
              return { sportEventRoundMatchId: game.sportEventRoundMatchId, holder: choose(roundNumber, options).holder, confidence: null };
            });
            const saved = await saveGamePicks({ throwOnError: false, client: entrant.client, path: bracketPath(entrant.entryId), body: { picks, ...(roundNumber === rounds ? { tiebreakerValue } : {}) } });
            expect(saved.error).toBeUndefined();
          }
          const filled = await view(entrant);
          // Every game is picked; a team on a bye is in no first-round game, so it is never picked there.
          const gameCount = (await bracketOf(a, eventId)).filter((match) => coveredRounds.includes(match.roundNumber)).length;
          expect([filled.gameCount, filled.pickedCount]).toEqual([gameCount, gameCount]);
          expect((await must(submitGamePicks({ body: {}, client: entrant.client, path: bracketPath(entrant.entryId) }), 'Submit the bracket')).status).toBe(ContestEntryStatus.SUBMITTED);
          return filled;
        };
        /** Whether the option's team, or one that came through its seat, beat the other option's where they met. */
        const optionBeat = (option: Option, other: Option) => option.rowIds.some((rowId) => other.rowIds.some((otherRowId) => beat(rowId, otherRowId)));
        await fill(perfect, (roundNumber, options) => expectDefined(options.find((option) => options.some((other) => other !== option && optionBeat(option, other))), `round ${roundNumber}'s winner`), meetings.finalTotal ?? 0);
        const rivalBracket = await fill(rival, (_roundNumber, options) => [...options].sort((left, right) => left.seed - right.seed)[0], 0);

        return {
          expectBoard: async () => {
          // --- The bracket board ---------------------------------------------------------------------
          const board = expectMatchesSchema(bracketLeaderboardSchema, await must(getBracketLeaderboard({ client: northRival.client, path: { contestId: bracket.id } }), 'Read the bracket board'));
          const perfectPoints = coveredRounds.reduce((sum, roundNumber) => sum + [...(results().winners.get(roundNumber) ?? [])].reduce((roundSum, rowId) => roundSum + winScore(roundNumber, rowId), 0), 0);
          const rivalPoints = rivalBracket.games.reduce((sum, game) => {
            const pick = expectDefined(game.pick, `game ${game.matchNumber}'s pick`);
            // The API says which side the pick is on; a seat's side names the teams that may come through it.
            const seat = game.sides.find((side) => side.sideNumber === pick.sideNumber)?.predictedFedSeat;
            const rowIds = pick.holder.kind === 'TEAM' ? [pick.holder.sportEventParticipantId] : expectDefined(seat, `game ${game.matchNumber}'s picked seat`).candidates.map((team) => team.sportEventParticipantId);
            const winner = rowIds.find((rowId) => won(game.roundNumber, rowId));
            return sum + (winner === undefined ? 0 : winScore(game.roundNumber, winner));
          }, 0);
          expect(board.finalTotalPoints).toBe(results().finalTotal);
          expect(board.entries.map((entry) => [entry.id, entry.totalText, entry.standing.kind === LeaderboardKind.BRACKET && entry.standing.maxPossiblePoints])).toEqual([
            [perfect.entryId, String(perfectPoints), perfectPoints],
            [rival.entryId, String(rivalPoints), rivalPoints],
          ]);
          expect(rivalPoints).toBeLessThan(perfectPoints);
          await expectSettled(bracket.id, northRival.client, [[perfect.entryId, perfectPoints], [rival.entryId, rivalPoints]]);

          },
        };
      })();

      // --- The survivor pool: one pick a round, the rival out on a first-round loser ---------------
      const survivorCase = !pools.includes(ContestType.SURVIVOR) ? null : await (async () => {
        const { contest: survivor } = await openPool(southPerfect, south.leagueId, sportLeagueId, eventId, ContestType.SURVIVOR, `Survivor ${set.eventExternalId}`);
        const survivors = { perfect: { client: southPerfect.client, entryId: await enter(southPerfect, survivor.id) }, rival: { client: southRival.client, entryId: await enter(southRival, survivor.id) }, shadow: { client: southShadow.client, entryId: await enter(southShadow, survivor.id) } };
        // The contest's covered slots, in play order: its weeks.
        const coveredSlots = survivor.coveredSlots;
        /** Each round is a week of its own (18.A0): picked and submitted on its own covered slot's entry slot. */
        const roundPath = (entryId: string, seasonSlotId: string) => ({
          contestId: survivor.id, entryId, contestSeasonSlotId: expectDefined(coveredSlots.find((slot) => slot.seasonSlotId === seasonSlotId), `the covered slot ${seasonSlotId}`).entrySlotId,
        });
        const used = new Set<string>();
        /** The round's games whose teams are both known and whose play has not started. */
        const openGamesOf = async (roundNumber: number) => (await bracketOf(a, eventId))
          .filter((match) => match.roundNumber === roundNumber && match.status === 'SCHEDULED' && match.homeSportEventParticipantId !== null && match.awaySportEventParticipantId !== null);
        /** Saves and submits each entrant's pick of a team `choose` finds, against its opponent, in the round's open games; false when it finds none yet. */
        const survivorPick = async (entrants: readonly (typeof survivors.perfect)[], roundNumber: number, choose: (team: string, opponent: string) => boolean): Promise<boolean> => {
          const games = await openGamesOf(roundNumber);
          const sides = games.flatMap((match) => (match.homeSportEventParticipantId === null || match.awaySportEventParticipantId === null ? []
            : [[match.homeSportEventParticipantId, match.awaySportEventParticipantId], [match.awaySportEventParticipantId, match.homeSportEventParticipantId]] as const));
          const team = sides.find(([each, opponent]) => choose(each, opponent))?.[0];
          if (team === undefined) return false;
          const game = expectDefined(games.find((match) => match.homeSportEventParticipantId === team || match.awaySportEventParticipantId === team));
          for (const entrant of entrants) {
            const weekPath = roundPath(entrant.entryId, game.slot.seasonSlotId);
            const saved = await saveGamePicks({ throwOnError: false, client: entrant.client, path: weekPath, body: { picks: [{ sportEventRoundMatchId: game.id, holder: teamHolder(team) }] } });
            expect(saved.error).toBeUndefined();
            expect((await must(submitGamePicks({ body: {}, client: entrant.client, path: weekPath }), 'Submit the round')).status).toBe(ContestEntryStatus.SUBMITTED);
          }
          used.add(team);
          return true;
        };
        /** A meeting's winner not used yet that loses its next meeting, or the champion, who plays no one after. */
        const perfectChoice = (team: string, opponent: string) => {
          if (used.has(team) || !beat(team, opponent)) return false;
          const next = meetings.nextOpponentOf(idOfRow(team), idOfRow(opponent));
          return next === undefined || meetings.winnerOf(idOfRow(team), next) === next;
        };

        // A survivor's weeks are the slots the contest covers (#2016): a play-in it leaves out is no
        // week, so the picks start at the first covered round.
        const firstCoveredSeasonSlotId = expectDefined(coveredSlots.at(0)).seasonSlotId;
        const firstRound = Math.min(...(await bracketOf(a, eventId)).filter((match) => match.slot.seasonSlotId === firstCoveredSeasonSlotId).map((match) => match.roundNumber));
        let nextRound = firstRound;
        let rivalPicked = false;
        /** Picks each round whose pick can be made now, in order, the shadow as the perfect entry does; the rival picks only the first. */
        const pickWhatIsOpen = async () => {
          if (!rivalPicked) rivalPicked = await survivorPick([survivors.rival], firstRound, (team, opponent) => beat(opponent, team));
          while (nextRound <= rounds && await survivorPick([survivors.perfect, survivors.shadow], nextRound, perfectChoice)) nextRound += 1;
        };
        return {
          pickWhatIsOpen,
          progress: () => ({ rivalPicked, nextRound }),
          /** The round whose first start the next send stops short of: the rival's first, then the perfect entry's next. */
          roundToPick: () => (rivalPicked ? nextRound : firstRound),
          expectBoard: async () => {
          // --- The survivor board --------------------------------------------------------------------
          const survivorBoard = expectMatchesSchema(survivorLeaderboardSchema, await must(getSurvivorLeaderboard({ client: southRival.client, path: { contestId: survivor.id } }), 'Read the survivor board'));
          const weeksPlayed = rounds - firstRound + 1;
          expect(survivorBoard.weeks.map((week) => week.contestSeasonSlotId)).toEqual(coveredSlots.map((slot) => slot.contestSeasonSlotId));
          expect(coveredSlots).toHaveLength(weeksPlayed);
          // The two share the place, so either may be listed first.
          const sharers = [survivors.perfect.entryId, survivors.shadow.entryId].sort();
          const listed = survivorBoard.entries.map((entry) => [entry.id, entry.totalText, entry.standing] as const);
          expect([...listed.slice(0, 2).sort(([left], [right]) => (left < right ? -1 : 1)), ...listed.slice(2)]).toEqual([
            ...sharers.map((entryId): [string, string, unknown] => [entryId, String(weeksPlayed), expect.objectContaining({ alive: true, eliminatedInSlotId: null })]),
            [survivors.rival.entryId, '0', expect.objectContaining({ alive: false, eliminatedInSlotId: survivorBoard.weeks.at(0)?.contestSeasonSlotId })],
          ]);
          await expectSettled(survivor.id, southRival.client, [[survivors.perfect.entryId, weeksPlayed], [survivors.shadow.entryId, weeksPlayed], [survivors.rival.entryId, 0]]);
          },
        };
      })();

      // --- The sweepstake: the draw deals every team, each scored as an entry's held team -----------
      const sweepstakeCase = set.sweepstake === undefined ? null : await (async () => {
        const teams = (await must(listEventFieldTeams({ client: northPerfect.client, path: { eventId } }), 'Read the field')).teams.length;
        const { contest: sweepstake, knockout, byeCountsAsWin } = await openPool(northPerfect, north.leagueId, sportLeagueId, eventId, ContestType.RANDOM_DRAW, `Sweepstake ${set.eventExternalId}`, Math.ceil(teams / 2));
        const scoring = expectDefined(knockout ?? undefined, 'the sweepstake setup\'s knockout scoring');
        for (const member of [northPerfect, northRival]) await enter(member, sweepstake.id);
        await must(runContestDraw({ client: northPerfect.client, path: { contestId: sweepstake.id } }), 'Run the draw');
        return {
          expectBoard: async () => {
            // A held team scores each round it won, the round's points and the upset bonus for each
            // seed it was worse than the team it beat; each round before its first game, where it
            // had a bye, scores the round's points with no bonus where a bye counts as a win.
            const worstSeed = Math.max(...field.map((row) => row.seedNumber ?? 0));
            const upsetSeedOf = (rowId: string) => field.find((each) => each.id === rowId)?.seedNumber ?? worstSeed;
            const roundNumbers = Array.from({ length: rounds }, (_, index) => index + 1);
            const scoreOf = (rowId: string) => {
              const playedIn = roundNumbers.filter((roundNumber) => won(roundNumber, rowId) || [...(results().beatenBy.get(roundNumber)?.values() ?? [])].includes(rowId));
              const firstGame = Math.min(...playedIn);
              return roundNumbers.reduce((sum, roundNumber) => {
                if (roundNumber < firstGame) return sum + (byeCountsAsWin ? roundPoints(scoring, roundNumber) : 0);
                if (!won(roundNumber, rowId)) return sum;
                const beaten = expectDefined(results().beatenBy.get(roundNumber)?.get(rowId), `the team row ${rowId} beat in round ${String(roundNumber)}`);
                return sum + roundPoints(scoring, roundNumber) + Math.max(0, upsetSeedOf(rowId) - upsetSeedOf(beaten)) * scoring.upsetBonusPerSeed;
              }, 0);
            };
            const board = await openedLineupBoard(northRival.client, sweepstake.id);
            const held = board.entries.flatMap((entry) => entry.lineup.picks.map((pick) => pick.sportEventParticipantId));
            // Every team of the field is dealt, so every win, bye and upset of the postseason is scored once.
            expect([...held].sort()).toEqual(field.map((row) => row.id).sort());
            expect(board.entries.map((entry) => entry.lineup.picks.map((pick) => [pick.sportEventParticipantId, scoreOfText(pick.totalText)])))
              .toEqual(board.entries.map((entry) => entry.lineup.picks.map((pick) => [pick.sportEventParticipantId, scoreOf(pick.sportEventParticipantId)])));
            expect(board.entries.map((entry) => scoreOfText(entry.totalText)))
              .toEqual(board.entries.map((entry) => entry.lineup.picks.reduce((sum, pick) => sum + scoreOf(pick.sportEventParticipantId), 0)));
            expect((await must(getContest({ client: northRival.client, path: { contestId: sweepstake.id } }), 'Read the sweepstake')).contest.status).toBe(ContestStatus.COMPLETED);
          },
        };
      })();

      // --- The postseason played up to each round's first start, a round's picks made between ------
      const { weeks } = await loadedOffsetOf(a, committed);
      const moments = dueMomentsOf(committed);
      let steps: PlayStep[] = stageSteps;
      let playedThrough = earlierStage ?? '';
      /** Sends the set through the moment: every document due by it. */
      const playTo = async (moment: string) => {
        steps = await playCommittedSet(a, committed, [moment], steps);
        playedThrough = moment;
      };
      await survivorCase?.pickWhatIsOpen();
      while (playedThrough !== moments.at(-1)) {
        const later = moments.filter((moment) => moment > playedThrough);
        // Picks to come: once every match of the next round has its first start, send up to the first
        // of them as the set dates it; while the round has no match yet, or one has no start yet
        // (its teams not known), send the rest of the day only, since its start may come before the
        // others'. With none to come, send the rest.
        let through = expectDefined(later.at(-1));
        if (survivorCase !== null && (survivorCase.progress().nextRound <= rounds || !survivorCase.progress().rivalPicked)) {
          // Each match's Game 1: a series' later games take their starts as it goes.
          const games = (await bracketOf(a, eventId)).filter((match) => match.roundNumber === survivorCase.roundToPick())
            .map((match) => match.games.find((game) => game.gameNumber === 1) ?? { scheduledDate: null });
          const starts = games.filter((game) => game.scheduledDate !== null).map((game) => Date.parse(game.scheduledDate ?? '') - weeks * WEEK_MS);
          const before = games.length === 0 || starts.length < games.length ? [] : later.filter((moment) => Date.parse(moment) < Math.min(...starts));
          through = before.at(-1) ?? expectDefined(dailyMomentsOf(committed).find((moment) => moment > playedThrough) ?? later.at(0));
        }
        await playTo(through);
        await survivorCase?.pickWhatIsOpen();
      }
      if (survivorCase !== null) expect(survivorCase.progress()).toEqual({ rivalPicked: true, nextRound: rounds + 1 });
      expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the postseason')).event.status).toBe('COMPLETED');

      played.results = await playedResultsOn(a, eventId);
      expect(played.results.rounds).toBe(rounds);
      await bracketCase?.expectBoard();
      await survivorCase?.expectBoard();
      await sweepstakeCase?.expectBoard();
      expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
    },
    40 * 60 * 1000,
  );
}

