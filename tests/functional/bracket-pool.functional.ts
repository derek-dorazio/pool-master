import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  setEventSlotStatus,
  createContest,
  enterContest,
  generateInviteLink,
  getBracketLeaderboard,
  getContest,
  getContestLeaderboard,
  getEventBracket,
  getGamePicks,
  listEventParticipants,
  openContest,
  getEvent,
  releaseEvent,
  saveGamePicks,
  submitGamePicks,
  updateContestEntry,
  updateEvent,
} from '@poolmaster/contract/sdk';
import {
  ContestEntryStatus,
  ContestFormat,
  ContestStatus,
  MatchSideOutcome,
  PickOutcome,
  ContestType,
  ScoringDefinition,
  Sport,
  isAtPlace,
  matchPlaceOf,
  describeMatchPlace,
  type MatchPlace,
} from '@poolmaster/shared/domain';
import {
  BracketLeaderboardResponseSchema,
  GamePicksResponseSchema,
  SportEventBracketResponseSchema,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, contestTemplateFor, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
  runAutomaticResettles,
} from './setup';
import { entrySlotIdOf } from '../support/entry-slots';
import { expectDefined } from '../support/expect-defined';
import { standardPricingFor } from './standard-pricing';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { readHomeAway } from '../support/match-requests';
import { AWAY_SIDE, HOME_SIDE, pickSideOf, predictedHomeAndAway, type PickSides } from '../support/match-sides';
import { tierSetSlotPath } from './tier-set-slot';
import { unmappedRoundSlotsFor, type TestRoundDefinition } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague } from '../support/test-data-league';
import { scoringConfigurationIdWithTiebreaker } from '../support/scoring-configuration';
import { newRulesConfigurationId, storedRulesOf } from '../support/rules-configuration';

// Bracket pools end to end over HTTP (#721). An admin releases a knockout; a commissioner runs a
// BRACKET contest on it scored by knockout round points; each team fills in the winner of every
// game before tip-off, the later games offering the teams its own picks sent there, and gives a
// tiebreaker, the final's total points. The results then come in round by round, the bracket
// leaderboard shrinks each entry's most possible points as its picks bust, and the settled
// contest keeps the places the tiebreaker decided.
//
// Each knockout is loaded from test data documents into a league of its own (#3290): its teams
// take their seeds from the bracket's seats, and each round's results arrive as the feed's scores.
// The admin starts and completes the event by status, which is what locks, reveals and settles
// the picks.

const at = (roundNumber: number, matchNumber: number): MatchPlace => ({ roundNumber, matchNumber });

const RUN = `bracket-pool-${Date.now()}`;
const PLAY_IN_TEMPLATE_KEY = `play-in-bracket-${RUN}`;

