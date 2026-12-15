import { entrySlotPath, readEntrySlotId } from '../support/entry-slots';
import { deleteTestSportLeagues } from '../support/test-slots';
import {
  acceptInvitation,
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  createParticipant,
  enterContest,
  generateInviteLink,
  getContest,
  getContestEntry,
  getContestLeaderboard,
  getSelectionState,
  listContestEntries,
  listEventParticipants,
  loadEventBracket,
  openContest,
  recordEventMatchResult,
  getEvent,
  releaseEvent,
  submitContestEntry,
  selectContestPick,
} from '@poolmaster/shared/generated/hey-api';
import { ContestStatus, isAtPlace, MatchStatus, ContestType, Sport, type ContestScoringSettings } from '@poolmaster/shared/domain';
import {
  ContestEntryDetailResponseSchema,
  ContestEntryListResponseSchema,
  ContestEntryResponseSchema,
  ContestLeaderboardResponseSchema,
  SelectionPickResponseSchema,
  SelectionStateResponseSchema,
  SportEventBracketResponseSchema,
} from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, createTestEvent, contestTemplateFor, setEventSlotsStatus } from './builders';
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
import { insertTestSportLeague } from '../support/test-sport-league';
import { bracketMatch, resultBody, withHomeAwayRead } from '../support/match-requests';
import { setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';
import { MatchSide } from '../support/match-sides';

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

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  }
  if (created.sportLeagueIds.size) {
    await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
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
    const conference = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.BASKETBALL, name: `Harbour Conference ${RUN}` });
    const sportLeagueId = conference.id;
    created.sportLeagueIds.add(sportLeagueId);
    const tournament = await createTestEvent({
      client: a,
      body: { sportLeagueId: sportLeagueId, championshipYear: 2099, name: `Harbour Classic ${RUN}`, startDate: '2099-03-19T16:00:00.000Z', rounds: 2, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(tournament.data).event.id;
    created.sportEventIds.add(eventId);

    const teamIds: string[] = [];
    for (const { name } of FIELD) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${name} ${RUN}` } });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    expect((await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: teamIds } })).data.added).toBe(4);
    await setFieldRows({
      client: a,
      path: { eventId },
      body: { rows: FIELD.map((team) => ({ playerName: `${team.name} ${RUN}`, seedNumber: team.seed })) },
    });
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 1 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const rowOf = (name: string) => expectDefined(field.find((row) => row.participant.name === `${name} ${RUN}`)).id;
    const nameOf = (rowId: string) => expectDefined(field.find((row) => row.id === rowId)).participant.name.replace(` ${RUN}`, '');

    const loaded = await loadEventBracket({
      throwOnError: false,
      client: a,
      path: { eventId },
      body: {
        matches: [
          bracketMatch({ matchNumber: 1, roundNumber: 1, homeSportEventParticipantId: rowOf('Duke'), awaySportEventParticipantId: rowOf('Texas'), isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: 2, matchNumber: 1, side: MatchSide.HOME } }),
          bracketMatch({ matchNumber: 2, roundNumber: 1, homeSportEventParticipantId: rowOf('Houston'), awaySportEventParticipantId: rowOf('Vermont'), isNeutralSite: true, scheduledDate: null, advancesTo: { roundNumber: 2, matchNumber: 1, side: MatchSide.AWAY } }),
          bracketMatch({ matchNumber: 1, roundNumber: 2, homeSportEventParticipantId: null, awaySportEventParticipantId: null, isNeutralSite: true, scheduledDate: null, advancesTo: null }),
        ],
      },
    });
    expect(loaded.response?.status).toBe(200);
    expect(expectMatchesSchema(SportEventBracketResponseSchema, loaded.data).matches).toHaveLength(3);
    // A draft takes no results: its pairings can still change.
    expectFunctionalError(
      await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: null, awayScore: null }) }),
      { status: 409, code: 'SPORT_EVENT_NOT_RELEASED' },
    );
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
    expectFunctionalError(
      await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, roundNumber: 2, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: null, awayScore: null }) }),
      { status: 422, code: 'MATCH_SIDES_NOT_SET' },
    );
    expectFunctionalError(
      await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 60, awayScore: 70 }) }),
      { status: 422, code: 'MATCH_RESULT_INVALID' },
    );
    // Duke beats Texas; Vermont, a 15 seed, beats Houston, a 2.
    await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 82, awayScore: 60 }) });
    const afterFirstRound = await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 66, awayScore: 71 }) });
    const final = withHomeAwayRead(expectDefined(expectMatchesSchema(SportEventBracketResponseSchema, afterFirstRound.data).matches.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 }))));
    expect([nameOf(expectDefined(final.homeSportEventParticipantId)), nameOf(expectDefined(final.awaySportEventParticipantId))]).toEqual(['Duke', 'Vermont']);

    // After the first round: Duke 1, Vermont 1 + (15 - 2) = 14, Houston and Texas 0; the best two count.
    const totalsOf = async () => Object.fromEntries(
      expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data).entries
        .map((entry) => [entry.entryId, entry.totalScore]),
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
    await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 2, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 70, awayScore: 72 }) });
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

    // The final is decided, so a first-round winner can no longer change; its score still can.
    expectFunctionalError(
      await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 71, awayScore: 66 }) }),
      { status: 409, code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED' },
    );
    const corrected = await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 66, awayScore: 73 }) });
    expect(withHomeAwayRead(expectDefined(expectDefined(corrected.data).matches.find((match) => isAtPlace(match, { roundNumber: 1, matchNumber: 2 }))))).toMatchObject({ status: MatchStatus.COMPLETED, awayScore: 73 });

    // --- Settled ------------------------------------------------------------------------------
    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    expect(await totalsOf()).toEqual({ [entryId]: 31 });
    const settled = await getFunctionalPrisma().contestEntryStanding.findUniqueOrThrow({ where: { contestEntryId: entryId } });
    expect([settled.totalScore, settled.displayPosition]).toEqual([31, '1']);
  });
});
