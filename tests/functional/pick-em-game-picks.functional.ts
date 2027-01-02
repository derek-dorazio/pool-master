import { pickedTeamRow, teamHolder } from '../support/pick-holders';
import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterContest,
  generateInviteLink,
  getContestConfiguration,
  getGamePicks,
  openContest,
  getEvent,
  releaseEvent,
  saveGamePicks,
  submitGamePicks,
  updateEvent,
} from '@poolmaster/contract/sdk';
import type { HeadToHeadEvent } from '@poolmaster/test-data-documents';
import {
  PicksSubmitRefusal,
  ContestEntryStatus,
  ContestFormat,
  ContestStatus,
  isAtPlace,
  PickEmMode,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, contestTemplateFor, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { entrySlotIdOf } from '../support/entry-slots';
import { expectDefined } from '../support/expect-defined';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { sportRowKeys } from '../support/sport-rows';
import { AWAY_SIDE, HOME_SIDE } from '../support/match-sides';
import { rowSideTeam } from '../support/match-rows';
import { unmappedSlotFor } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague } from '../support/test-data-league';
import { tierSetSlotPath } from './tier-set-slot';

// A confidence pick'em week end to end over HTTP (#716). An admin builds a four-team basketball
// event of one round and releases it; the week is its two games. A commissioner creates a CONFIDENCE pick'em contest on it
// and opens it (a ranked one is refused, since the league's feed sends no poll), and the
// commissioner's team and a member's team enter.
//
// The commissioner's team picks both games, is refused submitting an incomplete week, a week
// with a pick left without a confidence value and a week without its tiebreaker (the last game's total
// points), then submits. The first game kicks off (its time and the
// event's start move into the past and the event goes IN_PROGRESS): its pick locks and shows to
// the member, the second game's stays open and hidden, a pick cannot be cleared, but it can be
// swapped to the other team. The member's team, still in draft at the first kickoff, can no
// longer pick.

const RUN = `pick-em-${Date.now()}`;
const TEAMS = ['Duke', 'Vermont', 'Houston', 'Texas'];

