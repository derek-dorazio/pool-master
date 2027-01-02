import { randomUUID } from 'node:crypto';
import { getEvent, getEventSchedule, getSeasonSlotBracketSeats, listEventParticipants, type Client } from '@poolmaster/contract/sdk';
import { headToHeadDocuments, sendDocumentSet, SendOutcome, type DocumentSet, type EventSeats, type HeadToHeadEvent, type HeadToHeadGame } from '@poolmaster/test-data-documents';
import { Sport } from '@poolmaster/shared/domain';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma, getFunctionalRunId } from './setup';
import { unmappedRoundSlotsFor } from '../support/sync-slots';
import { deleteTestDataLeagues, testDataLeague, testDataSetOf } from '../support/test-data-league';
import { expectDefined } from '../support/expect-defined';
import { leagueEventsListed } from '../support/league-event-reads';

// A seated postseason sent as test data documents (#3290): a game feed sends no seeds, so the set
// states each team's seat and the sender keys them in through the root admin's seat routes once
// the EVENTS document has made the event, before its FIELD document loads; the field then holds
// the seated teams with their seats' seeds, and a second run writes no seat.

const RUN = getFunctionalRunId().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const TEAMS = ['Owls', 'Hawks', 'Crows', 'Doves'] as const;
/** The semifinal's seats as a migration gives them: 1 v 4 in match 1, 2 v 3 in match 2, the better seed starting on side 1. */
const SEMIFINAL_SEATS = [[1, 1, 1], [4, 1, 2], [2, 2, 1], [3, 2, 2]] as const;

