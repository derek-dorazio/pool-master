import { randomUUID } from 'node:crypto';
import {
  addEventParticipants,
  createParticipant,
  getEvent,
  getSeasonSeedGroups,
  getSeasonSlotBracketSeats,
  listEventParticipants,
  loadSeasonSlotProviderSeeds,
  setSeasonSlotBracketSeats,
  setSeasonSlotPlayInLinks,
  setSeasonTeams,
  updateEventParticipants,
} from '@poolmaster/contract/sdk';
import { ProviderSyncFindingKind, ProviderSyncFindingStatus, Sport } from '@poolmaster/shared/domain';
import { SeasonSeedGroupListResponseSchema, SeasonSlotBracketSeatsResponseSchema, SeasonTeamListResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, createTestEvent, promoteToRootAdmin, roundSlotDefinitionIds } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { insertTestSportLeague } from '../support/test-sport-league';
import { deleteTestSportLeagues } from '../support/test-slots';

// A root admin sets a postseason's Season slot bracket seats over HTTP (#2182, #2053) where the feed
// sends no seed: the seats dialog's read names each seat with the Season teams its group allows, a
// save writes the chosen teams, the event playing the slot gives each seated team its seat's seed
// and keeps a warning open until every seat holds a team, and a team in two seats, a team outside
// the Season and a released event are refused. A league whose provider sends no seeds has none to
// load (10h.2c.4). A play-in slot's links send its winner into a main-round seat, which then holds
// no team of its own (10h.2f.2).

const RUN = `bracket-seats-${Date.now()}`;
const TEAMS = ['Owls', 'Hawks', 'Crows', 'Doves'];
const ROUND_SLOTS = [{ slotKind: 'SEMIFINAL', key: `SEAT_SF_${randomUUID().slice(0, 8).toUpperCase()}` }, { slotKind: 'FINAL', key: `SEAT_F_${randomUUID().slice(0, 8).toUpperCase()}` }] as const;
const created = { sportEventIds: new Set<string>(), participantIds: new Set<string>(), sportLeagueIds: new Set<string>() };

afterAll(async () => {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  await cleanupFunctionalData();
  if (eventIds.length) {
    await db.providerSyncFinding.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.sportLeagueIds.size) {
    await db.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { sportLeagueId: { in: [...created.sportLeagueIds] } }, data: { seasonTeamId: null } });
    // A group seeding one conference holds its conference: it goes before the league's conferences do,
    // and its seats, Season and definition, go before it.
    const conferenceGroupIds = (await db.sportLeagueCompetitionSeedGroup.findMany({ where: { sportLeagueId: { in: [...created.sportLeagueIds] }, conferenceId: { not: null } }, select: { id: true } })).map((group) => group.id);
    await db.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueId: { in: [...created.sportLeagueIds] } } });
    await db.sportLeagueCompetitionSlotBracketSeat.deleteMany({ where: { seedGroupId: { in: conferenceGroupIds } } });
    await db.sportLeagueCompetitionSeedGroup.deleteMany({ where: { sportLeagueId: { in: [...created.sportLeagueIds] }, conferenceId: { not: null } } });
  }
  if (created.participantIds.size) await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  if (created.sportLeagueIds.size) await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  await disconnectFunctionalPrisma();
});

let leagueCount = 0;
const PLAY_IN_SLOTS = [{ slotKind: 'PLAY_IN', key: `SEAT_PI_${randomUUID().slice(0, 8).toUpperCase()}` }, ...ROUND_SLOTS] as const;

/** A league's four-team postseason with one league-wide seed group: 1 v 4 and 2 v 3 in the semifinal, as a migration seats it. */
async function seatedLeague(): Promise<string> {
  const db = getFunctionalPrisma();
  await db.sport.upsert({ where: { sport: Sport.BASKETBALL }, create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) }, update: {} });
  const { id: sportLeagueId } = await insertTestSportLeague(db, { sport: Sport.BASKETBALL, name: `Seat League ${RUN} ${String(++leagueCount)}` });
  created.sportLeagueIds.add(sportLeagueId);
  const [semifinalId] = await roundSlotDefinitionIds(sportLeagueId, ROUND_SLOTS);
  const { sportLeagueCompetitionId } = await db.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: semifinalId }, select: { sportLeagueCompetitionId: true } });
  const group = await db.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId, sportLeagueCompetitionId, code: 'LEAGUE', name: 'League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
  });
  await db.sportLeagueCompetitionSlotBracketSeat.createMany({
    data: [[1, 1, 1], [4, 1, 2], [2, 2, 1], [3, 2, 2]].map(([seed, matchNumber, startingSideNumber]) => ({
      sportLeagueCompetitionId, sportLeagueCompetitionSlotId: semifinalId, seedGroupId: group.id, seed, matchNumber, startingSideNumber,
    })),
  });
  return sportLeagueId;
}

