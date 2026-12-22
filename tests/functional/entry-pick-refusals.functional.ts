import { randomUUID } from 'node:crypto';
import { SquadStatus } from '@poolmaster/shared/domain';
import { acceptInvitation, addEventParticipants, clearSquaresBox, createContest, createParticipant, createSquadOwnerInvitation, drawSquaresNumbers, enterContest, generateInviteLink, getContestEntry, getSelectionState, listContestConfigTemplates, listEventParticipants, listSportLeagues, openContest, removeEventParticipant, runContestDraw, saveGamePicks, selectContestPick, submitContestEntry, updateContestEntry, setEventParticipantStatus, type Client, type CreateContestData } from '@poolmaster/contract/sdk';
import { ContestEntryStatus, ContestStatus, ContestType, PeriodUnit, SlotKind, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import {
  buildLeagueWithCommissioner,
  buildRegisteredUser,
  contestTemplateFor,
  createTestEvent,
  promoteToRootAdmin,
  type RegisteredUserContext,
  seedContestFixture,
} from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { RACE_DRIVERS, raceDrivers, releasedRace } from './released-race';
import { deleteRunParticipants } from './season-seats';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { entrySlotPath } from '../support/entry-slots';
import { expectDefined } from '../support/expect-defined';
import type { TestRoundSlot } from '../support/event-edition';
import { createMatchRow } from '../support/match-rows';
import { deleteTestSportLeagues } from '../support/test-slots';
import { insertTestSportLeague } from '../support/test-sport-league';

// What a team may do with its entries, and what the pick rooms refuse (#2685). Every owner of a
// team acts on the team's entries, whoever made them: a co-owner picks, submits and renames an
// entry the first owner made. The rooms refuse a driver withdrawn from the field, a late entrant with no
// price in a budget room, an event or slot the contest does not cover, a contest covering no
// event, a draw on a contest that is not a random draw, not open or with nobody in it, a box
// nobody holds, a squares draw before the contest opens, and a seat no play-in feeds.

const RUN = `entry-refusals-${Date.now()}`;
const YEAR = 2099;

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await unlinkContestsFromSportEvents(db, eventIds);
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await deleteRunParticipants(db, [...created.participantIds], { unfieldedOnly: false });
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
 * A test event made through the API and then marked released in the database, standing in for an
 * event a root admin released, with `participantIds` as its field.
 */
async function markedReleased(client: Client, event: { sportLeagueId: string; name: string; startDate: string; participantIds: readonly string[]; roundSlots?: TestRoundSlot[]; rounds?: number }): Promise<string> {
  const made = await createTestEvent({
    client,
    body: { sportLeagueId: event.sportLeagueId, championshipYear: YEAR, name: `${event.name} ${RUN}`, startDate: event.startDate, autoLifecycleEnabled: false, ...(event.roundSlots && { roundSlots: event.roundSlots }), ...(event.rounds !== undefined && { rounds: event.rounds }) },
  });
  const eventId = expectDefined(made.data, `event ${event.name}`).event.id;
  created.sportEventIds.add(eventId);
  expect((await addEventParticipants({ client, path: { eventId }, body: { participantIds: [...event.participantIds] } })).data.added).toBe(event.participantIds.length);
  await getFunctionalPrisma().sportEvent.update({ where: { id: eventId }, data: { status: SportEventStatus.SCHEDULED } });
  return eventId;
}

/** One game between the event's first two field rows, in its first round, as the events sync writes it. */
async function oneGame(sportEventId: string, kickoff: string): Promise<{ matchId: string; gameId: string; teamRowIds: [string, string] }> {
  const db = getFunctionalPrisma();
  const [field, round] = await Promise.all([
    db.sportEventParticipant.findMany({ where: { sportEventId }, orderBy: { id: 'asc' }, take: 2, select: { id: true } }),
    db.sportEventRound.findFirstOrThrow({ where: { sportEventId }, select: { id: true, sportEventSlotId: true } }),
  ]);
  const teamRowIds: [string, string] = [expectDefined(field[0]).id, expectDefined(field[1]).id];
  const match = await createMatchRow(db, {
    sportEventId, sportEventRoundId: round.id, sportEventSlotId: expectDefined(round.sportEventSlotId), matchNumber: 1,
    teams: teamRowIds, isNeutralSite: false, scheduledDate: new Date(kickoff),
  });
  const game = await db.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
  return { matchId: match.id, gameId: game.id, teamRowIds };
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
    const series = expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.AUTO_RACING } })).data).sportLeagues;
    const nascar = expectDefined(series.find((league) => league.name === 'NASCAR Cup Series'));
    const driverIds = await raceDrivers(a, nascar.id, RUN);
    for (const id of driverIds) created.participantIds.add(id);
    driverRowsOf = async (eventId: string) => {
      const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
      return RACE_DRIVERS.map((driver) => expectDefined(field.find((row) => row.participant.name === `${driver} ${RUN}`), driver).id);
    };
    const race = (name: string, startDate: string) => releasedRace(a, {
      sportLeagueId: nascar.id, championshipYear: YEAR, name: `${name} ${RUN}`, startDate, driverIds, suffix: RUN,
    });
    races = {
      first: await race('Harbour 400', '2099-05-03T19:30:00.000Z'),
      second: await race('Valley 500', '2099-05-10T19:30:00.000Z'),
      unpriced: await race('Ridge 300', '2099-05-17T19:30:00.000Z'),
      emptied: await race('Canyon 200', '2099-05-24T19:30:00.000Z'),
      wrongRoom: await race('Bayou 350', '2099-05-31T19:30:00.000Z'),
      entryHere: await race('Delta 400', '2099-06-07T19:30:00.000Z'),
      entryThere: await race('Prairie 450', '2099-06-14T19:30:00.000Z'),
      notADraw: await race('Summit 250', '2099-06-21T19:30:00.000Z'),
      emptyDraw: await race('Coast 300', '2099-06-28T19:30:00.000Z'),
    };
    // A late entrant added to a released race's field: its prices were set and locked at release,
    // so nobody can buy him.
    const lateEntrant = await createParticipant({ client: a, body: { sportLeagueId: nascar.id, participantType: 'INDIVIDUAL', name: `Late ${RUN}` } });
    lateEntrantId = expectDefined(lateEntrant.data, 'late entrant').participant.id;
    created.participantIds.add(lateEntrantId);
    const added = await addEventParticipants({ throwOnError: false, client: a, path: { eventId: races.unpriced }, body: { participantIds: [lateEntrantId] } });
    expect([added.error, added.data?.added]).toEqual([undefined, 1]);
    for (const id of Object.values(races)) created.sportEventIds.add(id);

    const built = await buildLeagueWithCommissioner({ displayName: 'Room Chief', leagueName: `Room Row ${RUN}` });
    commissioner = built.commissioner.client;
    leagueId = built.league.id;
    [alice, bob, carol] = await Promise.all(['Room Alice', 'Room Bob', 'Room Carol'].map((displayName) => buildRegisteredUser({ displayName })));
    await joinLeague(commissioner, leagueId, alice);
    await joinLeague(commissioner, leagueId, carol);
    // Alice asks Bob, who already has an account, to own her team with her: he is seated on it at once.
    const aliceSquad = await getFunctionalPrisma().squad.findFirstOrThrow({ where: { leagueId, createdBy: alice.userId, status: SquadStatus.ACTIVE }, select: { id: true } });
    const invitation = await createSquadOwnerInvitation({ throwOnError: false, client: alice.client, path: { id: leagueId, squadId: aliceSquad.id }, body: { email: bob.email } });
    expect(expectDefined(invitation.data, `co-owner invite: ${JSON.stringify(invitation.error)}`).invitation.status).toBe('ACCEPTED');

    const listed = expectDefined((await listContestConfigTemplates({ client: commissioner, query: { sportLeagueId: nascar.id } })).data).templates;
    const defaultOf = (contestType: ContestType) => expectDefined(listed.find((template) => template.isDefault && template.contestType === contestType), `NASCAR's default ${contestType}`).id;
    templates = { tiered: defaultOf(ContestType.TIERED), budget: defaultOf(ContestType.BUDGET_PICK), draw: defaultOf(ContestType.RANDOM_DRAW) };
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
    const submitted = await submitContestEntry({ throwOnError: false, client: bob.client, path: await entrySlotPath(bob.client, contestId, entry.id, races.first) });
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

  it('refuses a new entry with 400 CONTEST_ENTRY_FIELD_NOT_LOADED once a root admin has taken every driver off the open contest\'s race, and writes no entry', async () => {
    const contestId = await openedContest(commissioner, leagueId, tieredOn(races.emptied, 'Emptied field'));
    for (const sportEventParticipantId of await driverRowsOf(races.emptied)) {
      const removed = await removeEventParticipant({ throwOnError: false, client: a, path: { eventId: races.emptied, sportEventParticipantId } });
      expect([removed.error, removed.response?.status]).toEqual([undefined, 204]);
    }

    expectFunctionalError(await enterContest({ throwOnError: false, client: carol.client, path: { contestId } }), { status: 400, code: 'CONTEST_ENTRY_FIELD_NOT_LOADED' });
    expect(await getFunctionalPrisma().contestEntry.count({ where: { contestId } })).toBe(0);
  });

  it('refuses a driver withdrawn from the field after the contest opened, and keeps him off the entry', async () => {
    const contestId = await openedContest(commissioner, leagueId, tieredOn(races.second, 'Withdrawn'));
    const entry = expectDefined((await enterContest({ client: carol.client, path: { contestId } })).data).entry;
    const withdrawn = expectDefined((await driverRowsOf(races.second)).at(-1));
    const saved = await setEventParticipantStatus({ throwOnError: false, client: a, path: { eventId: races.second, sportEventParticipantId: withdrawn }, body: { toStatus: 'WITHDRAWN', note: null } });
    expect(saved.response?.status).toBe(200);

    expectFunctionalError(await selectContestPick({ throwOnError: false, client: carol.client, path: { contestId, entryId: entry.id, sportEventParticipantId: withdrawn } }), { status: 400, code: 'PARTICIPANT_UNAVAILABLE' });
    expect(await getFunctionalPrisma().contestEntryPick.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it('refuses a late entrant with no price in a budget room', async () => {
    const contestId = await openedContest(commissioner, leagueId, { name: `Budget ${RUN}`, sportEventIds: [races.unpriced], contestType: ContestType.BUDGET_PICK, templateId: templates.budget });
    const entry = expectDefined((await enterContest({ client: carol.client, path: { contestId } })).data).entry;
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId: races.unpriced } })).data).participants;
    const unpriced = expectDefined(field.find((row) => row.participant.id === lateEntrantId), 'the late entrant\'s row').id;

    expectFunctionalError(await selectContestPick({ throwOnError: false, client: carol.client, path: { contestId, entryId: entry.id, sportEventParticipantId: unpriced } }), { status: 400, code: 'PRICE_MISSING' });
    expect(await getFunctionalPrisma().contestEntryPick.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it('refuses a room for an event the contest does not cover, a submit on a slot it does not cover, and a room for a contest covering no event', async () => {
    const contestId = await openedContest(commissioner, leagueId, tieredOn(races.wrongRoom, 'Wrong room'));
    const entry = expectDefined((await enterContest({ client: carol.client, path: { contestId } })).data).entry;

    expectFunctionalError(await getSelectionState({ throwOnError: false, client: carol.client, path: { contestId }, query: { entryId: entry.id, sportEventId: races.second } }), { status: 404, code: 'CONTEST_EVENT_NOT_IN_CONTEST' });
    expectFunctionalError(await submitContestEntry({ throwOnError: false, client: carol.client, path: { contestId, entryId: entry.id, contestSeasonSlotId: randomUUID() } }), { status: 404, code: 'CONTEST_SLOT_NOT_IN_CONTEST' });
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
    expectFunctionalError(await runContestDraw({ throwOnError: false, client: commissioner, path: { contestId: tiered } }), { status: 409, code: 'CONTEST_NOT_RANDOM_DRAW' });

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
    const { id: sportLeagueId } = await insertTestSportLeague(db, { sport: Sport.FOOTBALL, name: `Game Room Football ${RUN}` });
    created.sportLeagueIds.add(sportLeagueId);
    const teamIds: string[] = [];
    for (const team of ['Owls', 'Hawks']) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } });
      const id = expectDefined(participant.data, team).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const title = await markedReleased(a, {
      sportLeagueId, name: 'Title Game', startDate: '2099-02-07T23:30:00.000Z', participantIds: teamIds,
      roundSlots: [{ slotKind: SlotKind.FINAL, squaresEligible: true, periods: { unit: PeriodUnit.QUARTER, count: 4 } }],
    });
    const week = await markedReleased(a, { sportLeagueId, name: 'Week 1', startDate: '2099-09-10T17:00:00.000Z', rounds: 1, participantIds: teamIds });
    const titleGame = await oneGame(title, '2099-02-07T23:30:00.000Z');
    const weekGame = await oneGame(week, '2099-09-10T17:00:00.000Z');
    const [squaresTemplate, pickEmTemplate] = [await contestTemplateFor([title], ContestType.SQUARES), await contestTemplateFor([week], ContestType.PICK_EM)];

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Game Room Chief', leagueName: `Game Room ${RUN}` });
    const c = commissioner.client;

    // Squares: a box nobody holds cannot be cleared, and a board still in Set up cannot be drawn.
    const squaresDraft = await createContest({
      throwOnError: false,
      client: c, path: { id: league.id },
      body: { name: `Squares ${RUN}`, sportEventIds: [title], contestType: ContestType.SQUARES, templateId: squaresTemplate, sportEventRoundMatchGameId: titleGame.gameId },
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
      body: { picks: [{ sportEventRoundMatchId: weekGame.matchId, fedSeasonSeatId: randomUUID() }] },
    }), { status: 422, code: 'PICK_SEAT_NOT_FED' });
    expect(await db.contestEntryPick.count({ where: { entryId: entry.id } })).toBe(0);
  });
});