afterEach(async () => {
  await deleteTestDataLeagues(getFunctionalPrisma());
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

async function rootAdmin(): Promise<Client> {
  const admin = await buildRegisteredUser({ displayName: `Seated Test Data Admin ${RUN}` });
  await promoteToRootAdmin(admin);
  return admin.client;
}

const dayOf = (instant: number) => new Date(instant).toISOString().slice(0, 10);

/**
 * A basketball league of the test's own with a four-team postseason, its semifinal seated in one
 * league-wide group, and the set of last season's playoff for it: a best-of-`seriesGames` series a
 * round, or one game a round when it is 1, starting three days from now once moved 52 weeks. The
 * set's seats seat the first `seatedTeams` teams.
 */
async function seatedPlayoffAndItsSet(seriesGames: number, { seatedTeams = TEAMS.length }: { seatedTeams?: number } = {}): Promise<{ sportLeagueId: string; set: DocumentSet; firstStartAfterMs: number; now: () => Date }> {
  const database = getFunctionalPrisma();
  const league = await testDataLeague(database, { sport: Sport.BASKETBALL, name: `Seated Test Data ${RUN} L${randomUUID().slice(0, 8)}` });
  const [semifinalKey, finalKey] = await unmappedRoundSlotsFor(database, {
    sportLeagueId: league.sportLeagueId,
    seasonIds: [league.seasonId],
    competitionCode: `PLAYOFFS_${randomUUID().slice(0, 8).toUpperCase()}`,
    rounds: [{ slotKind: 'SEMIFINAL', seriesGames, seats: SEMIFINAL_SEATS }, { slotKind: 'FINAL', seriesGames }],
  });

  const at = Date.now();
  const thisSeason = Date.parse(`${dayOf(at + 3 * DAY)}T00:00:00.000Z`);
  const lastSeason = thisSeason - 52 * WEEK;
  const teamId = (index: number) => `t-${String(index + 1)}`;
  // Seed n is TEAMS[n - 1]; games start at 19:00 on consecutive days.
  const gameAt = (day: number) => new Date(lastSeason + day * DAY + 19 * 60 * 60 * 1000).toISOString();
  const series = (prefix: string, firstDay: number, home: string | null, away: string | null): HeadToHeadGame[] =>
    Array.from({ length: seriesGames }, (_, game) => ({ externalId: `${prefix}-g${String(game + 1)}`, gameNumber: game + 1, start: { at: gameAt(firstDay + game) }, homeTeam: home, awayTeam: away }));
  const event: HeadToHeadEvent = {
    externalId: `playoffs-${randomUUID().slice(0, 8)}`,
    name: `Playoffs ${RUN}`,
    slotKeys: [expectKey(semifinalKey), expectKey(finalKey)],
    startDay: dayOf(lastSeason),
    endDay: dayOf(lastSeason + (2 * seriesGames + 1) * DAY),
    field: TEAMS.map((_, index) => ({ externalId: teamId(index) })),
    matches: [
      { slotKey: expectKey(semifinalKey), games: series('sf1', 0, teamId(0), teamId(3)) },
      { slotKey: expectKey(semifinalKey), games: series('sf2', 0, teamId(1), teamId(2)) },
      { slotKey: expectKey(finalKey), games: series('f', seriesGames + 1, null, null) },
    ],
  };
  const written = headToHeadDocuments({
    source: league.source,
    providerSeasonId: league.providerSeasonId,
    gameMinutes: 150,
    teams: TEAMS.map((name, index) => ({ externalId: teamId(index), name: `${name} ${RUN}` })),
    events: [event],
  });
  const seats: EventSeats[] = [{
    eventExternalId: event.externalId,
    seats: TEAMS.slice(0, seatedTeams).map((_, index) => ({ teamExternalId: teamId(index), seedGroupCode: 'LEAGUE', conferenceCode: null, seed: index + 1, playIn: null, unseeded: null, groupSetSeat: null })),
    seedGroupNames: [],
    playInLinks: [],
  }];
  return { sportLeagueId: league.sportLeagueId, set: testDataSetOf(league, written, { seats }), firstStartAfterMs: thisSeason - at, now: () => new Date(at) };
}

function expectKey(key: string | undefined): string {
  if (key === undefined) throw new Error('The postseason has fewer rounds than asked for');
  return key;
}

async function must<T>(call: Promise<{ data?: T; response?: Response }>): Promise<T> {
  const { data, response } = await call;
  if (data === undefined) throw new Error(`HTTP ${String(response?.status)}`);
  return data;
}

/** The event's seated teams by seed, and its field's teams with their seeds, by team name. */
async function seatsAndField(client: Client, sportLeagueId: string): Promise<{ seats: string[]; field: string[] }> {
  const listed = await leagueEventsListed(client, sportLeagueId);
  expect(listed).toHaveLength(1);
  // The event's slots are its own read's.
  const { event } = await must(getEvent({ throwOnError: false, client, path: { eventId: listed[0].id } }));
  // The semifinal: the round its seats are in.
  const [semifinal] = event.slots;
  const { slot } = await must(getSeasonSlotBracketSeats({ throwOnError: false, client, path: { seasonSlotId: semifinal.id } }));
  const { participants } = await must(listEventParticipants({ throwOnError: false, client, path: { eventId: event.id } }));
  const nameOf = (participantId: string | null) => participants.find((participant) => participant.participantId === participantId)?.participant.name ?? String(participantId);
  return {
    seats: slot.seats.map((seat) => `${String(seat.seed)} ${nameOf(seat.participantId)}`).sort(),
    field: participants.map((participant) => `${String(participant.seedNumber)} ${participant.participant.name}`).sort(),
  };
}

/**
 * The teams that meet in each game of each round, twice: as the seats read draws them, and as the
 * event's own schedule has them once its bracket has loaded (#3407).
 */
async function drawnAndPlayed(client: Client, sportLeagueId: string) {
  const [listed] = await leagueEventsListed(client, sportLeagueId);
  const { event } = await must(getEvent({ throwOnError: false, client, path: { eventId: expectDefined(listed).id } }));
  const { slot } = await must(getSeasonSlotBracketSeats({ throwOnError: false, client, path: { seasonSlotId: expectDefined(event.slots[0]).id } }));
  const { participants } = await must(listEventParticipants({ throwOnError: false, client, path: { eventId: event.id } }));
  const { matches } = await must(getEventSchedule({ throwOnError: false, client, path: { eventId: event.id } }));
  const teamOfRow = new Map(participants.map((row) => [row.id, row.participantId]));
  const inOrder = <Side extends { sideNumber: number }>(games: { roundNumber: number; matchNumber: number; sides: readonly Side[] }[], teamOf: (side: Side) => string | null) => games
    .map(({ roundNumber, matchNumber, sides }) => ({ roundNumber, matchNumber, teams: [...sides].sort((left, right) => left.sideNumber - right.sideNumber).map(teamOf) }))
    .sort((left, right) => left.roundNumber - right.roundNumber || left.matchNumber - right.matchNumber);
  return {
    drawn: inOrder(slot.bracketGames, (side) => side.team?.id ?? null),
    played: inOrder(matches, (side) => teamOfRow.get(side.sportEventParticipantId ?? '') ?? null),
  };
}

const outcomesOf = (rows: Awaited<ReturnType<typeof sendDocumentSet>>) => rows.map((row) => [row.file === 'seats.json' ? 'SEATS' : row.kind, row.outcome]);
const seededTeams = TEAMS.map((name, index) => `${String(index + 1)} ${name} ${RUN}`).sort();

describe('SDK Functional: a seated postseason sent as test data documents', () => {
  it.each([
    ['a best-of-three series playoff', 3],
    ['a single-game knockout', 1],
  ])('seats %s\'s teams through the seat routes before its field loads, so the field holds each team with its seat\'s seed, and a second run writes no seat', async (_shape, seriesGames) => {
    const client = await rootAdmin();
    const { sportLeagueId, set, firstStartAfterMs, now } = await seatedPlayoffAndItsSet(seriesGames);
    const send = () => sendDocumentSet(set, { client, now, firstStartAfterMs, jobsTimeoutMs: 30_000 });

    const first = outcomesOf(await send());
    expect(first.slice(0, 3)).toEqual([['EVENTS', SendOutcome.LOADED], ['SEATS', SendOutcome.LOADED], ['FIELD', SendOutcome.LOADED]]);
    await expect(seatsAndField(client, sportLeagueId)).resolves.toEqual({ seats: seededTeams, field: seededTeams });
    // The seats read draws the bracket the event plays: two seated semifinal matches and a final waiting for its teams.
    const { drawn, played } = await drawnAndPlayed(client, sportLeagueId);
    expect(drawn.map(({ teams }) => teams.filter((team) => team !== null).length)).toEqual([2, 2, 0]);
    expect(drawn).toEqual(played);

    const second = outcomesOf(await send());
    expect(second.slice(0, 3)).toEqual([['EVENTS', SendOutcome.UNCHANGED], ['SEATS', SendOutcome.UNCHANGED], ['FIELD', SendOutcome.UNCHANGED]]);
    await expect(seatsAndField(client, sportLeagueId)).resolves.toEqual({ seats: seededTeams, field: seededTeams });
  });

  it('stops a run whose seats leave a seat of the bracket empty, naming the event and its failing ready check, before its FIELD document loads', async () => {
    const client = await rootAdmin();
    const { set, firstStartAfterMs, now } = await seatedPlayoffAndItsSet(1, { seatedTeams: 3 });

    await expect(sendDocumentSet(set, { client, now, firstStartAfterMs, jobsTimeoutMs: 30_000 })).rejects.toThrow(`Playoffs ${RUN}: seats.json leaves its bracket's seats unfilled; the SEATS_FILLED ready check fails`);
    await expect(getFunctionalPrisma().providerDocument.count({ where: { providerLeague: { code: set.manifest.providerLeague.code }, syncKind: 'FIELD' } })).resolves.toBe(0);
  });
});
