import { randomUUID } from 'node:crypto';
import { entrySlotPath, readEntrySlotId } from '../support/entry-slots';
import { DOUBLING_KNOCKOUT_SCORING } from '../support/scoring-configuration';
import { unmappedRoundSlotsFor } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague } from '../support/test-data-league';
import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestEntry,
  getContestLeaderboard,
  getEventBracket,
  getSelectionState,
  listContestEntries,
  listEventParticipants,
  openContest,
  getEvent,
  releaseEvent,
  saveGameSideLine,
  submitContestEntry,
  updateEvent,
  selectContestPick,
} from '@poolmaster/contract/sdk';
import { ContestStatus, isAtPlace, MatchStatus, ContestType, Sport, TemplateCoverageMode, type ContestScoringSettings } from '@poolmaster/shared/domain';
import {
  ContestEntryDetailResponseSchema,
  ContestEntryListResponseSchema,
  ContestEntryResponseSchema,
  ContestLeaderboardResponseSchema,
  SelectionPickResponseSchema,
  SelectionStateResponseSchema,
  SportEventBracketResponseSchema,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, contestTemplateFor, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { standardPricingFor } from './standard-pricing';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { sideLineBody, withHomeAwayRead } from '../support/match-requests';
import { tierSetSlotPath } from './tier-set-slot';
import { scoreOfText } from '../support/score-text';

// Knockout scoring end to end over HTTP (#699): an admin releases a four-team, two-round bracket, a
// commissioner runs a contest scored by knockout round points (1 for a first-round win, 2 for the
// final) with the seed-difference upset bonus, an entry picks one team from each tier and counts
// its best two, and the admin enters each match's result. The board scores each pick its round
// points plus bonus, a decided final locks the earlier winners, and the settled contest keeps the
// total.

const RUN = `knockout-${Date.now()}`;
// Seeds, best first; the odds order the field into basketball's four tiers, one team to a tier.
const FIELD: readonly { name: string; seed: number }[] = [
  { name: 'Duke', seed: 1 },
  { name: 'Houston', seed: 2 },
  { name: 'Vermont', seed: 15 },
  { name: 'Texas', seed: 16 },
];
const SCORING: ContestScoringSettings = {
  scoringDefinition: 'KNOCKOUT_ROUND_POINTS',
  settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 1 },
};

