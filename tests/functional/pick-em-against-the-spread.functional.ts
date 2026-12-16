import { readEntrySlotId } from '../support/entry-slots';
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
  getEventBracket,
  getGamePicks,
  getPickEmLeaderboard,
  listEventParticipants,
  loadEventBracket,
  openContest,
  recordEventMatchResult,
  getEvent,
  releaseEvent,
  saveGamePicks,
  submitGamePicks,
  updateContestConfiguration,
  updateEventBracketMatch,
} from '@poolmaster/contract/sdk';
import {
  ContestEntryStatus,
  ContestStatus,
  GamePickBasis,
  ScoringDefinition,
  ParticipantStandingStatus,
  PickEmMode,
  PickOutcome,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import {
  GamePicksResponseSchema,
  PickEmLeaderboardResponseSchema,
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
import { AWAY_SIDE, HOME_SIDE, MatchSide, pickSideOf } from '../support/match-sides';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { standardPricingFor } from './standard-pricing';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { insertTestSportLeague } from '../support/test-sport-league';
import { bracketMatch, dtoSideTeam, matchEdit, readHomeAway, resultBody } from '../support/match-requests';
import { setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';

// A pick'em week scored against the spread end to end over HTTP (#720). An admin releases a week of
// four unlinked basketball games and sets three spreads; a straight-up pool against the spread is
// refused until the fourth is set too. Two teams enter and pick, and one game's spread is then
// refused a change because it has picks.
//
// Spreads, from the home side, and results:
//   game 1: Duke -3.5 beats Vermont by 3        -> Vermont covers
//   game 2: Houston +6.5 loses to Texas by 4    -> Houston covers
//   game 3: Purdue -3 beats Akron by 3          -> push, worth nothing to either side
//   game 4: Baylor PK beats Colgate by 10       -> Baylor covers
//
// Alice picks every home team: game 2 and game 4 cover, game 3 pushes, so 2 points. Bob picks
// every away team: game 1 covers, game 3 pushes, so 1 point, though his teams won only one game.
//
// Every date is fixed in 2099, so the server's real clock never reaches the week: the admin
// starts and completes it by status.

const RUN = `pick-em-ats-${Date.now()}`;
const TEAMS = ['Duke', 'Vermont', 'Houston', 'Texas', 'Purdue', 'Akron', 'Baylor', 'Colgate'];
const START = '2099-09-10T17:00:00.000Z';

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.contestEntryRoundMatchPrediction.deleteMany({ where: { sportEventRoundMatch: { sportEventId: { in: eventIds } } } });
    await unlinkContestsFromSportEvents(db, eventIds);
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

type Client = Awaited<ReturnType<typeof buildRegisteredUser>>['client'];
type Side = 'home' | 'away';

describe('SDK Functional: a pick\'em week against the spread (#720)', () => {
  it('needs every spread before a pool against the spread is built, locks a picked game\'s spread, and scores the team that covers with a game on the spread a push', async () => {
    const db = getFunctionalPrisma();
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await db.sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Spread Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- A released week of four games ------------------------------------------------------------
    const conference = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.BASKETBALL, name: `Spread Conference ${RUN}` });
    const sportLeagueId = conference.id;
    created.sportLeagueIds.add(sportLeagueId);
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const event = await createTestEvent({
      client: a,
      body: { sportLeagueId: sportLeagueId, championshipYear: 2099, name: `Spread Week ${RUN}`, startDate: START, rounds: 1, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
    created.sportEventIds.add(eventId);
    expect((await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: teamIds } })).data.added).toBe(TEAMS.length);
    // Release asks every event for its roster setup too: seeds, tiers and prices.
    expect((await setFieldRows({
      client: a,
      path: { eventId },
      body: { rows: TEAMS.map((team, index) => ({ playerName: `${team} ${RUN}`, seedNumber: index + 1 })) },
    })).response?.status).toBe(200);
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 2 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const rowOf = (team: string) => expectDefined(field.find((row) => row.participant.name === `${team} ${RUN}`), team).id;
    const loaded = await loadEventBracket({
      throwOnError: false,
      client: a,
      path: { eventId },
      body: {
        matches: [0, 1, 2, 3].map((index) => bracketMatch({
          matchNumber: index + 1,
          roundNumber: 1,
          homeSportEventParticipantId: rowOf(expectDefined(TEAMS[index * 2])),
          awaySportEventParticipantId: rowOf(expectDefined(TEAMS[index * 2 + 1])),
          isNeutralSite: false,
          scheduledDate: START,
          advancesTo: null,
        })),
      },
    });
    expect([loaded.error, loaded.response?.status]).toEqual([undefined, 200]);
    const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
    expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);

    const setSpread = (matchNumber: number, homeSpread: number | null) =>
      updateEventBracketMatch({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber }, body: matchEdit({ homeSpread }) });
    for (const [matchNumber, homeSpread] of [[1, -3.5], [2, 6.5], [3, -3]] as const) {
      const set = await setSpread(matchNumber, homeSpread);
      expect([set.error, set.data && readHomeAway(set.data.match).homeSpread]).toEqual([undefined, homeSpread]);
    }
    expectFunctionalError(
      await updateEventBracketMatch({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber: 4 }, body: matchEdit({ homeSpread: 2.25 }) }),
      { status: 400, code: 'FST_ERR_VALIDATION' },
    );
    // A released game's spread can change but not be cleared: a pool that took the week checked it once.
    expectFunctionalError(await setSpread(1, null), { status: 422, code: 'MATCH_SPREAD_REQUIRED' });
    const games = expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches;
    const game = (matchNumber: number) => expectDefined(games.find((match) => match.matchNumber === matchNumber), `game ${matchNumber}`);
    const pick = (matchNumber: number, side: Side) => ({
      sportEventRoundMatchId: game(matchNumber).id,
      sportEventParticipantId: expectDefined(dtoSideTeam(game(matchNumber), side === 'home' ? 2 : 1)),
    });

    // --- A pool against the spread waits on the last spread -------------------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Spread Commissioner', leagueName: `Spread Pool ${RUN}` });
    const alice = commissioner;
    const bob = await buildRegisteredUser({ displayName: 'Spread Bob' });
    const invite = await generateInviteLink({ client: alice.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: bob.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    const createAts = async () => createContest({
      throwOnError: false,
      client: alice.client,
      path: { id: league.id },
      body: {
        name: `Against the Spread ${RUN}`,
        sportEventIds: [eventId],
        // A pool against the spread is made from a setup whose scoring is (#2016, #2018).
        templateId: await contestTemplateFor([eventId], ContestType.PICK_EM, { pickBasis: GamePickBasis.AGAINST_THE_SPREAD }),
        contestType: ContestType.PICK_EM,
        configuration: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, maxEntriesPerSquad: 1 },
      },
    });
    // The league's straight-up setup offers no spread, so a pool made from it cannot be against one.
    expectFunctionalError(await createContest({
      throwOnError: false,
      client: alice.client,
      path: { id: league.id },
      body: {
        name: `Not Against the Spread ${RUN}`,
        sportEventIds: [eventId],
        templateId: await contestTemplateFor([eventId], ContestType.PICK_EM, { pickBasis: GamePickBasis.STRAIGHT_UP }),
        contestType: ContestType.PICK_EM,
        configuration: {
          contestType: ContestType.PICK_EM,
          mode: PickEmMode.STRAIGHT_UP,
          maxEntriesPerSquad: 1,
          scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } },
        },
      },
    }), { status: 422, code: 'CONTEST_SPREAD_NOT_OFFERED' });
    expectFunctionalError(await createAts(), { status: 422, code: 'CONTEST_EVENT_SPREAD_MISSING' });
    const levelSpread = expectDefined((await setSpread(4, 0)).data).match;
    // Side 1 holds the spread (#2184): a pick'em even game is 0 either way.
    expect([readHomeAway(levelSpread).homeSpread, levelSpread.sides.map((side) => side.spread)]).toEqual([0, [0, null]]);
    const contest = await createAts();
    expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
    const contestId = expectDefined(contest.data).contest.id;
    // Every setup against the spread is switched off until a feed sends spreads (#2360); a pool
    // already made from one is still edited, since only a new contest is refused an inactive setup.
    const { templateId } = await db.contestConfiguration.findFirstOrThrow({ where: { contestId }, select: { templateId: true } });
    await db.contestConfigTemplate.update({ where: { id: templateId }, data: { active: false } });
    const edited = await updateContestConfiguration({
      throwOnError: false,
      client: alice.client,
      path: { id: league.id, contestId },
      body: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, maxEntriesPerSquad: 1 },
    });
    expect([edited.error, edited.response?.status]).toEqual([undefined, 200]);
    // An edit that sends no scoring keeps the contest's pick basis (#2018).
    expect(expectDefined(edited.data).contest.configuration.scoring).toEqual({ scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } });
    expect((await openContest({ client: alice.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const entryOf = async (client: Client) => expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
    const entries = { alice: await entryOf(alice.client), bob: await entryOf(bob.client) };
    const contestSeasonSlotId = await readEntrySlotId(alice.client, contestId, eventId);
    const path = (entryId: string) => ({ contestId, entryId, contestSeasonSlotId });

    // --- Picks: the week screen carries each spread ---------------------------------------------
    const aliceWeek = expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client: alice.client, path: path(entries.alice) })).data);
    expect(aliceWeek.againstTheSpread).toBe(true);
    // Side 1, the away side, carries the spread: the opposite of the home team's.
    expect(aliceWeek.games.map((each) => [each.matchNumber, pickSideOf(each, AWAY_SIDE).spread, pickSideOf(each, HOME_SIDE).spread])).toEqual([[1, 3.5, null], [2, -6.5, null], [3, 3, null], [4, 0, null]]);
    for (const [client, entryId, side, tiebreakerValue] of [
      [alice.client, entries.alice, 'home', 140],
      [bob.client, entries.bob, 'away', 120],
    ] as const) {
      await saveGamePicks({ client, path: path(entryId), body: { picks: [1, 2, 3, 4].map((matchNumber) => pick(matchNumber, side)), tiebreakerValue } });
      expect((await submitGamePicks({ client, path: path(entryId) })).data.status).toBe(ContestEntryStatus.SUBMITTED);
    }

    // A picked game's spread is fixed: a correction now would change picks already made.
    expectFunctionalError(await setSpread(1, -4), { status: 409, code: 'MATCH_SPREAD_LOCKED' });

    // --- The week plays and settles against the spread ------------------------------------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    for (const [matchNumber, homeScore, awayScore] of [[1, 70, 67], [2, 60, 64], [3, 73, 70], [4, 80, 70]] as const) {
      const recorded = await recordEventMatchResult({
        throwOnError: false,
        client: a,
        path: { eventId, roundNumber: 1, matchNumber },
        body: resultBody({ winnerSide: homeScore > awayScore ? MatchSide.HOME : MatchSide.AWAY, homeScore, awayScore }),
      });
      expect([recorded.error, recorded.response?.status]).toEqual([undefined, 200]);
    }
    // A week has no winner of its own (#768): every team's game is played, none is ranked.
    const weekField = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    expect(weekField.map((row) => [row.standing?.position, row.standing?.displayPosition, row.standing?.status])).toEqual(
      TEAMS.map(() => [null, null, ParticipantStandingStatus.COMPLETE]),
    );
    const outcomes = async (client: Client, entryId: string) => expectMatchesSchema(GamePicksResponseSchema, (await getGamePicks({ client, path: path(entryId) })).data)
      .games.map((each) => [each.matchNumber, each.pick?.outcome, each.pick?.points]);
    expect(await outcomes(alice.client, entries.alice)).toEqual([
      [1, PickOutcome.BUSTED, 0],
      [2, PickOutcome.CORRECT, 1],
      [3, PickOutcome.PUSH, 0],
      [4, PickOutcome.CORRECT, 1],
    ]);
    expect(await outcomes(bob.client, entries.bob)).toEqual([
      [1, PickOutcome.CORRECT, 1],
      [2, PickOutcome.BUSTED, 0],
      [3, PickOutcome.PUSH, 0],
      [4, PickOutcome.BUSTED, 0],
    ]);

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    const board = expectMatchesSchema(PickEmLeaderboardResponseSchema, (await getPickEmLeaderboard({ client: bob.client, path: { contestId } })).data);
    expect(board).toMatchObject({ mode: PickEmMode.STRAIGHT_UP, againstTheSpread: true });
    expect(board.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.totalPoints])).toEqual([
      [entries.alice, '1', 2],
      [entries.bob, '2', 1],
    ]);
  });
});