describe('SDK Functional: a Season slot\'s bracket seats', () => {
  it('lets a root admin fill a draft\'s empty Season seats from the bracket, keeping a warning open until every seat holds a team and giving each seated team its seat\'s seed, and refuses a team twice, a team outside the Season, a seat of another slot, an announcement in the future, a Season team listed twice or with a division but no conference, a seed load for a league whose provider sends none, and a released event', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Seats Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const sportLeagueId = await seatedLeague();
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const id = expectDefined((await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } })).data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const teamOf = (team: string) => expectDefined(teamIds[TEAMS.indexOf(team)], team);
    const event = await createTestEvent({
      client: a,
      body: { sportLeagueId, championshipYear: 2099, name: `Playoffs ${RUN}`, startDate: '2099-04-18T17:00:00.000Z', roundSlots: ROUND_SLOTS, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
    created.sportEventIds.add(eventId);
    const [semifinal, final] = expectDefined(event.data).event.slots;
    // The Season's teams, each in its conference: the teams a root admin can seat.
    const { sportLeagueSeasonId } = await db.sportEvent.findUniqueOrThrow({ where: { id: eventId }, select: { sportLeagueSeasonId: true } });
    const conference = await db.sportLeagueConference.create({ data: { sportLeagueId, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
    const seasonId = expectDefined(sportLeagueSeasonId, 'the event\'s Season');
    // A test league has no team sync, so a root admin sets its Season's teams (10h.2c.5).
    const seasonTeams = await setSeasonTeams({ client: a, path: { sportLeagueSeasonId: seasonId }, body: { teams: teamIds.map((participantId) => ({ participantId, conferenceId: conference.id, divisionId: null })) } });
    const byTeam = (left: string, right: string) => left.localeCompare(right);
    expect(expectMatchesSchema(SeasonTeamListResponseSchema, seasonTeams.data).teams.map((team) => `${team.participantId} ${team.conferenceId}`).sort(byTeam))
      .toEqual(teamIds.map((participantId) => `${participantId} ${conference.id}`).sort(byTeam));
    expectFunctionalError(
      await setSeasonTeams({ throwOnError: false, client: a, path: { sportLeagueSeasonId: seasonId }, body: { teams: [{ participantId: randomUUID(), conferenceId: conference.id, divisionId: null }] } }),
      { status: 422, code: 'SEASON_TEAM_NOT_IN_LEAGUE' },
    );
    expectFunctionalError(
      await setSeasonTeams({ throwOnError: false, client: a, path: { sportLeagueSeasonId: seasonId }, body: { teams: [{ participantId: teamIds[0], conferenceId: randomUUID(), divisionId: null }] } }),
      { status: 422, code: 'SEASON_TEAM_CONFERENCE_NOT_IN_LEAGUE' },
    );
    expectFunctionalError(
      await setSeasonTeams({ throwOnError: false, client: a, path: { sportLeagueSeasonId: seasonId }, body: { teams: [teamIds[0], teamIds[0]].map((participantId) => ({ participantId, conferenceId: conference.id, divisionId: null })) } }),
      { status: 422, code: 'SEASON_TEAM_LISTED_TWICE' },
    );
    expectFunctionalError(
      await setSeasonTeams({ throwOnError: false, client: a, path: { sportLeagueSeasonId: seasonId }, body: { teams: [{ participantId: teamIds[0], conferenceId: null, divisionId: randomUUID() }] } }),
      { status: 422, code: 'SEASON_TEAM_DIVISION_NOT_IN_CONFERENCE' },
    );
    await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: teamIds.slice(0, 3) } });
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const rowOf = (team: string) => expectDefined(field.find((row) => row.participant.name === `${team} ${RUN}`), team).id;

    const read = await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: semifinal.id } });
    const seats = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, read.data).slot;
    expect(seats.editable).toBe(true);
    expect(seats.providerSeeds).toBe('NOT_SENT');
    expect(seats.groups.map((group) => group.name)).toEqual(['League']);
    // Every Season team is offered, field or not, by name.
    expect(seats.teams.map((team) => team.participantId).sort()).toEqual([...teamIds].sort());
    expect(seats.seats.map((seat) => [seat.seed, seat.matchNumber, seat.participantId])).toEqual([[1, 1, null], [2, 2, null], [3, 2, null], [4, 1, null]]);
    // The final has no seats: its sides are the semifinal's winners.
    expect(expectDefined((await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: final.id } })).data).slot.seats).toEqual([]);
    const seatOf = (seed: number) => expectDefined(seats.seats.find((seat) => seat.seed === seed), `seed ${String(seed)}`).id;

    const saved = await setSeasonSlotBracketSeats({
      client: a,
      path: { seasonSlotId: semifinal.id },
      body: { seats: [{ seatId: seatOf(1), participantId: teamOf('Owls') }, { seatId: seatOf(2), participantId: teamOf('Hawks') }] },
    });
    const afterSave = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, saved.data).slot;
    expect(afterSave.seats.filter((seat) => seat.participantId !== null).map((seat) => [seat.seed, seat.participantId])).toEqual([[1, teamOf('Owls')], [2, teamOf('Hawks')]]);
    // A seated team's field row is read with its seat's seed (10h.2c.5), which seed tiers and the upset bonus read.
    const seedsOfField = async () => new Map(expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants.map((row) => [row.id, row.seedNumber]));
    expect(await seedsOfField()).toEqual(new Map([[rowOf('Owls'), 1], [rowOf('Hawks'), 2], [rowOf('Crows'), null]]));
    // The seat is the seed's one home: the field grid refuses a seed typed onto a seated row.
    expectFunctionalError(
      await updateEventParticipants({ throwOnError: false, client: a, path: { eventId }, body: { note: null, participants: [{ sportEventParticipantId: rowOf('Crows'), seedNumber: 3 }] } }),
      { status: 409, code: 'SPORT_EVENT_SEEDS_FROM_SEATS' },
    );
    const openWarning = () => db.providerSyncFinding.findMany({ where: { sportEventId: eventId, kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, status: ProviderSyncFindingStatus.OPEN } });
    expect(await openWarning()).toHaveLength(1);
    const checks = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.releaseChecks ?? [];
    expect(checks.find((check) => check.key === 'SEATS_FILLED')).toMatchObject({ passed: false, value: { emptySeats: 2, unnamedSeedGroups: [] } });

    expectFunctionalError(
      await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path: { seasonSlotId: semifinal.id }, body: { seats: [{ seatId: seatOf(3), participantId: teamOf('Owls') }] } }),
      { status: 422, code: 'BRACKET_SEAT_TEAM_TAKEN' },
    );
    expectFunctionalError(
      await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path: { seasonSlotId: semifinal.id }, body: { seats: [{ seatId: seatOf(3), participantId: randomUUID() }] } }),
      { status: 422, code: 'BRACKET_SEAT_TEAM_NOT_IN_SEASON' },
    );
    // A seat of the semifinal is not the final's to set.
    expectFunctionalError(
      await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path: { seasonSlotId: final.id }, body: { seats: [{ seatId: seatOf(3), participantId: teamOf('Crows') }] } }),
      { status: 422, code: 'BRACKET_SEAT_NOT_IN_SLOT' },
    );
    // A bracket is set when it is announced, which cannot be later than now.
    expectFunctionalError(
      await setSeasonSlotBracketSeats({
        throwOnError: false,
        client: a, path: { seasonSlotId: semifinal.id }, body: { seats: [{ seatId: seatOf(3), participantId: teamOf('Crows') }], teamsSetAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() },
      }),
      { status: 422, code: 'BRACKET_SEATS_SET_IN_FUTURE' },
    );
    // The test league has no provider that sends seeds, so there is nothing to load: its seats are keyed in.
    expectFunctionalError(
      await loadSeasonSlotProviderSeeds({ throwOnError: false, client: a, path: { seasonSlotId: semifinal.id } }),
      { status: 422, code: 'PROVIDER_PLAYOFF_SEEDS_NOT_SENT' },
    );

    // Doves is a Season team not yet in the field: seating it adds its field row (#1926), with its seat's seed, as a
    // team on a bye joins the field before its first game.
    await setSeasonSlotBracketSeats({
      client: a,
      path: { seasonSlotId: semifinal.id },
      body: { seats: [{ seatId: seatOf(3), participantId: teamOf('Crows') }, { seatId: seatOf(4), participantId: teamOf('Doves') }] },
    });
    expect(await openWarning()).toEqual([]);
    const seedsOfTeams = async () => new Map(expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants.map((row) => [row.participantId, row.seedNumber]));
    expect(await seedsOfTeams()).toEqual(new Map([[teamOf('Owls'), 1], [teamOf('Hawks'), 2], [teamOf('Crows'), 3], [teamOf('Doves'), 4]]));
    const filled = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.releaseChecks ?? [];
    expect(filled.find((check) => check.key === 'SEATS_FILLED')).toMatchObject({ passed: true, value: { emptySeats: 0, unnamedSeedGroups: [] } });

    await db.sportEvent.update({ where: { id: eventId }, data: { status: 'SCHEDULED' } });
    expect(expectDefined((await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: semifinal.id } })).data).slot.editable).toBe(false);
    expectFunctionalError(
      await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path: { seasonSlotId: semifinal.id }, body: { seats: [{ seatId: seatOf(4), participantId: null }] } }),
      { status: 409, code: 'SPORT_EVENT_BRACKET_LOCKED' },
    );
    expectFunctionalError(
      await loadSeasonSlotProviderSeeds({ throwOnError: false, client: a, path: { seasonSlotId: semifinal.id } }),
      { status: 409, code: 'SPORT_EVENT_BRACKET_LOCKED' },
    );
  });

  it('lets a root admin name a seed group for the Season, shows that name on the seats read, corrects it after release, and refuses a group listed twice, one of another competition and one not named each Season', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Region Names Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const sportLeagueId = await seatedLeague();
    // The league's group becomes one named each Season, as a migration marks March Madness's regions.
    const { id: regionId } = await db.sportLeagueCompetitionSeedGroup.findFirstOrThrow({ where: { sportLeagueId, code: 'LEAGUE' }, select: { id: true } });
    const region = await db.sportLeagueCompetitionSeedGroup.update({ where: { id: regionId }, data: { namedPerSeason: true } });
    const fixed = await db.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId, sportLeagueCompetitionId: region.sportLeagueCompetitionId, code: 'FIXED', name: 'Fixed', description: 'A group whose name holds every Season.', orderIndex: 2, namedPerSeason: false },
    });
    const event = await createTestEvent({
      client: a,
      body: { sportLeagueId, championshipYear: 2099, name: `Named Playoffs ${RUN}`, startDate: '2099-04-18T17:00:00.000Z', roundSlots: ROUND_SLOTS, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
    created.sportEventIds.add(eventId);
    const [semifinal] = expectDefined(event.data).event.slots;
    const path = { seasonSlotId: semifinal.id };

    const listed = expectMatchesSchema(SeasonSeedGroupListResponseSchema, (await getSeasonSeedGroups({ client: a, path })).data).groups;
    expect(listed.map((group) => [group.code, group.namedPerSeason, group.seasonName, group.shownName])).toEqual([['LEAGUE', true, null, 'League'], ['FIXED', false, null, 'Fixed']]);
    const named = await setSeasonSlotBracketSeats({ client: a, path, body: { seedGroupNames: [{ seedGroupId: region.id, name: 'South' }] } });
    // The one seats save answers the slot's seats read, whose groups are the slot's own (#3132).
    expect(expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, named.data).slot.groups.find((group) => group.id === region.id)).toMatchObject({ seasonName: 'South', shownName: 'South' });
    const seats = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, (await getSeasonSlotBracketSeats({ client: a, path })).data).slot;
    expect(seats.groups.find((group) => group.id === region.id)).toMatchObject({ seasonName: 'South', shownName: 'South' });

    expectFunctionalError(
      await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path, body: { seedGroupNames: [{ seedGroupId: region.id, name: 'East' }, { seedGroupId: region.id, name: 'West' }] } }),
      { status: 422, code: 'SEED_GROUP_LISTED_TWICE' },
    );
    expectFunctionalError(
      await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path, body: { seedGroupNames: [{ seedGroupId: randomUUID(), name: 'East' }] } }),
      { status: 422, code: 'SEED_GROUP_NOT_IN_COMPETITION' },
    );
    expectFunctionalError(
      await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path, body: { seedGroupNames: [{ seedGroupId: fixed.id, name: 'East' }] } }),
      { status: 422, code: 'SEED_GROUP_NOT_NAMED_PER_SEASON' },
    );

    // A released event's seats are locked, but its region's name is read, never copied: it can still be corrected.
    await db.sportEvent.update({ where: { id: eventId }, data: { status: 'SCHEDULED' } });
    const corrected = await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path, body: { seedGroupNames: [{ seedGroupId: region.id, name: 'East' }] } });
    expect(expectDefined(corrected.data, JSON.stringify(corrected.error)).slot.groups.find((group) => group.id === region.id)).toMatchObject({ seasonName: 'East', shownName: 'East' });
  });
  it('lets a root admin link a play-in game\'s winner into an empty main-round seat, reads the link back, refuses a team typed onto that seat, a loser sent to a seat and a slot that is no play-in, and keeps the seat out of the empty count once both play-in teams are seated', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Play-in Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    await db.sport.upsert({ where: { sport: Sport.BASKETBALL }, create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) }, update: {} });
    const { id: sportLeagueId } = await insertTestSportLeague(db, { sport: Sport.BASKETBALL, name: `Play-in League ${RUN}` });
    created.sportLeagueIds.add(sportLeagueId);
    const [playInId, semifinalId] = await roundSlotDefinitionIds(sportLeagueId, PLAY_IN_SLOTS);
    const { sportLeagueCompetitionId } = await db.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: semifinalId }, select: { sportLeagueCompetitionId: true } });
    const group = await db.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId, sportLeagueCompetitionId, code: 'LEAGUE', name: 'League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
    });
    // Seeds 1 to 4 start the semifinal; the play-in game's two seats have no seed line of their own.
    await db.sportLeagueCompetitionSlotBracketSeat.createMany({
      data: [
        ...[[1, 1, 1], [4, 1, 2], [2, 2, 1], [3, 2, 2]].map(([seed, matchNumber, startingSideNumber]) => ({
          sportLeagueCompetitionId, sportLeagueCompetitionSlotId: semifinalId, seedGroupId: group.id, seed, matchNumber, startingSideNumber,
        })),
        ...[1, 2].map((startingSideNumber) => ({ sportLeagueCompetitionId, sportLeagueCompetitionSlotId: playInId, seedGroupId: null, seed: null, matchNumber: 1, startingSideNumber })),
      ],
    });
    const teamIds: string[] = [];
    for (const team of [...TEAMS, 'Wrens']) {
      const id = expectDefined((await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } })).data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const event = await createTestEvent({
      client: a,
      body: { sportLeagueId, championshipYear: 2099, name: `Play-in Playoffs ${RUN}`, startDate: '2099-04-18T17:00:00.000Z', roundSlots: PLAY_IN_SLOTS, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
    created.sportEventIds.add(eventId);
    const [playIn, semifinal] = expectDefined(event.data).event.slots;
    const { sportLeagueSeasonId } = await db.sportEvent.findUniqueOrThrow({ where: { id: eventId }, select: { sportLeagueSeasonId: true } });
    await setSeasonTeams({ client: a, path: { sportLeagueSeasonId: expectDefined(sportLeagueSeasonId) }, body: { teams: teamIds.map((participantId) => ({ participantId, conferenceId: null, divisionId: null })) } });

    const mainSeats = expectDefined((await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: semifinal.id } })).data).slot.seats;
    const seatOf = (seed: number) => expectDefined(mainSeats.find((seat) => seat.seed === seed), `seed ${String(seed)}`).id;
    const playInSeats = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, (await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: playIn.id } })).data).slot.seats;
    expect(playInSeats.map((seat) => [seat.seedGroupId, seat.seed, seat.matchNumber, seat.startingSideNumber])).toEqual([[null, null, 1, 1], [null, null, 1, 2]]);

    const linked = await setSeasonSlotPlayInLinks({
      client: a,
      path: { seasonSlotId: playIn.id },
      body: { links: [{ matchNumber: 1, outcome: 'WINNER', toSeatId: seatOf(4), toMatchNumber: null, toSideNumber: null }] },
    });
    expect(expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, linked.data).slot.playInLinks)
      .toEqual([{ matchNumber: 1, outcome: 'WINNER', toSeatId: seatOf(4), toMatchNumber: null, toSideNumber: null }]);

    // The linked seat's team arrives by the play-in game, so a team typed onto it is refused.
    expectFunctionalError(
      await setSeasonSlotBracketSeats({ throwOnError: false, client: a, path: { seasonSlotId: semifinal.id }, body: { seats: [{ seatId: seatOf(4), participantId: teamIds[3] }] } }),
      { status: 422, code: 'BRACKET_SEAT_FED_BY_PLAY_IN' },
    );
    expectFunctionalError(
      await setSeasonSlotPlayInLinks({ throwOnError: false, client: a, path: { seasonSlotId: playIn.id }, body: { links: [{ matchNumber: 1, outcome: 'LOSER', toSeatId: seatOf(4), toMatchNumber: null, toSideNumber: null }] } }),
      { status: 422, code: 'PLAY_IN_LINK_TARGET_INVALID' },
    );
    expectFunctionalError(
      await setSeasonSlotPlayInLinks({ throwOnError: false, client: a, path: { seasonSlotId: semifinal.id }, body: { links: [] } }),
      { status: 422, code: 'PLAY_IN_LINK_SLOT_NOT_PLAY_IN' },
    );

    // Seeds 1 to 3 and both play-in teams seated: the fed seat waits on nothing, so no seat is empty.
    await setSeasonSlotBracketSeats({
      client: a,
      path: { seasonSlotId: semifinal.id },
      body: { seats: [1, 2, 3].map((seed, index) => ({ seatId: seatOf(seed), participantId: expectDefined(teamIds[index]) })) },
    });
    await setSeasonSlotBracketSeats({
      client: a,
      path: { seasonSlotId: playIn.id },
      body: { seats: playInSeats.map((seat, index) => ({ seatId: seat.id, participantId: expectDefined(teamIds[3 + index]) })) },
    });
    await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: teamIds } });
    const checks = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.releaseChecks ?? [];
    expect(checks.find((check) => check.key === 'SEATS_FILLED')).toMatchObject({ passed: true, value: { emptySeats: 0 } });
  });
});

