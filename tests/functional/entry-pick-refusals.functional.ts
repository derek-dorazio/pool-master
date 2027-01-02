import { seatHolder } from '../support/pick-holders';
import { randomUUID } from 'node:crypto';
import { SquadStatus } from '@poolmaster/shared/domain';
import { acceptInvitation, acceptTeamOwnerInvitation, autoAssignEventSlotPrices, autoAssignEventSlotTiers, clearSquaresBox, createContest, createSquadOwnerInvitation, drawSquaresNumbers, enterContest, generateInviteLink, getContestEntry, getEvent, getSelectionState, listEventParticipants, openContest, releaseEvent, removeEventParticipant, replaceEventSlotTiers, runContestDraw, saveGamePicks, selectContestPick, submitContestEntry, updateContestEntry, updateEvent, setEventParticipantStatus, type Client, type CreateContestData } from '@poolmaster/contract/sdk';
import { ContestEntryStatus, ContestStatus, ContestType, PeriodUnit, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import {
  buildLeagueWithCommissioner,
  buildRegisteredUser,
  contestTemplateFor,
  promoteToRootAdmin,
  type RegisteredUserContext,
  seedContestFixture,
} from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { RACE_DRIVERS, loadedRaces, releaseRace } from './loaded-race';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekOfGames } from '../support/test-data-league';
import { unmappedSlotFor } from '../support/sync-slots';
import { tierSetSlotPath } from './tier-set-slot';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { entrySlotPath } from '../support/entry-slots';
import { expectDefined } from '../support/expect-defined';

// What a team may do with its entries, and what the pick rooms refuse (#2685). Every owner of a
// team acts on the team's entries, whoever made them: a co-owner picks, submits and renames an
// entry the first owner made. The rooms refuse a driver withdrawn from the field, a late entrant with no
// price in a budget room, an event or slot the contest does not cover, a contest covering no
// event, a draw on a contest that is not a random draw, not open or with nobody in it, a box
// nobody holds, a squares draw before the contest opens, and a seat no play-in feeds.

const RUN = `entry-refusals-${Date.now()}`;

/** The events loaded as test data documents: their leagues take them away (`deleteTestDataLeagues`). */
const loadedEventIds = new Set<string>();

afterAll(async () => {
  await cleanupFunctionalData();
  await unlinkContestsFromSportEvents(getFunctionalPrisma(), [...loadedEventIds]);
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

type CreateBody = CreateContestData['body'];

/** A member joining the league through a one-use invite link, which gives them a team of their own. */
async function joinLeague(commissioner: Client, leagueId: string, member: RegisteredUserContext): Promise<void> {
  const link = await generateInviteLink({ client: commissioner, path: { id: leagueId }, body: { maxUses: 1 } });
  const accepted = await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(link.data, 'invite link').invitation.inviteCode } });
  expect(accepted.data.membership.userId).toBe(member.userId);
}

