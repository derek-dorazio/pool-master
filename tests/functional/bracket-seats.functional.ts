import { randomUUID } from 'node:crypto';
import {
  getEvent,
  getSeasonSeedGroups,
  getSeasonSlotBracketSeats,
  listEventParticipants,
  loadSeasonSlotProviderSeeds,
  setSeasonSlotBracketSeats,
  setSeasonSlotPlayInLinks,
  setSeasonTeams,
  updateEventParticipants,
  type Client,
} from '@poolmaster/contract/sdk';
import { ProviderSyncFindingKind, ProviderSyncFindingStatus, Sport } from '@poolmaster/shared/domain';
import { SeasonSeedGroupListResponseSchema, SeasonSlotBracketSeatsResponseSchema, SeasonTeamListResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { unmappedRoundSlotsFor, unmappedSlotFor, type TestRoundDefinition } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekOfGames, type TestDataLeague } from '../support/test-data-league';

// A root admin sets a postseason's Season slot bracket seats over HTTP (#2182, #2053) where the feed
// sends no seed: the seats dialog's read names each seat with the Season teams its group allows, a
// save writes the chosen teams, the event playing the slot gives each seated team its seat's seed
// and keeps a warning open until every seat holds a team, and a team in two seats, a team outside
// the Season and a released event are refused. A league whose provider sends no seeds has none to
// load (10h.2c.4). A play-in slot's links send its winner into a main-round seat, which then holds
// no team of its own (10h.2f.2).
//
// Each league is the test's own and takes its Season from loaded documents (#3290): a week whose
// games name the Season's teams, and a postseason whose teams are still to come, as a game feed
// states a bracket before its seeds are set. The documents carry no seats, so every seat is empty
// until the root admin fills it.

const RUN = `bracket-seats-${Date.now()}`;
const TEAMS = ['Owls', 'Hawks', 'Crows', 'Doves'];
/** Seeds 1 v 4 and 2 v 3, each as `[seed, matchNumber, startingSideNumber]`. */
const SEMIFINAL_SEATS = [[1, 1, 1], [4, 1, 2], [2, 2, 1], [3, 2, 2]] as const;
const leagueIds = new Set<string>();

afterAll(async () => {
  const db = getFunctionalPrisma();
  await cleanupFunctionalData();
  if (leagueIds.size) {
    await db.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { sportLeagueId: { in: [...leagueIds] } }, data: { seasonTeamId: null } });
    // A group seeding one conference holds its conference: it goes before the league's conferences do,
    // and its seats, Season and definition, go before it.
    const conferenceGroupIds = (await db.sportLeagueCompetitionSeedGroup.findMany({ where: { sportLeagueId: { in: [...leagueIds] }, conferenceId: { not: null } }, select: { id: true } })).map((group) => group.id);
    await db.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueId: { in: [...leagueIds] } } });
    await db.sportLeagueCompetitionSlotBracketSeat.deleteMany({ where: { seedGroupId: { in: conferenceGroupIds } } });
    await db.sportLeagueCompetitionSeedGroup.deleteMany({ where: { sportLeagueId: { in: [...leagueIds] }, conferenceId: { not: null } } });
  }
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

let leagueCount = 0;

/** A postseason round a league plays: its slot definition. */
type LeagueRound = { slotKind: TestRoundDefinition['slotKind']; key: string; definitionId: string; sportLeagueCompetitionId: string };

/**
 * A basketball league of the test's own that takes test data, with a week of its regular season
 * and the postseason `rounds`, each seated as given: what a migration and the Season's start give
 * a league with a bracket.
 */
async function postseasonLeague(label: string, rounds: readonly TestRoundDefinition[]): Promise<{ league: TestDataLeague; weekKey: string; rounds: LeagueRound[] }> {
  const db = getFunctionalPrisma();
  const league = await testDataLeague(db, { sport: Sport.BASKETBALL, name: `${label} League ${RUN} ${String(++leagueCount)}` });
  leagueIds.add(league.sportLeagueId);
  const { sportLeagueId, seasonId } = league;
  const { key: weekKey } = await unmappedSlotFor(db, { sportLeagueId, seasonIds: [seasonId], weekNumber: 1 });
  const keys = await unmappedRoundSlotsFor(db, { sportLeagueId, seasonIds: [seasonId], competitionCode: 'PLAYOFFS', rounds });
  const leagueRounds: LeagueRound[] = [];
  for (const [index, key] of keys.entries()) {
    const definition = await db.sportLeagueCompetitionSlot.findFirstOrThrow({ where: { sportLeagueId, key }, select: { id: true, sportLeagueCompetitionId: true } });
    leagueRounds.push({ slotKind: expectDefined(rounds[index]).slotKind, key, definitionId: definition.id, sportLeagueCompetitionId: definition.sportLeagueCompetitionId });
  }
  return { league, weekKey, rounds: leagueRounds };
}