afterAll(async () => {
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Basketball knockout scoring', () => {
  it('scores each pick its round points plus upset bonus from the admin\'s match results, locks a decided round and settles the contest on the totals', async () => {
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await getFunctionalPrisma().sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Bracket Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- A released two-round tournament ------------------------------------------------------
    // Loaded as test data documents: a league of the test's own with a seated semifinal and a
    // final, its four teams on the semifinal's seats, the games dated by the calendar.
    const db = getFunctionalPrisma();
    const conference = await testDataLeague(db, { sport: Sport.BASKETBALL, name: `Harbour Conference ${RUN}` });
    const [semifinalKey, finalKey] = await unmappedRoundSlotsFor(db, {
      sportLeagueId: conference.sportLeagueId,
      seasonIds: [conference.seasonId],
      competitionCode: `CLASSIC_${randomUUID().slice(0, 8).toUpperCase()}`,
      // The setup that lists the rounds covers them all and scores by knockout round points, as basketball's own do.
      scoring: DOUBLING_KNOCKOUT_SCORING,
      coverageMode: TemplateCoverageMode.ALL_LISTED,
      // Duke (1) against Texas (16) in match 1, Houston (2) against Vermont (15) in match 2.
      rounds: [{ slotKind: 'SEMIFINAL', seats: [[16, 1, 1], [1, 1, 2], [15, 2, 1], [2, 2, 2]] }, { slotKind: 'FINAL' }],
    });
    const calendar = testDataCalendar();
    const game = (externalId: string, day: number, homeTeam: string, awayTeam: string) => ({ externalId, gameNumber: 1, start: { at: calendar.at(day, 16) }, homeTeam, awayTeam });
    const classic = {
      externalId: `classic-${randomUUID().slice(0, 8)}`,
      name: `Harbour Classic ${RUN}`,
      slotKeys: [expectDefined(semifinalKey), expectDefined(finalKey)],
      startDay: calendar.day(0),
      endDay: calendar.day(2),
      field: FIELD.map((team) => ({ externalId: team.name })),
      matches: [
        { slotKey: expectDefined(semifinalKey), games: [game('duke-texas', 0, 'Duke', 'Texas')] },
        { slotKey: expectDefined(semifinalKey), games: [game('houston-vermont', 0, 'Houston', 'Vermont')] },
        // The final as last season played it; the feed states its teams once both semifinals are final.
        { slotKey: expectDefined(finalKey), games: [game('final', 2, 'Duke', 'Vermont')] },
      ],
    };
    const season = headToHeadSeason(conference, calendar, {
      teams: FIELD.map((team) => ({ externalId: team.name, name: `${team.name} ${RUN}` })),
      events: [classic],
      seats: [{ eventExternalId: classic.externalId, seats: FIELD.map((team) => ({ teamExternalId: team.name, seedGroupCode: 'LEAGUE', conferenceCode: null, seed: team.seed, playIn: null, unseeded: null, groupSetSeat: null })), seedGroupNames: [], playInLinks: [] }],
    });
    const gameOf = (gameExternalId: string) => ({ eventExternalId: classic.externalId, gameExternalId });
    await season.load(a);
    const eventId = await loadedEventId(a, conference, classic.externalId);
    // The suite moves the tournament's status by hand.
    expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 1 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const rowOf = (name: string) => expectDefined(field.find((row) => row.participant.name === `${name} ${RUN}`)).id;
    const nameOf = (rowId: string) => expectDefined(field.find((row) => row.id === rowId)).participant.name.replace(` ${RUN}`, '');

    expect(expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches).toHaveLength(3);
    const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
    expect([(await getEvent({ client: a, path: { eventId } })).data.event.status, released.error]).toEqual(['SCHEDULED', undefined]);

    // --- A contest scored by knockout round points with the upset bonus ------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Bracket Commissioner', leagueName: `Madness ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Bracket Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    const templateId = await contestTemplateFor([eventId], ContestType.TIERED);
    const contestBody = (scoring: ContestScoringSettings) => ({
      name: `Harbour Bracket Pool ${RUN}`,
      sportEventIds: [eventId],
      templateId,
      contestType: ContestType.TIERED,
      configuration: {
        maxEntriesPerSquad: 1,
        contestType: ContestType.TIERED,
        picksPerTier: 1,
        countedScores: 2,
        scoring,
      },
    });
    expectFunctionalError(
      await createContest({ throwOnError: false, client: commissioner.client, path: { id: league.id }, body: contestBody({ scoringDefinition: 'FINISH_POSITION_POINTS', settings: { places: [{ place: 1, points: 5 }], didNotFinishPoints: 0 } }) }),
      { status: 422, code: 'CONTEST_SCORING_DEFINITION_NOT_ALLOWED' },
    );
    const contest = await createContest({ throwOnError: false, client: commissioner.client, path: { id: league.id }, body: contestBody(SCORING) });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    const enterWith = async (client: typeof a, lineup: string[]) => {
      const entryId = expectMatchesSchema(ContestEntryResponseSchema, (await enterContest({ client, path: { contestId } })).data).entry.id;
      for (const team of lineup) {
        const pick = await selectContestPick({ throwOnError: false, client, path: { contestId, entryId, sportEventParticipantId: rowOf(team) } });
        expect(pick.response?.status).toBe(200);
        expectMatchesSchema(SelectionPickResponseSchema, pick.data);
      }
      const submitted = await submitContestEntry({ throwOnError: false, client, path: await entrySlotPath(client, contestId, entryId, eventId) });
      expect(submitted.response?.status).toBe(200);
      expectMatchesSchema(SelectionStateResponseSchema, submitted.data);
      return entryId;
    };
    const entryId = await enterWith(member.client, ['Duke', 'Houston', 'Vermont', 'Texas']);

    // The entry reads back submitted for the tournament, in the contest's list and on its own.
    const entries = expectMatchesSchema(ContestEntryListResponseSchema, (await listContestEntries({ client: member.client, path: { contestId } })).data).entries;
    expect(entries.map((entry) => entry.id)).toEqual([entryId]);
    const detail = expectMatchesSchema(ContestEntryDetailResponseSchema, (await getContestEntry({ client: member.client, path: { contestId, entryId } })).data);
    expect(detail.entry.slots.map((slot) => [slot.contestSeasonSlotId, slot.status])).toEqual([[await readEntrySlotId(member.client, contestId, eventId), 'SUBMITTED']]);

    // The selection room shows each team with its bracket seed.
    const room = expectDefined((await getSelectionState({ client: member.client, path: { contestId }, query: { entryId } })).data);
    const seeds = new Map((room.selectionGroups ?? []).flatMap((group) => group.participants).map((row) => [row.participantName, row.seedNumber]));
    expect(FIELD.map((team) => seeds.get(`${team.name} ${RUN}`))).toEqual(FIELD.map((team) => team.seed));

    // --- The tournament tips off and the results go in ------------------------------------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    const bracketOf = async () => expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches;
    // The final waits for its teams, so it takes no score yet, even by a root admin's hand.
    const finalGameId = expectDefined(expectDefined((await bracketOf()).find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))).games.at(0)).id;
    expectFunctionalError(
      await saveGameSideLine({ throwOnError: false, client: a, path: { eventId, gameId: finalGameId, sideNumber: 1 }, body: sideLineBody({ final: { score: 70 }, note: 'Read from the scoreboard.' }) }),
      { status: 422, code: 'MATCH_SIDES_NOT_SET' },
    );
    // Duke beats Texas; Vermont, a 15 seed, beats Houston, a 2.
    await season.play(a, [{ ...gameOf('duke-texas'), final: { homeScore: 82, awayScore: 60 } }, { ...gameOf('houston-vermont'), final: { homeScore: 66, awayScore: 71 } }]);
    const final = withHomeAwayRead(expectDefined((await bracketOf()).find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))));
    // The winners meet in the final, on the sides the bracket's seats send them to.
    expect([nameOf(expectDefined(final.homeSportEventParticipantId)), nameOf(expectDefined(final.awaySportEventParticipantId))].sort()).toEqual(['Duke', 'Vermont']);

    // After the first round: Duke 1, Vermont 1 + (15 - 2) = 14, Houston and Texas 0; the best two count.
    const totalsOf = async () => Object.fromEntries(
      expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data).entries
        .map((entry) => [entry.entryId, scoreOfText(entry.totalScoreText)]),
    );
    expect(await totalsOf()).toEqual({ [entryId]: 15 });
    // Both finalists' picks name the final as their next game; the first-round losers have none.
    const nextGames = Object.fromEntries(
      expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data).entries
        .flatMap((entry) => entry.picks)
        .map((pick) => {
          const next = expectDefined(pick.knockout).nextGame;
          return [nameOf(pick.sportEventParticipantId), next === null ? null : { round: next.roundNumber, opponent: nameOf(expectDefined(next.opponentId)) }];
        }),
    );
    expect(nextGames).toEqual({ Duke: { round: 2, opponent: 'Vermont' }, Vermont: { round: 2, opponent: 'Duke' }, Houston: null, Texas: null });

    // Vermont beats Duke in the final: 2 + (15 - 1) = 16 more.
    await season.play(a, [{ ...gameOf('final'), final: { homeScore: 70, awayScore: 72 } }]);
    const board = expectMatchesSchema(ContestLeaderboardResponseSchema, (await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(board.scoringDefinitionId).toBe('KNOCKOUT_ROUND_POINTS');
    // The contest has its upset bonus on, so a member's board knows to show the Upset column.
    expect(board.upsetBonus).toBe(true);
    // Each pick carries its own games, the round it went out in and its next game, from the API.
    const picks = Object.fromEntries(board.entries.flatMap((entry) => entry.picks).map((pick) => {
      const knockout = expectDefined(pick.knockout);
      return [nameOf(pick.sportEventParticipantId), {
        ...knockout,
        games: knockout.games.map((game) => ({ round: game.roundNumber, opponent: nameOf(expectDefined(game.opponentId)), outcome: game.outcome, score: game.score, opponentScore: game.opponentScore })),
      }];
    }));
    expect(picks).toEqual({
      Duke: {
        points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: false, outInRoundNumber: 2, nextGame: null,
        games: [{ round: 1, opponent: 'Texas', outcome: 'WON', score: 82, opponentScore: 60 }, { round: 2, opponent: 'Vermont', outcome: 'LOST', score: 70, opponentScore: 72 }],
      },
      Vermont: {
        points: 30, pointsText: '30', wins: 2, upsetBonusPoints: 27, isAlive: true, outInRoundNumber: null, nextGame: null,
        games: [{ round: 1, opponent: 'Houston', outcome: 'WON', score: 71, opponentScore: 66 }, { round: 2, opponent: 'Duke', outcome: 'WON', score: 72, opponentScore: 70 }],
      },
      Houston: {
        points: 0, pointsText: '0', wins: 0, upsetBonusPoints: 0, isAlive: false, outInRoundNumber: 1, nextGame: null,
        games: [{ round: 1, opponent: 'Vermont', outcome: 'LOST', score: 66, opponentScore: 71 }],
      },
      Texas: {
        points: 0, pointsText: '0', wins: 0, upsetBonusPoints: 0, isAlive: false, outInRoundNumber: 1, nextGame: null,
        games: [{ round: 1, opponent: 'Duke', outcome: 'LOST', score: 60, opponentScore: 82 }],
      },
    });
    const champion = expectDefined(board.participants.find((row) => row.id === rowOf('Vermont')));
    expect(champion.standing).toMatchObject({ position: 1, status: 'COMPLETE' });

    // The final is decided; a first-round score the feed corrects still changes.
    await season.play(a, [{ ...gameOf('houston-vermont'), final: { homeScore: 66, awayScore: 73 } }]);
    expect(withHomeAwayRead(expectDefined((await bracketOf()).find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 2 }))))).toMatchObject({ status: MatchStatus.COMPLETED, awayScore: 73 });

    // --- Settled ------------------------------------------------------------------------------
    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    expect(await totalsOf()).toEqual({ [entryId]: 31 });
    const settled = await getFunctionalPrisma().contestEntryStanding.findUniqueOrThrow({ where: { contestEntryId: entryId } });
    expect([settled.totalScore, settled.displayPosition]).toEqual([31, '1']);
  });
});