/** A contest made and opened by the commissioner. Answers its id. */
async function openedContest(commissioner: Client, leagueId: string, body: CreateBody): Promise<string> {
  const made = await createContest({ throwOnError: false, client: commissioner, path: { id: leagueId }, body });
  const contestId = expectDefined(made.data, `contest ${body.name}: ${JSON.stringify(made.error)}`).contest.id;
  expect((await openContest({ client: commissioner, path: { id: leagueId, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
  return contestId;
}

/**
 * A loaded head-to-head event released as a root admin releases one: its lifecycle held, set to two
 * tiers for its two teams, one team a tier, and priced by the Standard profile.
 */
async function releaseGameEvent(client: Client, eventId: string): Promise<void> {
  expect((await updateEvent({ throwOnError: false, client, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
  const slotPath = await tierSetSlotPath(client, eventId);
  expect((await replaceEventSlotTiers({ throwOnError: false, client, path: slotPath, body: { tiers: [1, 2].map((n) => ({ tierKey: `tier-${String(n)}`, tierNumber: n })) } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client, path: slotPath, body: { tierSize: 1 } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client, path: slotPath })).response?.status).toBe(200);
  await releaseEvent({ client, path: { eventId } });
  expect((await getEvent({ client, path: { eventId } })).data.event.status).toBe(SportEventStatus.SCHEDULED);
}

/** The event's one game, as the events sync wrote it from its documents. */
async function onlyGame(sportEventId: string): Promise<{ matchId: string; gameId: string }> {
  const game = await getFunctionalPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { match: { sportEventId } }, select: { id: true, sportEventRoundMatchId: true } });
  return { matchId: game.sportEventRoundMatchId, gameId: game.id };
}

describe('SDK Functional: a team\'s entries and the roster rooms\' refusals', () => {
  let a: Client;
  let commissioner: Client;
  let leagueId: string;
  let alice: RegisteredUserContext;
  let bob: RegisteredUserContext;
  let carol: RegisteredUserContext;
  // A league runs one contest of a format on an event (#3460): a test making another of one gets a race of its own.
  let races: { first: string; second: string; unpriced: string; emptied: string; wrongRoom: string; entryHere: string; entryThere: string; notADraw: string; emptyDraw: string };
  let templates: { tiered: string; budget: string; draw: string };
  let driverRowsOf: (eventId: string) => Promise<string[]>;
  let lateEntrantId: string;

  beforeAll(async () => {
    const admin = await buildRegisteredUser({ displayName: 'Room Steward' });
    await promoteToRootAdmin(admin);
    a = admin.client;
    // The races load as test data documents into a series of the test's own (#3290), each released by the root admin.
    const names = { first: 'Harbour 400', second: 'Valley 500', unpriced: 'Ridge 300', emptied: 'Canyon 200', wrongRoom: 'Bayou 350', entryHere: 'Delta 400', entryThere: 'Prairie 450', notADraw: 'Summit 250', emptyDraw: 'Coast 300' };
    const keys = Object.keys(names) as Array<keyof typeof names>;
    const { season, eventIds } = await loadedRaces(a, getFunctionalPrisma(), {
      leagueName: `Room Series ${RUN}`, suffix: RUN, races: keys.map((key, day) => ({ externalId: key, name: `${names[key]} ${RUN}`, day })),
    });
    races = Object.fromEntries(keys.map((key, index) => [key, expectDefined(eventIds[index])])) as typeof races;
    for (const eventId of eventIds) await releaseRace(a, eventId);
    driverRowsOf = async (eventId: string) => {
      const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
      return RACE_DRIVERS.map((driver) => expectDefined(field.find((row) => row.participant.name === `${driver} ${RUN}`), driver).id);
    };
    // A late entrant the feed adds to a released race's field: its prices were set and locked at
    // release, so nobody can buy him.
    await season.restateField(a, 'unpriced', [{ externalId: 'Late', name: `Late ${RUN}` }]);
    const lateRow = expectDefined(expectDefined((await listEventParticipants({ client: a, path: { eventId: races.unpriced } })).data).participants
      .find((row) => row.participant.name === `Late ${RUN}`), 'the late entrant');
    lateEntrantId = lateRow.participant.id;
    for (const id of Object.values(races)) loadedEventIds.add(id);

    const built = await buildLeagueWithCommissioner({ displayName: 'Room Chief', leagueName: `Room Row ${RUN}` });
    commissioner = built.commissioner.client;
    leagueId = built.league.id;
    [alice, bob, carol] = await Promise.all(['Room Alice', 'Room Bob', 'Room Carol'].map((displayName) => buildRegisteredUser({ displayName })));
    await joinLeague(commissioner, leagueId, alice);
    await joinLeague(commissioner, leagueId, carol);
    // Alice asks Bob, who already has an account, to own her team with her, and he accepts.
    const aliceSquad = await getFunctionalPrisma().squad.findFirstOrThrow({ where: { leagueId, createdBy: alice.userId, status: SquadStatus.ACTIVE }, select: { id: true } });
    const invitation = await createSquadOwnerInvitation({ throwOnError: false, client: alice.client, path: { id: leagueId, squadId: aliceSquad.id }, body: { email: bob.email } });
    const { inviteCode } = expectDefined(invitation.data, `co-owner invite: ${JSON.stringify(invitation.error)}`).invitation;
    await acceptTeamOwnerInvitation({ client: bob.client, body: { inviteCode } });

    // The series' contest types as a migration gives a new league: copies of a seeded series' listing its races.
    const allRaces = Object.values(races);
    templates = { tiered: await contestTemplateFor(allRaces, ContestType.TIERED), budget: await contestTemplateFor(allRaces, ContestType.BUDGET_PICK), draw: await contestTemplateFor(allRaces, ContestType.RANDOM_DRAW) };
  });

  const tieredOn = (sportEventId: string, name: string): CreateBody => ({ name: `${name} ${RUN}`, sportEventIds: [sportEventId], contestType: ContestType.TIERED, templateId: templates.tiered });

  it('lets a co-owner pick, submit and rename the entry the team\'s first owner made, and refuses a blank name and an update naming no field', async () => {
    const contestId = await openedContest(commissioner, leagueId, tieredOn(races.first, 'Co-owners'));
    const entry = expectDefined((await enterContest({ client: alice.client, path: { contestId } })).data, 'Alice\'s entry').entry;
    const rows = await driverRowsOf(races.first);

    // Bob, the team's second owner, fills and submits the entry Alice made: one driver from each tier.
    for (const sportEventParticipantId of rows) {
      const picked = await selectContestPick({ throwOnError: false, client: bob.client, path: { contestId, entryId: entry.id, sportEventParticipantId } });
      expect([picked.error, picked.response?.status]).toEqual([undefined, 200]);
    }
    const submitted = await submitContestEntry({ body: {}, throwOnError: false, client: bob.client, path: await entrySlotPath(bob.client, contestId, entry.id, races.first) });
    expect([submitted.error, submitted.response?.status]).toEqual([undefined, 200]);
    const renamed = await updateContestEntry({ throwOnError: false, client: bob.client, path: { contestId, entryId: entry.id }, body: { name: `Bob's lineup ${RUN}` } });
    expect([renamed.error, renamed.response?.status]).toEqual([undefined, 200]);

    // Alice sees what Bob did to their team's entry.
    const read = expectDefined((await getContestEntry({ client: alice.client, path: { contestId, entryId: entry.id } })).data).entry;
    expect([read.name, read.slots.map((slot) => slot.status)]).toEqual([`Bob's lineup ${RUN}`, [ContestEntryStatus.SUBMITTED]]);

    // A blank name is refused by the request's own shape, and the entry keeps its name.
    expectFunctionalError(await updateContestEntry({ throwOnError: false, client: bob.client, path: { contestId, entryId: entry.id }, body: { name: '   ' } }), { status: 400, code: 'FST_ERR_VALIDATION' });
    expect(expectDefined((await getContestEntry({ client: alice.client, path: { contestId, entryId: entry.id } })).data).entry.name).toBe(`Bob's lineup ${RUN}`);
    // An update naming no field is refused as an invalid request, never answered with a 500.
    expectFunctionalError(await updateContestEntry({ throwOnError: false, client: bob.client, path: { contestId, entryId: entry.id }, body: {} }), { status: 400, code: 'FST_ERR_VALIDATION' });
    // Carol, of another team, cannot pick for it.
    expectFunctionalError(await selectContestPick({ throwOnError: false, client: carol.client, path: { contestId, entryId: entry.id, sportEventParticipantId: expectDefined(rows[0]) } }), { status: 403, code: 'ENTRY_ACCESS_DENIED' });
  });

  it('refuses a new entry with 409 CONTEST_ENTRY_FIELD_NOT_LOADED once a root admin has taken every driver off the open contest\'s race, and writes no entry', async () => {
    const contestId = await openedContest(commissioner, leagueId, tieredOn(races.emptied, 'Emptied field'));
    for (const sportEventParticipantId of await driverRowsOf(races.emptied)) {
      const removed = await removeEventParticipant({ throwOnError: false, client: a, path: { eventId: races.emptied, sportEventParticipantId } });
      expect([removed.error, removed.response?.status]).toEqual([undefined, 204]);
    }

    expectFunctionalError(await enterContest({ throwOnError: false, client: carol.client, path: { contestId } }), { status: 409, code: 'CONTEST_ENTRY_FIELD_NOT_LOADED' });
    expect(await getFunctionalPrisma().contestEntry.count({ where: { contestId } })).toBe(0);
  });

  it('refuses a driver withdrawn from the field after the contest opened, and keeps him off the entry', async () => {
    const contestId = await openedContest(commissioner, leagueId, tieredOn(races.second, 'Withdrawn'));
    const entry = expectDefined((await enterContest({ client: carol.client, path: { contestId } })).data).entry;
    const withdrawn = expectDefined((await driverRowsOf(races.second)).at(-1));
    // A root admin's status on a fed field row is an override of the feed's, so it carries a note.
    const saved = await setEventParticipantStatus({ throwOnError: false, client: a, path: { eventId: races.second, sportEventParticipantId: withdrawn }, body: { toStatus: 'WITHDRAWN', note: 'Withdrawn after the contest opened.' } });
    expect(saved.response?.status).toBe(200);

    const room = expectDefined((await getSelectionState({ client: carol.client, path: { contestId }, query: { entryId: entry.id, sportEventId: races.second } })).data);
    expect(room.selectionGroups?.flatMap((group) => group.participants).find((row) => row.sportEventParticipantId === withdrawn)?.pickRefusal).toBe('WITHDRAWN');
    expectFunctionalError(await selectContestPick({ throwOnError: false, client: carol.client, path: { contestId, entryId: entry.id, sportEventParticipantId: withdrawn } }), { status: 409, code: 'PARTICIPANT_UNAVAILABLE' });
    expect(await getFunctionalPrisma().contestEntryPick.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it('refuses a late entrant with no price in a budget room', async () => {
    const contestId = await openedContest(commissioner, leagueId, { name: `Budget ${RUN}`, sportEventIds: [races.unpriced], contestType: ContestType.BUDGET_PICK, templateId: templates.budget });
    const entry = expectDefined((await enterContest({ client: carol.client, path: { contestId } })).data).entry;
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId: races.unpriced } })).data).participants;
    const unpriced = expectDefined(field.find((row) => row.participant.id === lateEntrantId), 'the late entrant\'s row').id;
    const room = expectDefined((await getSelectionState({ client: carol.client, path: { contestId }, query: { entryId: entry.id } })).data);
    expect(room.selectionGroups?.flatMap((group) => group.participants).find((row) => row.sportEventParticipantId === unpriced)?.pickRefusal).toBe('NO_PRICE');

    expectFunctionalError(await selectContestPick({ throwOnError: false, client: carol.client, path: { contestId, entryId: entry.id, sportEventParticipantId: unpriced } }), { status: 409, code: 'PRICE_MISSING' });
    expect(await getFunctionalPrisma().contestEntryPick.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it('refuses a room for an event the contest does not cover, a submit on a slot it does not cover, and a room for a contest covering no event', async () => {
    const contestId = await openedContest(commissioner, leagueId, tieredOn(races.wrongRoom, 'Wrong room'));
    const entry = expectDefined((await enterContest({ client: carol.client, path: { contestId } })).data).entry;

    expectFunctionalError(await getSelectionState({ throwOnError: false, client: carol.client, path: { contestId }, query: { entryId: entry.id, sportEventId: races.second } }), { status: 404, code: 'CONTEST_EVENT_NOT_IN_CONTEST' });
    expectFunctionalError(await submitContestEntry({ body: {}, throwOnError: false, client: carol.client, path: { contestId, entryId: entry.id, contestSeasonSlotId: randomUUID() } }), { status: 404, code: 'CONTEST_SLOT_NOT_IN_CONTEST' });
    // A contest written before contests covered events (#713) covers none, so it has no room.
    const { contestId: eventless } = await seedContestFixture(leagueId, { name: `No event ${RUN}`, contestType: ContestType.TIERED });
    expectFunctionalError(await getSelectionState({ throwOnError: false, client: commissioner, path: { contestId: eventless } }), { status: 409, code: 'CONTEST_EVENT_REQUIRED' });
  });

  it('answers 404 CONTEST_ENTRY_NOT_FOUND for another contest\'s entry, read or picked for, and saves no pick on either', async () => {
    const contestId = await openedContest(commissioner, leagueId, tieredOn(races.entryHere, 'Entry here'));
    const otherId = await openedContest(commissioner, leagueId, tieredOn(races.entryThere, 'Entry there'));
    const other = expectDefined((await enterContest({ client: carol.client, path: { contestId: otherId } })).data).entry;
    const rows = await driverRowsOf(races.entryThere);

    expectFunctionalError(await getContestEntry({ throwOnError: false, client: carol.client, path: { contestId, entryId: other.id } }), { status: 404, code: 'CONTEST_ENTRY_NOT_FOUND' });
    expectFunctionalError(await selectContestPick({ throwOnError: false, client: carol.client, path: { contestId, entryId: other.id, sportEventParticipantId: expectDefined(rows[0]) } }), { status: 404, code: 'CONTEST_ENTRY_NOT_FOUND' });
    expect(await getFunctionalPrisma().contestEntryPick.count({ where: { entryId: other.id } })).toBe(0);
  });

  it('refuses a draw on a contest that is not a random draw, on a draft, and on an open draw nobody has entered', async () => {
    const tiered = await openedContest(commissioner, leagueId, tieredOn(races.notADraw, 'Not a draw'));
    expectFunctionalError(await runContestDraw({ throwOnError: false, client: commissioner, path: { contestId: tiered } }), { status: 422, code: 'CONTEST_NOT_RANDOM_DRAW' });

    const draft = await createContest({ client: commissioner, path: { id: leagueId }, body: { name: `Draft draw ${RUN}`, sportEventIds: [races.first], contestType: ContestType.RANDOM_DRAW, templateId: templates.draw } });
    expectFunctionalError(await runContestDraw({ throwOnError: false, client: commissioner, path: { contestId: expectDefined(draft.data).contest.id } }), { status: 409, code: 'CONTEST_DRAW_NOT_OPEN' });

    const empty = await openedContest(commissioner, leagueId, { name: `Empty draw ${RUN}`, sportEventIds: [races.emptyDraw], contestType: ContestType.RANDOM_DRAW, templateId: templates.draw });
    expectFunctionalError(await runContestDraw({ throwOnError: false, client: commissioner, path: { contestId: empty } }), { status: 409, code: 'CONTEST_DRAW_NO_ENTRIES' });
    expect(await getFunctionalPrisma().contestEntryPick.count({ where: { entry: { contestId: { in: [tiered, empty] } } } })).toBe(0);
  });
});

describe('SDK Functional: the game rooms\' refusals', () => {
  it('refuses clearing a squares box nobody holds and drawing a board still in Set up, and a pick\'em pick naming a seat no play-in feeds', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Game Room Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const db = getFunctionalPrisma();
    // The title game and a week load as test data documents into a football league of the test's own (#3290).
    const football = await testDataLeague(db, { sport: Sport.FOOTBALL, name: `Game Room Football ${RUN}` });
    const { key: finalKey } = await unmappedSlotFor(db, { sportLeagueId: football.sportLeagueId, seasonIds: [football.seasonId], slotKind: 'FINAL', squaresEligible: true, periods: { unit: PeriodUnit.QUARTER, count: 4 } });
    const { key: weekKey } = await unmappedSlotFor(db, { sportLeagueId: football.sportLeagueId, seasonIds: [football.seasonId] });
    const calendar = testDataCalendar();
    const teams = ['Owls', 'Hawks'];
    const titleGame = weekOfGames({ externalId: 'title-game', name: `Title Game ${RUN}`, slotKey: finalKey, teams, kickoffs: [calendar.at(0, 23)] });
    const weekOne = weekOfGames({ externalId: 'week-1', name: `Week 1 ${RUN}`, slotKey: weekKey, teams, kickoffs: [calendar.at(1, 17)] });
    await headToHeadSeason(football, calendar, { teams: teams.map((team) => ({ externalId: team, name: `${team} ${RUN}` })), events: [titleGame, weekOne] }).load(a);
    const [title, week] = [await loadedEventId(a, football, titleGame.externalId), await loadedEventId(a, football, weekOne.externalId)];
    loadedEventIds.add(title);
    loadedEventIds.add(week);
    for (const eventId of [title, week]) await releaseGameEvent(a, eventId);
    const [titleGameRow, weekGame] = [await onlyGame(title), await onlyGame(week)];
    const [squaresTemplate, pickEmTemplate] = [await contestTemplateFor([title], ContestType.SQUARES), await contestTemplateFor([week], ContestType.PICK_EM)];

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Game Room Chief', leagueName: `Game Room ${RUN}` });
    const c = commissioner.client;

    // Squares: a box nobody holds cannot be cleared, and a board still in Set up cannot be drawn.
    const squaresDraft = await createContest({
      throwOnError: false,
      client: c, path: { id: league.id },
      body: { name: `Squares ${RUN}`, sportEventIds: [title], contestType: ContestType.SQUARES, templateId: squaresTemplate, sportEventRoundMatchGameId: titleGameRow.gameId },
    });
    const squaresId = expectDefined(squaresDraft.data, `squares: ${JSON.stringify(squaresDraft.error)}`).contest.id;
    expectFunctionalError(await drawSquaresNumbers({ throwOnError: false, client: c, path: { contestId: squaresId } }), { status: 409, code: 'SQUARES_DRAW_CLOSED' });
    expect((await openContest({ client: c, path: { id: league.id, contestId: squaresId } })).data.contest.status).toBe(ContestStatus.OPEN);
    expectFunctionalError(await clearSquaresBox({ throwOnError: false, client: c, path: { contestId: squaresId, rowIndex: 3, columnIndex: 4 } }), { status: 404, code: 'SQUARES_BOX_NOT_CLAIMED' });

    // Pick'em: a week has no play-in, so a pick naming a seat is refused and nothing is saved.
    const pickEm = await openedContest(c, league.id, { name: `Pick'em ${RUN}`, sportEventIds: [week], contestType: ContestType.PICK_EM, templateId: pickEmTemplate });
    const entry = expectDefined((await enterContest({ client: c, path: { contestId: pickEm } })).data).entry;
    // The entry's own slot row: the week's one slot, the one its picks are saved on.
    const { contestSeasonSlotId } = await db.contestEntrySlot.findFirstOrThrow({ where: { contestEntryId: entry.id }, select: { contestSeasonSlotId: true } });
    expectFunctionalError(await saveGamePicks({
      throwOnError: false,
      client: c, path: { contestId: pickEm, entryId: entry.id, contestSeasonSlotId },
      body: { picks: [{ sportEventRoundMatchId: weekGame.matchId, holder: seatHolder(randomUUID()) }] },
    }), { status: 422, code: 'PICK_SEAT_NOT_FED' });
    expect(await db.contestEntryPick.count({ where: { entryId: entry.id } })).toBe(0);
  });
});