/** A league's four-team postseason with one league-wide seed group: 1 v 4 and 2 v 3 in the semifinal, as a migration seats it. */
const seatedLeague = (label: string) => postseasonLeague(label, [{ slotKind: 'SEMIFINAL', seats: SEMIFINAL_SEATS }, { slotKind: 'FINAL' }]);

/** How many games each kind of round these four-team brackets play has. */
const GAMES_OF_ROUND: Partial<Record<TestRoundDefinition['slotKind'], number>> = { PLAY_IN: 1, SEMIFINAL: 2, FINAL: 1 };

/**
 * Loads the league's Season: a week whose games name `teams` (an even number of them, each in its
 * conference where it has one), which makes them the Season's teams, and the postseason, a round
 * a day from the first, with every team still to come but the pairs `named` states by round kind
 * and game. `field` names the teams the feed has in the postseason's field so far; by default it
 * states none. Answers the postseason event, the slot it plays each round kind in, and each team's id.
 */
async function loadPostseason(
  a: Client,
  from: Awaited<ReturnType<typeof postseasonLeague>>,
  input: { teams: readonly { name: string; conferenceCode?: string }[]; field?: readonly string[]; named?: readonly { slotKind: TestRoundDefinition['slotKind']; game: number; teams: readonly [string, string] }[] },
) {
  const { league, weekKey, rounds } = from;
  const calendar = testDataCalendar();
  const idOf = (name: string) => name.toLowerCase();
  const week = weekOfGames({ externalId: 'week-1', name: 'Week 1', slotKey: weekKey, teams: input.teams.map((team) => idOf(team.name)), kickoffs: input.teams.slice(0, input.teams.length / 2).map((_, index) => calendar.at(0, 17 + index)) });
  const pairOf = (slotKind: string, game: number) => input.named?.find((named) => named.slotKind === slotKind && named.game === game)?.teams.map(idOf) ?? [null, null];
  const postseason = {
    externalId: 'postseason',
    name: `Playoffs ${RUN}`,
    slotKeys: rounds.map((round) => round.key),
    startDay: calendar.day(2),
    endDay: calendar.day(2 + rounds.length - 1),
    field: (input.field ?? []).map((name) => ({ externalId: idOf(name) })),
    matches: rounds.flatMap((round, roundIndex) => Array.from({ length: expectDefined(GAMES_OF_ROUND[round.slotKind], round.slotKind) }, (_, index) => {
      const [homeTeam = null, awayTeam = null] = pairOf(round.slotKind, index + 1);
      return { slotKey: round.key, games: [{ externalId: `${round.slotKind} game ${String(index + 1)}`, gameNumber: 1, start: { at: calendar.at(2 + roundIndex, 17 + index) }, homeTeam, awayTeam }] };
    })),
  };
  await headToHeadSeason(league, calendar, { teams: input.teams.map((team) => ({ externalId: idOf(team.name), name: `${team.name} ${RUN}`, ...(team.conferenceCode !== undefined && { conferenceCode: team.conferenceCode }) })), events: [week, postseason] }).load(a);
  const eventId = await loadedEventId(a, league, postseason.externalId);
  // The loaded event plays a slot of its own for each round, with the round's seats copied to it, every one empty.
  const { slots } = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event;
  const slotOf = (slotKind: TestRoundDefinition['slotKind']) => ({ id: expectDefined(slots.find((slot) => slot.slotKind === slotKind), slotKind).id });
  // The Season's teams, as the seats read offers them by name.
  const offered = expectDefined((await getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: slotOf('SEMIFINAL').id } })).data).slot.teams;
  const teamIds = input.teams.map((team) => expectDefined(offered.find((each) => each.name === `${team.name} ${RUN}`), team.name).participantId);
  return { eventId, slotOf, teamIds };
}