describe('SDK Functional: a seat whose group the Season sets (10h.3a)', () => {
  it('flags a seat with a seed and no group as one whose group the Season sets, seats a team there only with its group, refuses a second seat of that group and seed, a group on a fixed seat, a group of another competition and a group the team is not in, and corrects the group; it offers such a seat each group\'s free teams, every one of which saves with that group (#3363)', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Thirds Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    await db.sport.upsert({ where: { sport: Sport.BASKETBALL }, create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) }, update: {} });
    const { id: sportLeagueId } = await insertTestSportLeague(db, { sport: Sport.BASKETBALL, name: `Thirds League ${RUN}` });
    created.sportLeagueIds.add(sportLeagueId);
    const [semifinalId] = await roundSlotDefinitionIds(sportLeagueId, ROUND_SLOTS);
    const { sportLeagueCompetitionId } = await db.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: semifinalId }, select: { sportLeagueCompetitionId: true } });
    const group = async (code: string, orderIndex: number) => db.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId, sportLeagueCompetitionId, code, name: code, description: `Group ${code}.`, orderIndex, namedPerSeason: false },
    });
    const [east, west] = [await group('EAST', 1), await group('WEST', 2)];
    // A group seeding one conference's teams only; no Season team here is in it.
    const northConference = await db.sportLeagueConference.create({ data: { sportLeagueId, code: 'NORTH', name: 'North', description: 'The north conference.', displayOrder: 1 } });
    const north = await db.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId, sportLeagueCompetitionId, code: 'NORTH', name: 'NORTH', description: 'Group NORTH.', orderIndex: 3, namedPerSeason: false, conferenceId: northConference.id },
    });
    // Each group's winner meets a third whose group the Season sets, as the World Cup's round of 32 seats its thirds.
    await db.sportLeagueCompetitionSlotBracketSeat.createMany({
      data: [[east.id, 1, 1, 1], [null, 3, 1, 2], [west.id, 1, 2, 1], [null, 3, 2, 2]].map(([seedGroupId, seed, matchNumber, startingSideNumber]) => ({
        sportLeagueCompetitionId, sportLeagueCompetitionSlotId: semifinalId, seedGroupId: seedGroupId as string | null, seed: seed as number, matchNumber: matchNumber as number, startingSideNumber: startingSideNumber as number,
      })),
    });
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const id = expectDefined((await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} thirds ${RUN}` } })).data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const event = await createTestEvent({
      client: a,
      body: { sportLeagueId, championshipYear: 2099, name: `Thirds ${RUN}`, startDate: '2099-04-18T17:00:00.000Z', roundSlots: ROUND_SLOTS, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
    created.sportEventIds.add(eventId);
    const [semifinal] = expectDefined(event.data).event.slots;
    const { sportLeagueSeasonId } = await db.sportEvent.findUniqueOrThrow({ where: { id: eventId }, select: { sportLeagueSeasonId: true } });
    await setSeasonTeams({ client: a, path: { sportLeagueSeasonId: expectDefined(sportLeagueSeasonId, 'the event\'s Season') }, body: { teams: teamIds.map((participantId, index) => ({ participantId, conferenceId: index === 3 ? northConference.id : null, divisionId: null })) } });

    const seats = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, (await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: semifinal.id } })).data).slot;
    const inBracketOrder = [...seats.seats].sort((left, right) => (left.matchNumber ?? 0) - (right.matchNumber ?? 0) || (left.seed ?? 0) - (right.seed ?? 0));
    expect(inBracketOrder.map((seat) => [seat.matchNumber, seat.seed, seat.seedGroupId, seat.groupSetPerSeason])).toEqual([[1, 1, east.id, false], [1, 3, null, true], [2, 1, west.id, false], [2, 3, null, true]]);
    const [eastWinner, firstThird, westWinner, secondThird] = inBracketOrder.map((seat) => seat.id);
    const [owls, hawks, crows] = teamIds;
    const save = (body: { seatId: string; participantId: string | null; seedGroupId?: string | null }[]) => setSeasonSlotBracketSeats({ throwOnError: false, client: a, path: { seasonSlotId: semifinal.id }, body: { seats: body } });
    // Each group's free teams, by the groups' codes: the two league-wide groups take any Season team, NORTH only its conference's (#3363).
    const codeOf = new Map([[east.id, 'EAST'], [west.id, 'WEST'], [north.id, 'NORTH']]);
    const groupChoicesOf = (slot: typeof seats, seatId: string | undefined) => slot.seats.find((seat) => seat.id === seatId)?.groupChoices.map((group) => [codeOf.get(group.seedGroupId), group.choices.map((team) => team.participantId).sort()]);
    const everyTeam = [...teamIds].sort();
    expect(groupChoicesOf(seats, firstThird)).toEqual([['EAST', everyTeam], ['WEST', everyTeam], ['NORTH', [teamIds[3]]]]);
    expect(groupChoicesOf(seats, eastWinner)).toEqual([]);

    expectFunctionalError(await save([{ seatId: firstThird, participantId: owls }]), { status: 422, code: 'BRACKET_SEAT_GROUP_REQUIRED' });
    expectFunctionalError(await save([{ seatId: eastWinner, participantId: owls, seedGroupId: east.id }]), { status: 422, code: 'BRACKET_SEAT_GROUP_FIXED' });
    expectFunctionalError(await save([{ seatId: firstThird, participantId: owls, seedGroupId: randomUUID() }]), { status: 422, code: 'BRACKET_SEED_GROUP_UNKNOWN' });
    expectFunctionalError(await save([{ seatId: firstThird, participantId: owls, seedGroupId: north.id }]), { status: 422, code: 'BRACKET_SEAT_TEAM_NOT_IN_GROUP' });
    const saved = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, (await save([{ seatId: firstThird, participantId: owls, seedGroupId: west.id }])).data).slot;
    expect(saved.seats.find((seat) => seat.id === firstThird)).toMatchObject({ participantId: owls, seedGroupId: west.id, groupSetPerSeason: true });
    // The other third now offers no team with WEST, whose seed 3 the first holds, and none it holds, with the other groups.
    expect(groupChoicesOf(saved, secondThird)).toEqual([['EAST', everyTeam.filter((id) => id !== owls)], ['WEST', []], ['NORTH', [teamIds[3]]]]);
    // Every team offered with a group saves with it: the NORTH team, which the league-wide list offers with any group.
    const northSaved = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, (await save([{ seatId: secondThird, participantId: teamIds[3], seedGroupId: north.id }])).data).slot;
    expect(northSaved.seats.find((seat) => seat.id === secondThird)).toMatchObject({ participantId: teamIds[3], seedGroupId: north.id });
    await save([{ seatId: secondThird, participantId: null, seedGroupId: null }]);
    expectFunctionalError(await save([{ seatId: secondThird, participantId: hawks, seedGroupId: west.id }]), { status: 422, code: 'BRACKET_SEAT_GROUP_SEED_TAKEN' });

    const corrected = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, (await save([
      { seatId: firstThird, participantId: owls, seedGroupId: east.id },
      { seatId: secondThird, participantId: hawks, seedGroupId: west.id },
      { seatId: eastWinner, participantId: crows },
      { seatId: westWinner, participantId: teamIds[3] },
    ])).data).slot;
    const heldBy = new Map(corrected.seats.map((seat) => [seat.id, [seat.seedGroupId, seat.participantId]]));
    expect([eastWinner, firstThird, westWinner, secondThird].map((id) => heldBy.get(id))).toEqual([[east.id, crows], [east.id, owls], [west.id, teamIds[3]], [west.id, hawks]]);
  });
});

describe('SDK Functional: the teams each Season seat offers (#3295)', () => {
  it('offers each conference seat only its conference\'s Season teams, drops a team from every other seat once it is placed, and keeps it on the seat that holds it', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Choices Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    await db.sport.upsert({ where: { sport: Sport.BASKETBALL }, create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) }, update: {} });
    const { id: sportLeagueId } = await insertTestSportLeague(db, { sport: Sport.BASKETBALL, name: `Choices League ${RUN}` });
    created.sportLeagueIds.add(sportLeagueId);
    const [semifinalId] = await roundSlotDefinitionIds(sportLeagueId, ROUND_SLOTS);
    const { sportLeagueCompetitionId } = await db.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: semifinalId }, select: { sportLeagueCompetitionId: true } });
    // Two conferences, each a seed group whose seats take only its own teams, as the AFC and NFC seed the NFL's.
    const conference = async (code: string, order: number) => {
      const row = await db.sportLeagueConference.create({ data: { sportLeagueId, code, name: code, description: `The ${code} conference.`, displayOrder: order } });
      const group = await db.sportLeagueCompetitionSeedGroup.create({
        data: { sportLeagueId, sportLeagueCompetitionId, code, name: code, description: `Group ${code}.`, orderIndex: order, namedPerSeason: false, conferenceId: row.id },
      });
      return { conferenceId: row.id, groupId: group.id };
    };
    const [east, west] = [await conference('EAST', 1), await conference('WEST', 2)];
    await db.sportLeagueCompetitionSlotBracketSeat.createMany({
      data: [[east.groupId, 1, 1, 1], [east.groupId, 2, 1, 2], [west.groupId, 1, 2, 1], [west.groupId, 2, 2, 2]].map(([seedGroupId, seed, matchNumber, startingSideNumber]) => ({
        sportLeagueCompetitionId, sportLeagueCompetitionSlotId: semifinalId, seedGroupId: seedGroupId as string, seed: seed as number, matchNumber: matchNumber as number, startingSideNumber: startingSideNumber as number,
      })),
    });
    const teamIds: string[] = [];
    for (const team of TEAMS) {
      const id = expectDefined((await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} choices ${RUN}` } })).data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const event = await createTestEvent({
      client: a,
      body: { sportLeagueId, championshipYear: 2099, name: `Choices ${RUN}`, startDate: '2099-04-18T17:00:00.000Z', roundSlots: ROUND_SLOTS, autoLifecycleEnabled: false },
    });
    const eventId = expectDefined(event.data, JSON.stringify(event.error)).event.id;
    created.sportEventIds.add(eventId);
    const [semifinal] = expectDefined(event.data).event.slots;
    const { sportLeagueSeasonId } = await db.sportEvent.findUniqueOrThrow({ where: { id: eventId }, select: { sportLeagueSeasonId: true } });
    // Owls and Hawks play in the east, Crows and Doves in the west.
    const [owls, hawks, crows, doves] = teamIds;
    const conferenceOf = new Map([[owls, east.conferenceId], [hawks, east.conferenceId], [crows, west.conferenceId], [doves, west.conferenceId]]);
    await setSeasonTeams({ client: a, path: { sportLeagueSeasonId: expectDefined(sportLeagueSeasonId, 'the event\'s Season') }, body: { teams: teamIds.map((participantId) => ({ participantId, conferenceId: expectDefined(conferenceOf.get(participantId)), divisionId: null })) } });
    const choicesBySeed = (slot: { seats: { seedGroupId: string | null; seed: number | null; choices: { participantId: string }[] }[] }) => slot.seats.map((seat) => [
      seat.seedGroupId === east.groupId ? 'EAST' : 'WEST', seat.seed, seat.choices.map((team) => team.participantId).sort(),
    ]);
    const sorted = (...ids: string[]) => [...ids].sort();

    const read = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, (await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: semifinal.id } })).data).slot;
    expect(choicesBySeed(read)).toEqual([['EAST', 1, sorted(owls, hawks)], ['EAST', 2, sorted(owls, hawks)], ['WEST', 1, sorted(crows, doves)], ['WEST', 2, sorted(crows, doves)]]);

    const eastOne = expectDefined(read.seats.find((seat) => seat.seedGroupId === east.groupId && seat.seed === 1)).id;
    const saved = await setSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: semifinal.id }, body: { seats: [{ seatId: eastOne, participantId: owls }] } });
    const afterPlacing = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, saved.data).slot;
    expect(choicesBySeed(afterPlacing)).toEqual([['EAST', 1, sorted(owls, hawks)], ['EAST', 2, [hawks]], ['WEST', 1, sorted(crows, doves)], ['WEST', 2, sorted(crows, doves)]]);
    // The read answers the same choices as the write.
    const reread = expectMatchesSchema(SeasonSlotBracketSeatsResponseSchema, (await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: semifinal.id } })).data).slot;
    expect(choicesBySeed(reread)).toEqual(choicesBySeed(afterPlacing));
  });
});