afterAll(async () => {
  await cleanupFunctionalData();
  // A league with setups cannot be deleted: the play-in test's own setup goes first.
  await getFunctionalPrisma().contestConfigTemplate.deleteMany({ where: { templateKey: PLAY_IN_TEMPLATE_KEY } });
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

type Client = Awaited<ReturnType<typeof buildRegisteredUser>>['client'];

/** A game of a described knockout: its place, its teams by seed as it was played (the home team first), and the day of the calendar it is on. */
interface DescribedMatch extends MatchPlace {
  home: number;
  away: number;
  day: number;
}

/**
 * A released knockout of teams named `Seed <n>`, seeded n by its seats, on a league of its own
 * that takes test data (#3290): the admin's client, the event and its field rows by seed, its
 * games by round and number, and `play`, which states a game's final as the feed does. The
 * tournament is described whole, as it was played: the feed states a later round's teams once the
 * games before it are final. No game has a start time, only its day.
 */
async function loadedKnockout(options: {
  label: string;
  seeds: readonly number[];
  tierSize: number;
  /** The rounds, round 1 first, the seated ones with their seats as `[seed, matchNumber, sideNumber]`: the home team on side 2. */
  rounds: readonly TestRoundDefinition[];
  matches: readonly DescribedMatch[];
  /** The teams that start in a play-in game, by seed: the game and side each starts on, and the seed whose main-round seat the game's winner takes. */
  playIn?: readonly { seed: number; matchNumber: number; sideNumber: number; toSeed: number }[];
}) {
  const db = getFunctionalPrisma();
  const admin = await buildRegisteredUser({ displayName: `${options.label} Director` });
  await promoteToRootAdmin(admin);
  const a = admin.client;

  const league = await testDataLeague(db, { sport: Sport.BASKETBALL, name: `${options.label} League ${RUN}` });
  const { sportLeagueId } = league;
  const keys = await unmappedRoundSlotsFor(db, { sportLeagueId, seasonIds: [league.seasonId], competitionCode: 'KNOCKOUT', rounds: options.rounds });
  const calendar = testDataCalendar();
  const team = (seed: number) => `seed-${String(seed)}`;
  const gameKey = (place: MatchPlace) => `round ${String(place.roundNumber)} game ${String(place.matchNumber)}`;
  const lastDay = Math.max(...options.matches.map((match) => match.day));
  const playIn = options.playIn ?? [];
  const knockout = {
    externalId: 'knockout',
    name: `${options.label} ${RUN}`,
    slotKeys: keys,
    startDay: calendar.day(0),
    endDay: calendar.day(lastDay),
    field: options.seeds.map((seed, index) => ({ externalId: team(seed), ranking: index + 1 })),
    matches: options.matches.map((match) => ({
      slotKey: expectDefined(keys[match.roundNumber - 1], `round ${String(match.roundNumber)}`),
      games: [{ externalId: gameKey(match), gameNumber: 1, start: { day: calendar.day(match.day) }, homeTeam: team(match.home), awayTeam: team(match.away) }],
    })),
  };
  const season = headToHeadSeason(league, calendar, {
    teams: options.seeds.map((seed) => ({ externalId: team(seed), name: `Seed ${seed} ${options.label} ${RUN}` })),
    events: [knockout],
    seats: [{
      eventExternalId: knockout.externalId,
      seats: options.seeds.map((seed) => {
        const start = playIn.find((each) => each.seed === seed);
        return start === undefined
          ? { teamExternalId: team(seed), seedGroupCode: 'LEAGUE', conferenceCode: null, seed, playIn: null, unseeded: null, groupSetPlace: null }
          : { teamExternalId: team(seed), seedGroupCode: null, conferenceCode: null, seed: null, playIn: { matchNumber: start.matchNumber, sideNumber: start.sideNumber }, unseeded: null, groupSetPlace: null };
      }),
      seedGroupNames: [],
      playInLinks: [...new Map(playIn.map((each) => [each.matchNumber, { matchNumber: each.matchNumber, toSeedGroupCode: 'LEAGUE', toSeed: each.toSeed }])).values()],
    }],
  });
  await season.load(a);
  const eventId = await loadedEventId(a, league, knockout.externalId);
  // The suite moves the knockout's status by hand.
  expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: options.tierSize } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);

  const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
  const row = (seed: number) => expectDefined(field.find((each) => each.participant.name === `Seed ${seed} ${options.label} ${RUN}`), `seed ${seed}`).id;
  const seedOf = (rowId: string | null | undefined) => (rowId ? expectDefined(field.find((each) => each.id === rowId)).seedNumber ?? null : null);

  const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
  expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);

  const bracket = expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches;
  const gameId = (place: MatchPlace) => expectDefined(bracket.find((match) => isAtPlace(match, place)), describeMatchPlace(place)).id;
  /** The feed states games final in one document: at each `place` the team seeded `seed` won, by `winnerScore` to `loserScore`. */
  const play = async (results: readonly { place: MatchPlace; seed: number; winnerScore: number; loserScore: number }[]) => {
    await season.play(a, results.map(({ place, seed, winnerScore, loserScore }) => {
      const described = expectDefined(options.matches.find((match) => isAtPlace(match, place)), describeMatchPlace(place));
      expect([described.home, described.away]).toContain(seed);
      const [homeScore, awayScore] = described.home === seed ? [winnerScore, loserScore] : [loserScore, winnerScore];
      return { eventExternalId: knockout.externalId, gameExternalId: gameKey(place), final: { homeScore, awayScore } };
    }));
  };
  return { admin: a, eventId, sportLeagueId, row, seedOf, gameId, play };
}

/** A league of three teams: the commissioner's and two members'. */
async function leagueOfThree(label: string) {
  const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: `${label} Commissioner`, leagueName: `${label} Pool ${RUN}` });
  const join = async (displayName: string) => {
    const member = await buildRegisteredUser({ displayName });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    return member;
  };
  return { commissioner, league, bob: await join(`${label} Bob`), cara: await join(`${label} Cara`) };
}