describe('SDK Functional: a Season slot\'s bracket seats', () => {
  it('lets a root admin fill a draft\'s empty Season seats from the bracket, keeping a warning open until every seat holds a team and giving each seated team its seat\'s seed, and refuses a team twice, a team outside the Season, a seat of another slot, an announcement in the future, a seed load for a league whose provider sends none, and a released event', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Seats Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    // The feed states the Season's four teams by its week and has three of them in the playoffs so far, Hawks and
    // Crows by the semifinal it has announced; Doves reaches the field only by its seat.
    const { eventId, slotOf, teamIds } = await loadPostseason(a, await seatedLeague('Seat'), {
      teams: TEAMS.map((name) => ({ name })),
      field: TEAMS.slice(0, 3),
      named: [{ slotKind: 'SEMIFINAL', game: 2, teams: ['Hawks', 'Crows'] }],
    });
    const teamOf = (team: string) => expectDefined(teamIds[TEAMS.indexOf(team)], team);
    const [semifinal, final] = [slotOf('SEMIFINAL'), slotOf('FINAL')];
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

  // The root admin's Season team route, which the old test data loader set a Season's teams by: it and this test go
  // with that loader (#3290). A loaded league's Season teams are the teams its feed's games name.
  it('lets a root admin set a Season\'s teams, each in a conference of its league, and refuses a team outside the league, a conference outside it, a team listed twice and a division with no conference', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Season Teams Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const seated = await seatedLeague('Teams');
    const { sportLeagueId, seasonId } = seated.league;
    const { teamIds } = await loadPostseason(a, seated, { teams: TEAMS.map((name) => ({ name })) });
    const conference = await db.sportLeagueConference.create({ data: { sportLeagueId, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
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
  });

  it('lets a root admin name a seed group for the Season, shows that name on the seats read, corrects it after release, and refuses a group listed twice, one of another competition and one not named each Season', async () => {
    const db = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Region Names Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const seated = await seatedLeague('Named');
    const { sportLeagueId } = seated.league;
    // The league's group becomes one named each Season, as a migration marks March Madness's regions.
    const { id: regionId } = await db.sportLeagueCompetitionSeedGroup.findFirstOrThrow({ where: { sportLeagueId, code: 'LEAGUE' }, select: { id: true } });
    const region = await db.sportLeagueCompetitionSeedGroup.update({ where: { id: regionId }, data: { namedPerSeason: true } });
    const fixed = await db.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId, sportLeagueCompetitionId: region.sportLeagueCompetitionId, code: 'FIXED', name: 'Fixed', description: 'A group whose name holds every Season.', orderIndex: 2, namedPerSeason: false },
    });
    const { eventId, slotOf } = await loadPostseason(a, seated, { teams: TEAMS.map((name) => ({ name })) });
    const semifinal = slotOf('SEMIFINAL');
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
    // Seeds 1 to 4 start the semifinal; the play-in game's two seats have no seed line of their own.
    const seated = await postseasonLeague('Play-in', [{ slotKind: 'PLAY_IN' }, { slotKind: 'SEMIFINAL', seats: SEMIFINAL_SEATS }, { slotKind: 'FINAL' }]);
    const playInRound = expectDefined(seated.rounds.find((round) => round.slotKind === 'PLAY_IN'));
    await db.sportLeagueCompetitionSlotBracketSeat.createMany({
      data: [1, 2].map((startingSideNumber) => ({ sportLeagueCompetitionId: playInRound.sportLeagueCompetitionId, sportLeagueCompetitionSlotId: playInRound.definitionId, seedGroupId: null, seed: null, matchNumber: 1, startingSideNumber })),
    });
    // Wrens is the fifth team, in the play-in game; Larks only makes the week's last pair, and takes no seat.
    const { eventId, slotOf, teamIds } = await loadPostseason(a, seated, { teams: [...TEAMS, 'Wrens', 'Larks'].map((name) => ({ name })) });
    const [playIn, semifinal] = [slotOf('PLAY_IN'), slotOf('SEMIFINAL')];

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
    const seated = await postseasonLeague('Thirds', [{ slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }]);
    const { sportLeagueId } = seated.league;
    const semifinalRound = expectDefined(seated.rounds.find((round) => round.slotKind === 'SEMIFINAL'));
    const { definitionId: semifinalId, sportLeagueCompetitionId } = semifinalRound;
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
    // The feed states the fourth team in the north conference and the others in the south, which seeds no group:
    // a feed places every team of a league with conferences in one.
    await db.sportLeagueConference.create({ data: { sportLeagueId, code: 'SOUTH', name: 'South', description: 'The south conference.', displayOrder: 2 } });
    const { slotOf, teamIds } = await loadPostseason(a, seated, { teams: TEAMS.map((name, index) => ({ name, conferenceCode: index === 3 ? 'NORTH' : 'SOUTH' })) });
    const semifinal = slotOf('SEMIFINAL');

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
    const seated = await postseasonLeague('Choices', [{ slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }]);
    const { sportLeagueId } = seated.league;
    const semifinalRound = expectDefined(seated.rounds.find((round) => round.slotKind === 'SEMIFINAL'));
    const { definitionId: semifinalId, sportLeagueCompetitionId } = semifinalRound;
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
    // Owls and Hawks play in the east, Crows and Doves in the west, as the feed states each team's conference.
    const { slotOf, teamIds } = await loadPostseason(a, seated, { teams: TEAMS.map((name, index) => ({ name, conferenceCode: index < 2 ? 'EAST' : 'WEST' })) });
    const semifinal = slotOf('SEMIFINAL');
    const [owls, hawks, crows, doves] = teamIds;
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