const created = { sportEventIds: new Set<string>() };

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.contestEntryRoundMatchPrediction.deleteMany({ where: { sportEventRoundMatch: { sportEventId: { in: eventIds } } } });
    await unlinkContestsFromSportEvents(db, eventIds);
  }
  await deleteTestDataLeagues(db);
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: a pick\'em week (#716)', () => {
  it('submits a confidence week only once complete with each value once and a tiebreaker, then locks and reveals each game at its own kickoff, refusing a change to a started game and allowing a swap', async () => {
    const db = getFunctionalPrisma();
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await db.sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Pickem Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- An event of two games, released ------------------------------------------------------
    const conference = await testDataLeague(db, { sport: Sport.BASKETBALL, name: `Pickem Conference ${RUN}` });
    const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: conference.sportLeagueId, seasonIds: [conference.seasonId] });
    // Two games a day apart, as their feed states them: Duke-Vermont, then Houston-Texas, the home team first.
    const calendar = testDataCalendar();
    const classic: HeadToHeadEvent = {
      externalId: 'classic',
      name: `Pickem Classic ${RUN}`,
      slotKeys: [slotKey],
      startDay: calendar.day(0),
      endDay: calendar.day(1),
      field: TEAMS.map((name, index) => ({ externalId: name, ranking: index + 1 })),
      matches: [
        { slotKey, games: [{ externalId: 'game-1', gameNumber: 1, start: { at: calendar.at(0, 17) }, homeTeam: 'Duke', awayTeam: 'Vermont' }] },
        { slotKey, games: [{ externalId: 'game-2', gameNumber: 1, start: { at: calendar.at(1, 17) }, homeTeam: 'Houston', awayTeam: 'Texas' }] },
      ],
    };
    const season = headToHeadSeason(conference, calendar, { teams: TEAMS.map((name) => ({ externalId: name, name: `${name} ${RUN}` })), events: [classic] });
    await season.load(a);
    const eventId = await loadedEventId(a, conference, classic.externalId);
    created.sportEventIds.add(eventId);
    // The admin holds the event's automatic lifecycle: the test starts it by status.
    expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
    // Release asks every event for its roster setup too: four tiers of one team, and prices.
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 1 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId) })).response?.status).toBe(200);
    await releaseEvent({ client: a, path: { eventId } });
    expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');
    const games = await db.sportEventRoundMatch.findMany({ where: { sportEventId: eventId }, include: { sides: true }, orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }] });
    const [game1, game2] = [expectDefined(games[0]), expectDefined(games[1])];

    // --- A confidence pick'em contest, opened and entered by two teams -------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Pickem Commissioner', leagueName: `Pickem League ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Pickem Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    const templateId = await contestTemplateFor([eventId], ContestType.PICK_EM);
    const contestBody = {
      name: `Confidence ${RUN}`,
      sportEventIds: [eventId],
      templateId,
      contestType: ContestType.PICK_EM,
      configuration: {
        contestType: ContestType.PICK_EM,
        mode: PickEmMode.CONFIDENCE,
        maxEntriesPerSquad: 1,
      },
    };
    // A ranked pick'em (#2165) only where the league's feed sends a weekly poll: this league has none.
    expectFunctionalError(
      await createContest({ throwOnError: false, client: commissioner.client, path: { id: league.id }, body: { ...contestBody, configuration: { ...contestBody.configuration, rankedTopN: 25 } } }),
      { status: 422, code: 'PICK_EM_RANKED_TOP_N_UNAVAILABLE' },
    );
    const contest = await createContest({ throwOnError: false, client: commissioner.client, path: { id: league.id }, body: contestBody });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    expect(expectDefined(contest.data).contest.contestFormat).toBe(ContestFormat.PREDICTION);
    // The rules come back with the top N the request left out written in as null (every game): a
    // client words them from what the API answers and assumes nothing.
    expect(expectDefined((await getContestConfiguration({ client: commissioner.client, path: { id: league.id, contestId } })).data).contest.configuration)
      .toMatchObject({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null });
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    const entryId = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry.id;
    const memberEntryId = expectDefined((await enterContest({ client: member.client, path: { contestId } })).data).entry.id;
    const week = { contestId, entryId, contestSeasonSlotId: entrySlotIdOf(expectDefined(contest.data).contest, eventId) };
    const pick = (game: typeof game1, side: 'home' | 'away', confidence?: number) => ({
      sportEventRoundMatchId: game.id,
      holder: teamHolder(expectDefined(side === 'home' ? rowSideTeam(game, HOME_SIDE) : rowSideTeam(game, AWAY_SIDE))),
      confidence,
    });

    const empty = expectDefined((await getGamePicks({ client: commissioner.client, path: week })).data);
    expect([empty.mode, empty.status, empty.gameCount, empty.pickedCount, empty.submitRefusal]).toEqual([PickEmMode.CONFIDENCE, ContestEntryStatus.DRAFT, 2, 0, PicksSubmitRefusal.PICKS_INCOMPLETE]);
    expect(empty.games.map((game) => game.matchNumber)).toEqual([1, 2]);
    // There are no tie picks (#2016): a pick names its holder, a team or in a bracket a fed seat, and one naming none is refused as a validation error.
    expectFunctionalError(
      // Sent past the generated call, whose types refuse the body this checks.
      await commissioner.client.put({
        throwOnError: false,
        security: [{ scheme: 'bearer', type: 'http' }],
        url: '/api/v1/selections/{contestId}/entries/{entryId}/slots/{contestSeasonSlotId}/game-picks',
        path: week,
        body: { picks: [{ sportEventRoundMatchId: game1.id, confidence: 1 }] },
      }),
      { status: 400, code: 'FST_ERR_VALIDATION' },
    );

    // --- Picking and submitting before the first kickoff ---------------------------------------
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: member.client, path: week, body: { picks: [pick(game1, 'home', 1)] } }),
      { status: 403, code: 'ENTRY_ACCESS_DENIED' },
    );
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: commissioner.client, path: week, body: { picks: [pick(game1, 'home', 3)] } }),
      { status: 422, code: 'PREDICTION_CONFIDENCE_INVALID' },
    );
    const valuesOf = (view: { games: { matchNumber: number; pick: { confidence: number | null } | null }[] }) => view.games.map((game) => [game.matchNumber, game.pick?.confidence]);
    // A first pick sent with no value is given the highest one free.
    const first = expectDefined((await saveGamePicks({ client: commissioner.client, path: week, body: { picks: [pick(game1, 'home')] } })).data);
    expect([valuesOf(first), first.pickedCount]).toEqual([[[1, 2], [2, undefined]], 1]);
    expectFunctionalError(await submitGamePicks({ body: {}, throwOnError: false, client: commissioner.client, path: week }), { status: 409, code: 'PREDICTION_WEEK_INCOMPLETE' });

    // The second game takes the value the first one held, which gives it up in the same save and is left with none.
    const taken = expectDefined((await saveGamePicks({ client: commissioner.client, path: week, body: { picks: [pick(game2, 'away', 2)] } })).data);
    expect([valuesOf(taken), taken.submitRefusal]).toEqual([[[1, null], [2, 2]], PicksSubmitRefusal.CONFIDENCE_MISSING]);
    expectFunctionalError(await submitGamePicks({ body: {}, throwOnError: false, client: commissioner.client, path: week }), { status: 422, code: 'PREDICTION_CONFIDENCE_INVALID' });

    // Each value once, but no tiebreaker yet: the submit may carry it, and one sent without it is refused.
    expect((await saveGamePicks({ client: commissioner.client, path: week, body: { picks: [pick(game1, 'home', 1)] } })).data.submitRefusal).toBeNull();
    // Both hold a value now, so the next save exchanges them.
    expect(valuesOf(expectDefined((await saveGamePicks({ client: commissioner.client, path: week, body: { picks: [pick(game1, 'home', 2)] } })).data))).toEqual([[1, 2], [2, 1]]);
    expectFunctionalError(await submitGamePicks({ body: {}, throwOnError: false, client: commissioner.client, path: week }), { status: 409, code: 'CONTEST_TIEBREAKER_MISSING' });
    // The tiebreaker is the week's last game by kickoff, the second game: its total points.
    const withTiebreaker = expectDefined((await saveGamePicks({ client: commissioner.client, path: week, body: { picks: [], tiebreakerValue: 141 } })).data);
    expect([withTiebreaker.tiebreakerMatchId, withTiebreaker.tiebreakerValue, withTiebreaker.submitRefusal]).toEqual([game2.id, 141, null]);
    const submitted = expectDefined((await submitGamePicks({ body: {}, client: commissioner.client, path: week })).data);
    expect(submitted.status).toBe(ContestEntryStatus.SUBMITTED);

    // Before any kickoff the member sees none of the commissioner's picks.
    const hidden = expectDefined((await getGamePicks({ client: member.client, path: week })).data);
    expect([hidden.ownEntry, hidden.pickedCount]).toEqual([false, 0]);
    expect(hidden.games.map((game) => [game.revealed, game.pick])).toEqual([[false, null], [false, null]]);

    // --- The first game kicks off ---------------------------------------------------------------
    await season.kickOff(a, [{ eventExternalId: classic.externalId, gameExternalId: 'game-1' }]);
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');

    const own = expectDefined((await getGamePicks({ client: commissioner.client, path: week })).data);
    expect(own.games.map((game) => [game.matchNumber, game.locked, game.canPick])).toEqual([[1, true, false], [2, false, true]]);
    // The started game's pick can no longer give up its value.
    expect(own.confidenceValues).toEqual([1]);
    expect(own.status).toBe(ContestEntryStatus.SUBMITTED);

    const revealed = expectDefined((await getGamePicks({ client: member.client, path: week })).data);
    expect(revealed.games.map((game) => [game.matchNumber, game.revealed, pickedTeamRow(game.pick), game.pick?.confidence ?? null])).toEqual([
      [1, true, rowSideTeam(game1, HOME_SIDE), 2],
      [2, false, null, null],
    ]);

    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: commissioner.client, path: week, body: { picks: [pick(game1, 'away', 2)] } }),
      { status: 409, code: 'PREDICTION_GAME_STARTED' },
    );
    const swapped = expectDefined((await saveGamePicks({ client: commissioner.client, path: week, body: { picks: [pick(game2, 'home')] } })).data);
    // A change of team keeps the pick's value, so the submitted week stays valid.
    expect(valuesOf(swapped)).toEqual([[1, 2], [2, 1]]);
    expect(swapped.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(swapped.games.find((game) => isAtPlace(game, { roundNumber: 1, matchNumber: 2 }))?.pick?.holder).toEqual(teamHolder(expectDefined(rowSideTeam(game2, HOME_SIDE))));

    // The member's team was still in draft at the first kickoff: its week no longer counts or changes.
    expectFunctionalError(
      await saveGamePicks({ throwOnError: false, client: member.client, path: { ...week, entryId: memberEntryId }, body: { picks: [pick(game2, 'home', 1)] } }),
      { status: 409, code: 'CONTEST_ENTRY_LOCKED' },
    );
  });
});