describe('SDK Functional: a bracket pool (#721)', () => {
  it('fills in a 16-team bracket with its tiebreaker before tip-off and before any game has a start time, scores it round by round as max possible points shrink, and settles it with the tiebreaker deciding a tie on points, and re-settles it on a corrected final total that levels the tiebreaker', async () => {
    // --- A released 16-team, four-round knockout -----------------------------------------------
    // Round 1 pairs 1-16, 8-9, 5-12, 4-13, 6-11, 3-14, 7-10 and 2-15; each pair of games feeds one
    // game of the next round, down to the final, round 4's game 1. Each round numbers its games from 1 (#2161).
    const firstRound: Array<[number, number]> = [[1, 16], [8, 9], [5, 12], [4, 13], [6, 11], [3, 14], [7, 10], [2, 15]];
    const { admin: a, eventId, row, gameId, play } = await loadedKnockout({
      label: 'Sixteen',
      seeds: Array.from({ length: 16 }, (_, index) => index + 1),
      tierSize: 4,
      rounds: [
        { slotKind: 'ROUND_OF_16', seats: firstRound.flatMap(([home, away], index) => [[home, index + 1, HOME_SIDE], [away, index + 1, AWAY_SIDE]] as const) },
        { slotKind: 'QUARTERFINAL' }, { slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' },
      ],
      // No game has a start time yet, only its day: the rule still names the final the slot's tiebreaker game (#2048).
      matches: [
        ...firstRound.map(([home, away], index) => ({ ...at(1, index + 1), home, away, day: 0 })),
        // The later rounds as they were played: chalk, except that 9 beat 8 in round 1's game 2.
        { ...at(2, 1), home: 1, away: 9, day: 1 }, { ...at(2, 2), home: 5, away: 4, day: 1 }, { ...at(2, 3), home: 6, away: 3, day: 1 }, { ...at(2, 4), home: 7, away: 2, day: 1 },
        { ...at(3, 1), home: 1, away: 4, day: 2 }, { ...at(3, 2), home: 3, away: 2, day: 2 },
        { ...at(4, 1), home: 1, away: 2, day: 3 },
      ],
    });

    // --- A bracket contest, opened and entered by three teams ----------------------------------
    const { commissioner, league, bob, cara } = await leagueOfThree('Sixteen');
    const alice = commissioner;
    const templateId = await contestTemplateFor([eventId], ContestType.BRACKET);
    const contestBody = (overrides: Record<string, unknown> = {}) => ({
      name: `Bracket Pool ${RUN}`,
      sportEventIds: [eventId],
      templateId,
      contestType: ContestType.BRACKET,
      configuration: {
        contestType: ContestType.BRACKET,
        maxEntriesPerSquad: 1,
        scoring: { scoringDefinition: 'KNOCKOUT_ROUND_POINTS' as const, settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } },
      },
      ...overrides,
    });
    // A client still sending the retired starting round (#2172) has it dropped: the bracket is the full one.
    const retiredStartRound = { ...contestBody().configuration, startsAtRound: 3 };
    const contest = await createContest({ throwOnError: false, client: alice.client, path: { id: league.id }, body: contestBody({ configuration: retiredStartRound }) });
    expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
    const contestId = expectDefined(contest.data).contest.id;
    const stored = await getFunctionalPrisma().contestConfiguration.findUniqueOrThrow({ where: { contestId } });
    expect(await storedRulesOf(getFunctionalPrisma(), stored.rulesConfigurationId)).toEqual({ contestType: ContestType.BRACKET });
    expect(expectDefined(contest.data).contest).toMatchObject({ contestFormat: ContestFormat.PREDICTION, contestType: ContestType.BRACKET });
    expect((await openContest({ client: alice.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    const entryOf = async (client: Client) => expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
    const entries = { alice: await entryOf(alice.client), bob: await entryOf(bob.client), cara: await entryOf(cara.client) };
    const contestSeasonSlotId = entrySlotIdOf(expectDefined(contest.data).contest, eventId);
    // The league also runs a later bracket, still open when this one settles, so its championship
    // year stays open for the Re-settle at the end: a year closes once its last contest is final.
    const laterKnockout = await loadedKnockout({
      label: 'Sixteen Later', seeds: [1, 2, 3, 4], tierSize: 1,
      rounds: [{ slotKind: 'SEMIFINAL', seats: [[1, 1, HOME_SIDE], [4, 1, AWAY_SIDE], [2, 2, HOME_SIDE], [3, 2, AWAY_SIDE]] }, { slotKind: 'FINAL' }],
      matches: [{ ...at(1, 1), home: 1, away: 4, day: 0 }, { ...at(1, 2), home: 2, away: 3, day: 0 }, { ...at(2, 1), home: 1, away: 2, day: 1 }],
    });
    const laterContest = await createContest({
      throwOnError: false,
      client: alice.client, path: { id: league.id },
      body: contestBody({ name: `Later Bracket ${RUN}`, sportEventIds: [laterKnockout.eventId], templateId: await contestTemplateFor([laterKnockout.eventId], ContestType.BRACKET) }),
    });
    const laterContestId = expectDefined(laterContest.data, JSON.stringify(laterContest.error)).contest.id;
    expect((await openContest({ client: alice.client, path: { id: league.id, contestId: laterContestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const path = (entryId: string) => ({ contestId, entryId, contestSeasonSlotId });
    const pick = (place: MatchPlace, seed: number) => ({ sportEventRoundMatchId: gameId(place), sportEventParticipantId: row(seed), confidence: null });
    // The bracket's 15 games in bracket order: round 1's eight, round 2's four, the semi-finals and the final.
    const BRACKET_ORDER = [1, 2, 3, 4, 5, 6, 7, 8].map((matchNumber) => at(1, matchNumber))
      .concat([1, 2, 3, 4].map((matchNumber) => at(2, matchNumber)), [at(3, 1), at(3, 2), at(4, 1)]);
    const picksOf = (winners: readonly number[]) => winners.map((seed, index) => pick(expectDefined(BRACKET_ORDER[index]), seed));
    // A game's predicted teams, home (side 2) first. A later game takes the earlier of its two feeding games' winners on
    // side 1, as the bracket's own links seat it.
    const predictedSeeds = (view: { games: Array<MatchPlace & PickSides> }, place: MatchPlace) => {
      const game = expectDefined(view.games.find((each) => isAtPlace(each, place)));
      return predictedHomeAndAway(game);
    };

    // The winners of the 15 games, in bracket order. Chalk: the better seed wins every game.
    const CHALK = [1, 8, 5, 4, 6, 3, 7, 2, 1, 4, 3, 2, 1, 2, 1];
    // Cara: 9, 12, 11 and 10 win in round 1, 12 reaches the semi-final, and 2 wins it all.
    const CARA = [1, 9, 12, 4, 11, 3, 10, 2, 1, 12, 3, 2, 12, 2, 2];

    const fresh = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: alice.client, path: path(entries.alice) })).data);
    expect(fresh).toMatchObject({ contestType: ContestType.BRACKET, mode: null, gameCount: 15, pickedCount: 0, tiebreakerValue: null, canSubmit: false });
    expect(predictedSeeds(fresh, at(1, 1))).toEqual([row(1), row(16)]);
    // Each team carries its seed, which the bracket shows beside its name.
    expect(pickSideOf(expectDefined(fresh.games.find((game) => isAtPlace(game, at(1, 1)))), HOME_SIDE).predictedTeam?.seedNumber).toBe(1);
    expect(predictedSeeds(fresh, at(2, 1))).toEqual([null, null]);

    // A guess outside the contest's tiebreaker range is refused, and nothing is saved.
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: alice.client, path: path(entries.alice), body: { picks: picksOf(CHALK), tiebreakerValue: expectDefined(fresh.tiebreaker).max + 1 } }),
      { status: 422, code: 'CONTEST_TIEBREAKER_OUT_OF_RANGE' },
    );

    // --- Alice fills in the whole bracket in one request, with her tiebreaker ------------------
    const aliceSaved = expectMatchesSchema(GamePicksResponseSchema, (await saveGamePicks({
      client: alice.client, path: path(entries.alice), body: { picks: picksOf(CHALK), tiebreakerValue: 140 },
    })).data);
    expect(aliceSaved).toMatchObject({ pickedCount: 15, tiebreakerValue: 140, canSubmit: true });
    expect(predictedSeeds(aliceSaved, at(4, 1))).toEqual([row(2), row(1)]);
    expect(expectMatchesSchema(GamePicksResponseSchema, (await submitGamePicks({ client: alice.client, path: path(entries.alice) })).data).status)
      .toBe(ContestEntryStatus.SUBMITTED);

    // --- Bob changes an early pick and sees the picks that followed from it cleared -------------
    expect((await saveGamePicks({ client: bob.client, path: path(entries.bob), body: { picks: picksOf(CHALK) } })).data.pickedCount).toBe(15);
    // A later pick must name a team the entry picked to get there.
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: bob.client, path: path(entries.bob), body: { picks: [pick(at(2, 1), 16)] } }),
      { status: 400, code: 'PREDICTION_TEAM_NOT_IN_GAME' },
    );
    // Picking 16 over 1 in game 1 strands his 1 seed in game 9, the semi-final and the final.
    const upset = expectMatchesSchema(GamePicksResponseSchema, (await saveGamePicks({ client: bob.client, path: path(entries.bob), body: { picks: [pick(at(1, 1), 16)] } })).data);
    expect(upset.pickedCount).toBe(12);
    expect(upset.games.filter((game) => game.pick === null).map(matchPlaceOf)).toEqual([at(2, 1), at(3, 1), at(4, 1)]);
    expect(predictedSeeds(upset, at(2, 1))).toEqual([row(8), row(16)]);
    expect(predictedSeeds(upset, at(4, 1))).toEqual([row(2), null]);
    // He goes back to chalk, but submits without a tiebreaker first.
    await saveGamePicks({ client: bob.client, path: path(entries.bob), body: { picks: [pick(at(1, 1), 1), pick(at(1, 4), 4), pick(at(2, 1), 1), pick(at(2, 2), 4), pick(at(3, 1), 1), pick(at(4, 1), 1)] } });
    expectFunctionalError(await submitGamePicks({ throwOnError: false, client: bob.client, path: path(entries.bob) }), { status: 409, code: 'PREDICTION_TIEBREAKER_MISSING' });
    // A prediction contest's tiebreaker rides with its picks, not the entry update.
    expectFunctionalError(
      await updateContestEntry({ throwOnError: false, client: bob.client, path: { contestId, entryId: entries.bob }, body: { tiebreakerValue: 120 } }),
      { status: 400, code: 'CONTEST_FORMAT_MISMATCH' },
    );
    await saveGamePicks({ client: bob.client, path: path(entries.bob), body: { picks: [], tiebreakerValue: 120 } });
    expect((await submitGamePicks({ client: bob.client, path: path(entries.bob) })).data.status).toBe(ContestEntryStatus.SUBMITTED);

    // --- Cara picks upsets and submits; an incomplete bracket cannot be submitted ---------------
    await saveGamePicks({ client: cara.client, path: path(entries.cara), body: { picks: picksOf(CARA).slice(0, 14), tiebreakerValue: 150 } });
    expectFunctionalError(await submitGamePicks({ throwOnError: false, client: cara.client, path: path(entries.cara) }), { status: 409, code: 'PREDICTION_WEEK_INCOMPLETE' });
    await saveGamePicks({ client: cara.client, path: path(entries.cara), body: { picks: [pick(at(4, 1), 2)] } });
    expect((await submitGamePicks({ client: cara.client, path: path(entries.cara) })).data.status).toBe(ContestEntryStatus.SUBMITTED);

    // Before tip-off nobody sees another team's picks, and there is no leaderboard yet.
    const hidden = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: bob.client, path: path(entries.alice) })).data);
    expect(hidden).toMatchObject({ ownEntry: false, pickedCount: 0, tiebreakerValue: null, points: null });
    expect(predictedSeeds(hidden, at(2, 1))).toEqual([null, null]);
    expectFunctionalError(await getBracketLeaderboard({ throwOnError: false, client: bob.client, path: { contestId } }), { status: 400, code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' });
    expectFunctionalError(await getContestLeaderboard({ throwOnError: false, client: bob.client, path: { contestId } }), { status: 400, code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' });

    // --- Tip-off: every pick and the tiebreaker lock, and the brackets are revealed ------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    expect(expectDefined((await getContest({ client: bob.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.ACTIVE);
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: alice.client, path: path(entries.alice), body: { picks: [pick(at(4, 1), 2)] } }),
      { status: 409, code: 'PREDICTION_GAME_STARTED' },
    );
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: alice.client, path: path(entries.alice), body: { picks: [], tiebreakerValue: 136 } }),
      { status: 409, code: 'CONTEST_ENTRY_LOCKED' },
    );
    const revealed = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: bob.client, path: path(entries.alice) })).data);
    expect(revealed).toMatchObject({ pickedCount: 15, tiebreakerValue: 140, points: 0, maxPossiblePoints: 8 * 1 + 4 * 2 + 2 * 4 + 8 });
    expect(predictedSeeds(revealed, at(4, 1))).toEqual([row(2), row(1)]);
    // A bracket has its own leaderboard: the roster one refuses it.
    expectFunctionalError(await getContestLeaderboard({ throwOnError: false, client: bob.client, path: { contestId } }), { status: 400, code: 'CONTEST_FORMAT_MISMATCH' });

    const standings = async () => expectMatchesSchema(BracketLeaderboardResponseSchema, (await getBracketLeaderboard({ client: cara.client, path: { contestId } })).data);
    // Each entry's place, points and most possible points; entries sharing a place have no order between them.
    const board = async () => Object.fromEntries((await standings()).entries
      .map((entry) => [entry.entryId, [entry.displayPosition, entry.points, entry.maxPossiblePoints]]));
    expect(await board()).toEqual({
      [entries.alice]: ['T1', 0, 32],
      [entries.bob]: ['T1', 0, 32],
      [entries.cara]: ['T1', 0, 32],
    });

    // --- The results go in, round by round ------------------------------------------------------
    /** The feed states a round's results in one document: at each place the team seeded `seed` wins, by `winnerScore` to `loserScore`. */
    const win = async (...results: readonly (readonly [place: MatchPlace, seed: number, winnerScore?: number, loserScore?: number])[]) => {
      const matchesNow = async () => expectDefined((await getEventBracket({ client: a, path: { eventId } })).data).matches;
      const before = await matchesNow();
      for (const [place, seed] of results) {
        const { homeSportEventParticipantId, awaySportEventParticipantId } = readHomeAway(expectDefined(before.find((match) => isAtPlace(match, place))));
        expect([homeSportEventParticipantId, awaySportEventParticipantId]).toContain(row(seed));
      }
      await play(results.map(([place, seed, winnerScore = 70, loserScore = 60]) => ({ place, seed, winnerScore, loserScore })));
      // The winner's side is WON on the match the bracket reads, on sides (#2184).
      const after = await matchesNow();
      for (const [place, seed] of results) {
        const decided = expectDefined(after.find((match) => isAtPlace(match, place)));
        expect([decided.isFinal, decided.sides.find((side) => side.sportEventParticipantId === row(seed))?.outcome]).toEqual([true, MatchSideOutcome.WON]);
      }
    };
    // Round 1: chalk, except 9 beats 8 in game 2.
    await win([at(1, 1), 1], [at(1, 2), 9], [at(1, 3), 5], [at(1, 4), 4], [at(1, 5), 6], [at(1, 6), 3], [at(1, 7), 7], [at(1, 8), 2]);
    // Alice and Bob: 7 of 8, only the 8 seed lost. Cara: 5 of 8, and her 12 seed is out of games 10 and 13.
    expect(await board()).toEqual({
      [entries.alice]: ['T1', 7, 31],
      [entries.bob]: ['T1', 7, 31],
      [entries.cara]: ['3', 5, 23],
    });
    const caraView = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: cara.client, path: path(entries.cara) })).data);
    const outcomeOf = (place: MatchPlace) => expectDefined(caraView.games.find((game) => isAtPlace(game, place))).pick;
    expect(outcomeOf(at(1, 2))).toMatchObject({ outcome: PickOutcome.CORRECT, points: 1 });
    expect(outcomeOf(at(1, 3))).toMatchObject({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(outcomeOf(at(3, 1))).toMatchObject({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(outcomeOf(at(4, 1))).toMatchObject({ outcome: PickOutcome.PENDING, points: null });

    // Round 2 and the semi-finals: chalk.
    await win([at(2, 1), 1], [at(2, 2), 4], [at(2, 3), 3], [at(2, 4), 2]);
    expect(await board()).toEqual({
      [entries.alice]: ['T1', 15, 31],
      [entries.bob]: ['T1', 15, 31],
      [entries.cara]: ['3', 11, 23],
    });
    await win([at(3, 1), 1], [at(3, 2), 2]);
    expect(await board()).toEqual({
      [entries.alice]: ['T1', 23, 31],
      [entries.bob]: ['T1', 23, 31],
      [entries.cara]: ['3', 15, 23],
    });
    expect((await standings()).finalTotalPoints).toBeNull();

    // The final: 1 beats 2, 70 to 66, a total of 136. Alice guessed 140, Bob 120.
    await win([at(4, 1), 1, 70, 66]);
    const decided = await standings();
    expect(decided.finalTotalPoints).toBe(136);
    expect(decided.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.points, entry.maxPossiblePoints, entry.correctPickCount, entry.tiebreakerValue])).toEqual([
      [entries.alice, '1', 31, 31, 14, 140],
      [entries.bob, '2', 31, 31, 14, 120],
      [entries.cara, '3', 15, 15, 9, 150],
    ]);
    // Each entry's champion pick, with its seed: right for Alice and Bob, Cara's 2 seed out.
    expect(decided.entries.map((entry) => [entry.entryId, entry.champion?.sportEventParticipantId, entry.champion?.seedNumber, entry.champion?.outcome])).toEqual([
      [entries.alice, row(1), 1, PickOutcome.CORRECT],
      [entries.bob, row(1), 1, PickOutcome.CORRECT],
      [entries.cara, row(2), 2, PickOutcome.BUSTED],
    ]);

    // --- Settled ---------------------------------------------------------------------------------
    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: bob.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const frozen = await getFunctionalPrisma().contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
    expect(frozen.map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])).toEqual([
      [entries.alice, 31, '1'],
      [entries.bob, 31, '2'],
      [entries.cara, 15, '3'],
    ]);
    // A score correction after settlement moves the final's total to 130, which would level Alice
    // and Bob (both 10 away); the settled places stand.
    await win([at(4, 1), 1, 70, 60]);
    const settled = await standings();
    expect(settled.finalTotalPoints).toBe(130);
    expect(settled.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.points])).toEqual([
      [entries.alice, '1', 31],
      [entries.bob, '2', 31],
      [entries.cara, '3', 15],
    ]);

    // --- Re-settled (18.B, #3060) ----------------------------------------------------------------
    // The correction re-settles the final's slot by itself half an hour later, made due now here:
    // the corrected total applies, so Alice and Bob, level on points and both 10 away from 130, now
    // share first.
    expect(await runAutomaticResettles(eventId, contestId)).toBe(1);
    const places = async () => (await getFunctionalPrisma().contestEntryStanding.findMany({ where: { contestId }, orderBy: [{ position: 'asc' }, { contestEntryId: 'asc' }] }))
      .map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition]);
    const tied = [...[entries.alice, entries.bob].sort().map((entryId) => [entryId, 31, 'T1']), [entries.cara, 15, '3']];
    expect(await places()).toEqual(tied);
    expect(expectDefined((await getContest({ client: bob.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    // Two knockouts load and the feed sends five rounds of scores, each a load and its sync.
  }, 90_000);

  it('pairs a reseeded round from each entry\'s own picks, as the NFL\'s Divisional round is, and settles the contest on the real reseeded results', async () => {
    // One NFL-shaped conference: the 1 seed on a bye, Wild Card games whose winners are reseeded
    // into the Divisional round (#1926), and a conference final fed by links.
    const { admin: a, eventId, row, seedOf, gameId, play } = await loadedKnockout({
      label: 'Reseed',
      seeds: [1, 2, 3, 4, 5, 6, 7],
      tierSize: 2,
      rounds: [
        { slotKind: 'QUARTERFINAL', pairing: 'RESEEDED', seats: [[2, 1, HOME_SIDE], [7, 1, AWAY_SIDE], [3, 2, HOME_SIDE], [6, 2, AWAY_SIDE], [4, 3, HOME_SIDE], [5, 3, AWAY_SIDE]] },
        // The 1 seed enters the Divisional round on a bye: its seat names no game, and the reseed places it.
        { slotKind: 'SEMIFINAL', seats: [[1, null, null]] },
        { slotKind: 'FINAL' },
      ],
      matches: [
        { ...at(1, 1), home: 2, away: 7, day: 0 }, { ...at(1, 2), home: 3, away: 6, day: 0 }, { ...at(1, 3), home: 4, away: 5, day: 0 },
        // As it was played: the 7, the 3 and the 5 came through, so the 1 hosted the 7 and the 3 the 5.
        { ...at(2, 1), home: 1, away: 7, day: 1 }, { ...at(2, 2), home: 3, away: 5, day: 1 },
        { ...at(3, 1), home: 1, away: 5, day: 2 },
      ],
    });
    const { commissioner, league, bob } = await leagueOfThree('Reseed');
    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Playoff Bracket ${RUN}`,
        sportEventIds: [eventId],
        templateId: await contestTemplateFor([eventId], ContestType.BRACKET),
        contestType: ContestType.BRACKET,
        configuration: {
          contestType: ContestType.BRACKET,
          maxEntriesPerSquad: 1,
          scoring: { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } },
        },
      },
    });
    expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
    const contestId = expectDefined(contest.data).contest.id;
    await openContest({ client: commissioner.client, path: { id: league.id, contestId } });
    const aliceEntry = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry.id;
    const bobEntry = expectDefined((await enterContest({ client: bob.client, path: { contestId } })).data).entry.id;
    const contestSeasonSlotId = entrySlotIdOf(expectDefined(contest.data).contest, eventId);
    const path = (entryId: string) => ({ contestId, entryId, contestSeasonSlotId });
    const pick = (place: MatchPlace, seed: number) => ({ sportEventRoundMatchId: gameId(place), sportEventParticipantId: row(seed), confidence: null });
    const divisional = (view: { games: Array<MatchPlace & PickSides> }) =>
      [at(2, 1), at(2, 2)].map((place) => {
        const game = expectDefined(view.games.find((each) => isAtPlace(each, place)));
        return predictedHomeAndAway(game).map((id) => seedOf(id));
      });

    // Alice has the 7 upsetting the 2, so her Divisional round is 1-7 and 3-5; she takes the 5 to the final.
    const aliceView = expectMatchesSchema(GamePicksResponseSchema, (await saveGamePicks({
      client: commissioner.client, path: path(aliceEntry), body: { picks: [pick(at(1, 1), 7), pick(at(1, 2), 3), pick(at(1, 3), 5), pick(at(2, 1), 1), pick(at(2, 2), 5), pick(at(3, 1), 5)], tiebreakerValue: 41 },
    })).data);
    expect(divisional(aliceView)).toEqual([[1, 7], [3, 5]]);
    // With the 2 through instead, the 5 is reseeded to visit the 1, so her picks of the 5 in the Divisional round's game 2 and the final go.
    const repaired = expectMatchesSchema(GamePicksResponseSchema, (await saveGamePicks({ client: commissioner.client, path: path(aliceEntry), body: { picks: [pick(at(1, 1), 2)] } })).data);
    expect(divisional(repaired)).toEqual([[1, 5], [2, 3]]);
    expect(repaired.games.filter((game) => game.pick === null).map(matchPlaceOf)).toEqual([at(2, 2), at(3, 1)]);
    await saveGamePicks({ client: commissioner.client, path: path(aliceEntry), body: { picks: [pick(at(1, 1), 7), pick(at(2, 2), 5), pick(at(3, 1), 5)] } });
    expect((await submitGamePicks({ client: commissioner.client, path: path(aliceEntry) })).data.status).toBe(ContestEntryStatus.SUBMITTED);

    // Bob picks every home team: 2, 3 and 4 through, the 1 and the 2 in the final, the 1 champion.
    await saveGamePicks({
      client: bob.client, path: path(bobEntry), body: { picks: [pick(at(1, 1), 2), pick(at(1, 2), 3), pick(at(1, 3), 4), pick(at(2, 1), 1), pick(at(2, 2), 2), pick(at(3, 1), 1)], tiebreakerValue: 40 },
    });
    expect((await submitGamePicks({ client: bob.client, path: path(bobEntry) })).data.status).toBe(ContestEntryStatus.SUBMITTED);

    // --- The playoff: Wild Card weekend, the feed's reseeded pairs, then the rest ----------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await play([{ place: at(1, 1), seed: 7, winnerScore: 24, loserScore: 17 }, { place: at(1, 2), seed: 3, winnerScore: 31, loserScore: 10 }, { place: at(1, 3), seed: 5, winnerScore: 23, loserScore: 20 }]);
    // The 1 beats the 7; the 5 beats the 3; the 5 wins the final 23 to 20.
    await play([{ place: at(2, 1), seed: 1, winnerScore: 27, loserScore: 14 }, { place: at(2, 2), seed: 5, winnerScore: 19, loserScore: 16 }]);
    await play([{ place: at(3, 1), seed: 5, winnerScore: 23, loserScore: 20 }]);

    // Alice: all three Wild Card games (3), the 1 and the 5 in the Divisional round (4), the 5 champion (4).
    // Bob: only the 3 (1) and the 1 in the Divisional round (2); his 2 and his champion 1 are busted.
    const leaderboard = expectMatchesSchema(BracketLeaderboardResponseSchema, (await getBracketLeaderboard({ client: bob.client, path: { contestId } })).data);
    expect(leaderboard.finalTotalPoints).toBe(43);
    expect(leaderboard.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.points, entry.maxPossiblePoints])).toEqual([
      [aliceEntry, '1', 11, 11],
      [bobEntry, '2', 3, 3],
    ]);

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: bob.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const frozen = await getFunctionalPrisma().contestEntryStanding.findMany({ where: { contestId }, orderBy: { position: 'asc' } });
    expect(frozen.map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])).toEqual([[aliceEntry, 11, '1'], [bobEntry, 3, '2']]);
  });

  it('leaves an event\'s play-in out of a bracket whose template covers the rounds after it, scoring its first covered round at the first round value', async () => {
    // A play-in is the event's round 1 (#2184): seeds 4 and 5 play for the place against the 1
    // seed in round 2. The contest's setup lists the semi-final and final slots only.
    const { admin: a, eventId, sportLeagueId, row, gameId, play } = await loadedKnockout({
      label: 'PlayIn',
      seeds: [1, 2, 3, 4, 5],
      tierSize: 1,
      rounds: [
        { slotKind: 'PLAY_IN', seats: [[null, 1, HOME_SIDE], [null, 1, AWAY_SIDE]] },
        // The 4 seed's seat is the play-in winner's.
        { slotKind: 'SEMIFINAL', seats: [[1, 1, HOME_SIDE], [4, 1, AWAY_SIDE], [2, 2, HOME_SIDE], [3, 2, AWAY_SIDE]] },
        { slotKind: 'FINAL' },
      ],
      playIn: [{ seed: 4, matchNumber: 1, sideNumber: HOME_SIDE, toSeed: 4 }, { seed: 5, matchNumber: 1, sideNumber: AWAY_SIDE, toSeed: 4 }],
      matches: [
        { ...at(1, 1), home: 4, away: 5, day: 0 },
        // As it was played: the 4 came through the play-in, and the 1 and the 2 reached the final.
        { ...at(2, 1), home: 1, away: 4, day: 1 }, { ...at(2, 2), home: 2, away: 3, day: 1 },
        { ...at(3, 1), home: 1, away: 2, day: 2 },
      ],
    });
    const db = getFunctionalPrisma();
    const eventSlots = await db.sportEventSlot.findMany({
      where: { sportEventId: eventId },
      select: { seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true, definition: { select: { slotKind: true } } } } },
    });
    const seasonSlotOf = (slotKind: string) => expectDefined(eventSlots.find((slot) => slot.seasonSlot.definition.slotKind === slotKind), slotKind).seasonSlot;
    const definitionOf = (slotKind: string) => seasonSlotOf(slotKind).sportLeagueCompetitionSlotId;
    // Like every seeded bracket template, it takes a guess at the tiebreaker game's total points.
    const template = await db.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await scoringConfigurationIdWithTiebreaker(db, { kind: 'GAME_TOTAL_POINTS', min: 0, max: 999 }, {
          scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS,
          settings: { pointsPerWin: 1, roundMultiplier: 4, upsetBonusPerSeed: 0 },
        }),
        sportLeagueId,
        contestType: ContestType.BRACKET,
        templateKey: PLAY_IN_TEMPLATE_KEY,
        name: 'Bracket',
        description: 'Pick every game from the semi-finals on.',
        sortOrder: 1,
        coverageMode: 'ALL_LISTED',
        rulesConfigurationId: await newRulesConfigurationId(db, { contestType: ContestType.BRACKET }),
        maxEntriesPerSquad: 1,
      },
    });
    await db.contestConfigTemplateSlot.createMany({
      data: ['SEMIFINAL', 'FINAL'].map((slotKind) => ({ sportLeagueId, templateId: template.id, sportLeagueCompetitionSlotId: definitionOf(slotKind) })),
    });
    /** The feed states games final, each won 70 to 60 by the team seeded `seed`. */
    const win = (...results: readonly (readonly [place: MatchPlace, seed: number])[]) => play(results.map(([place, seed]) => ({ place, seed, winnerScore: 70, loserScore: 60 })));

    const { commissioner, league } = await leagueOfThree('PlayIn');
    const created = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Play-in Bracket ${RUN}`, sportEventIds: [eventId], contestType: ContestType.BRACKET, templateId: template.id },
    });
    const contestId = expectDefined(created.data, JSON.stringify(created.error)).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const entryId = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry.id;
    const path = { contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(created.data).contest, eventId) };
    const pick = (place: MatchPlace, seed: number) => ({ sportEventRoundMatchId: gameId(place), sportEventParticipantId: row(seed), confidence: null });

    // The bracket asks the three games from the semi-finals on, and no pick of the play-in.
    const fresh = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: commissioner.client, path })).data);
    expect([fresh.gameCount, fresh.games.map(matchPlaceOf)]).toEqual([3, [at(2, 1), at(2, 2), at(3, 1)]]);
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: commissioner.client, path, body: { picks: [pick(at(1, 1), 4)] } }),
      { status: 404, code: 'PREDICTION_GAME_NOT_FOUND' },
    );

    // The play-in's winner takes its semi-final place as a real team, and the entry picks every game.
    await win([at(1, 1), 4]);
    const saved = expectMatchesSchema(GamePicksResponseSchema, (await saveGamePicks({
      client: commissioner.client, path, body: { picks: [pick(at(2, 1), 1), pick(at(2, 2), 2), pick(at(3, 1), 1)], tiebreakerValue: 130 },
    })).data);
    expect(saved).toMatchObject({ pickedCount: 3, gameCount: 3, canSubmit: true });
    expect((await submitGamePicks({ client: commissioner.client, path })).data.status).toBe(ContestEntryStatus.SUBMITTED);

    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    // The semi-finals start, by hand on this test event: the contest's first covered slot locks there (#3078).
    const semisStarted = await setEventSlotStatus({ throwOnError: false, client: a, path: { eventId, seasonSlotId: seasonSlotOf('SEMIFINAL').id }, body: { toStatus: 'IN_PROGRESS' } });
    expect([semisStarted.error, semisStarted.response?.status]).toEqual([undefined, 200]);
    await win([at(2, 1), 1], [at(2, 2), 2]);
    await win([at(3, 1), 1]);

    // Two semi-final wins at the first value, 1 each, and the final at the second, 4.
    const board = expectMatchesSchema(BracketLeaderboardResponseSchema, (await getBracketLeaderboard({ client: commissioner.client, path: { contestId } })).data);
    expect(board.entries.map((entry) => [entry.entryId, entry.points, entry.maxPossiblePoints])).toEqual([[entryId, 6, 6]]);
  });
});
