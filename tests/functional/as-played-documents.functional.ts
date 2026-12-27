import { randomUUID } from 'node:crypto';
import { getEvent, type Client } from '@poolmaster/contract/sdk';
import { documentSetOf, headToHeadDocuments, sendDocumentSet, SendOutcome, type DocumentSet, type EventSeats, type HeadToHeadGame, type TestDataDocument } from '@poolmaster/test-data-documents';
import { Sport } from '@poolmaster/shared/domain';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma, getFunctionalRunId } from './setup';
import { unmappedRoundSlotsFor } from '../support/sync-slots';
import { deleteTestDataLeagues, testDataLeague } from '../support/test-data-league';
import { leagueEventsListed } from '../support/league-event-reads';

// Real events as played, sent as a set whose documents name the PoolMaster provider: the sender
// moves none of its dates and makes no test slot, so the event lands on its Season's real slots
// with its real kickoffs. Its first round was played before the set was first loaded, so its
// EVENTS document lists the rounds still to come; the event takes the played round beside them,
// and the seats' announcement time links that round's games to their matches, whose winners then
// meet in the final.

const RUN = getFunctionalRunId().slice(0, 8);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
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
  const admin = await buildRegisteredUser({ displayName: `As Played Admin ${RUN}` });
  await promoteToRootAdmin(admin);
  return admin.client;
}

const dayOf = (instant: number) => new Date(instant).toISOString().slice(0, 10);

/** A league's documents as a set of its own, named under the PoolMaster provider. */
function asPlayedSetOf(urlSegment: string, providerLeagueCode: string, written: ReadonlyArray<{ document: TestDataDocument; dueAt: string | null }>, seats: readonly EventSeats[]): DocumentSet {
  const files = written.map((each, index) => ({ file: `${String(index + 1)}.json`, ...each }));
  return documentSetOf(
    {
      provenance: 'Made up for a test.',
      sportLeagueUrlSegment: urlSegment,
      providerLeague: { code: providerLeagueCode, name: `As played ${providerLeagueCode}`, quietAfterMinutes: 240, typicalGameMinutes: 150, statCorrectionHours: 1 },
      documents: files.map(({ file, dueAt }) => ({ file, ...(dueAt !== null && { dueAt }) })),
    },
    new Map(files.map(({ file, document }) => [file, document])),
    seats,
  );
}

/**
 * A four-team single-game knockout of the test's own: its semifinals played yesterday, its final
 * three days from now, its bracket announced a week ago. The EVENTS document (and each FIELD
 * document's event) lists the final alone, the round still to come when it is loaded.
 */
async function knockoutHalfPlayed(): Promise<{ sportLeagueId: string; set: DocumentSet; kickoffs: { semifinals: string[]; final: string } }> {
  const database = getFunctionalPrisma();
  const league = await testDataLeague(database, { sport: Sport.BASKETBALL, name: `As Played ${RUN} L${randomUUID().slice(0, 8)}` });
  const [semifinalKey, finalKey] = await unmappedRoundSlotsFor(database, {
    sportLeagueId: league.sportLeagueId,
    seasonIds: [league.seasonId],
    competitionCode: `PLAYOFFS_${randomUUID().slice(0, 8).toUpperCase()}`,
    rounds: [{ slotKind: 'SEMIFINAL', seriesGames: 1, seats: SEMIFINAL_SEATS }, { slotKind: 'FINAL', seriesGames: 1 }],
  });
  const today = Date.parse(`${dayOf(Date.now())}T00:00:00.000Z`);
  const semifinals = [today - DAY + 17 * HOUR, today - DAY + 20 * HOUR].map((at) => new Date(at).toISOString());
  const final = new Date(today + 3 * DAY + 19 * HOUR).toISOString();
  const teamId = (index: number) => `t-${String(index + 1)}`;
  const game = (externalId: string, at: string, home: string | null, away: string | null, homeScore?: number, awayScore?: number): HeadToHeadGame => ({
    externalId, gameNumber: 1, start: { at }, homeTeam: home, awayTeam: away, ...(homeScore !== undefined && awayScore !== undefined && { final: { homeScore, awayScore } }),
  });
  const source = { providerCode: 'POOLMASTER' as const, providerLeagueCode: league.source.providerLeagueCode };
  const written = headToHeadDocuments({
    source,
    // A provider naming our keys names the Season by its own id.
    providerSeasonId: league.seasonId,
    gameMinutes: 150,
    teams: TEAMS.map((name, index) => ({ externalId: teamId(index), name: `${name} ${RUN}` })),
    events: [{
      externalId: `knockout-${randomUUID().slice(0, 8)}`,
      name: `Knockout ${RUN}`,
      slotKeys: [semifinalKey, finalKey],
      startDay: dayOf(Date.parse(semifinals[0] ?? '')),
      endDay: dayOf(Date.parse(final)),
      field: TEAMS.map((_, index) => ({ externalId: teamId(index) })),
      matches: [
        // Seed 4 beats seed 1; seed 2 beats seed 3.
        { slotKey: semifinalKey, games: [game('sf1', semifinals[0] ?? '', teamId(0), teamId(3), 70, 75)] },
        { slotKey: semifinalKey, games: [game('sf2', semifinals[1] ?? '', teamId(1), teamId(2), 81, 77)] },
        { slotKey: finalKey, games: [game('f', final, teamId(3), teamId(1))] },
      ],
    }],
  });
  // The semifinals had started when the set was first loaded: its event is stated from the final on.
  const fromTheFinal = (document: TestDataDocument): TestDataDocument => {
    const onlyFinal = <Event extends { providerSlots: Array<{ place?: { matchType: string; code?: string } | null }> }>(event: Event): Event => ({
      ...event,
      providerSlots: event.providerSlots.filter((play) => play.place?.matchType !== 'PROVIDER_CODE' || play.place.code === finalKey),
    });
    if (document.kind === 'EVENTS') return { ...document, events: document.events.map((event) => ({ ...onlyFinal(event), startDate: final })) };
    if (document.kind === 'FIELD') return { ...document, event: { ...onlyFinal(document.event), startDate: final } };
    return document;
  };
  const seats: EventSeats[] = [{
    eventExternalId: written[0]?.document.kind === 'EVENTS' ? written[0].document.events[0]?.externalId ?? '' : '',
    seats: TEAMS.map((_, index) => ({ teamExternalId: teamId(index), seedGroupCode: 'LEAGUE', conferenceCode: null, seed: index + 1, playIn: null, unseeded: null, groupSetSeat: null })),
    seedGroupNames: [],
    teamsSetAt: new Date(today - 7 * DAY).toISOString(),
    playInLinks: [],
  }];
  const set = asPlayedSetOf(league.urlSegment, league.source.providerLeagueCode, written.map(({ document, dueAt }) => ({ document: fromTheFinal(document), dueAt })), seats);
  return { sportLeagueId: league.sportLeagueId, set, kickoffs: { semifinals, final } };
}

/** The event's games as they stand: whether each locks within the hour before its kickoff, whether it is on a test slot, and its sides' teams and outcomes. */
async function gamesOf(sportLeagueId: string, kickoffOf: (round: number, match: number) => string): Promise<string[]> {
  const games = await getFunctionalPrisma().sportEventRoundMatchGame.findMany({
    where: { match: { sportEvent: { sportLeagueId } } },
    select: {
      locksAt: true,
      eventSlot: { select: { seasonSlot: { select: { isTestData: true } } } },
      match: { select: { matchNumber: true, sportEventRound: { select: { roundNumber: true } }, sides: { orderBy: { sideNumber: 'asc' }, select: { outcome: true, sportEventParticipant: { select: { participant: { select: { name: true } } } } } } } },
    },
  });
  return games
    .map((each) => {
      const round = each.match.sportEventRound.roundNumber;
      const before = Date.parse(kickoffOf(round, each.match.matchNumber)) - (each.locksAt?.getTime() ?? Number.NaN);
      return `R${String(round)}M${String(each.match.matchNumber)} ${before >= 0 && before <= HOUR ? 'locks by its kickoff' : `locks at ${each.locksAt?.toISOString() ?? 'no time'}`} ${each.eventSlot.seasonSlot.isTestData ? 'test slot' : 'real slot'}: ${each.match.sides.map((side) => `${side.sportEventParticipant?.participant.name ?? '?'} ${side.outcome}`).join(' v ')}`;
    })
    .sort();
}

const outcomesOf = (rows: Awaited<ReturnType<typeof sendDocumentSet>>) => rows.map((row) => [row.file === 'seats.json' ? 'SEATS' : row.kind, row.outcome]);

describe('SDK Functional: real events as played, sent under the PoolMaster provider', () => {
  it('loads a knockout whose first round was played before the load with its own dates on its Season\'s real slots, links the played games through the seats\' announcement time, and sends the winners to the final', async () => {
    const client = await rootAdmin();
    const { sportLeagueId, set, kickoffs } = await knockoutHalfPlayed();
    expect(set.provider).toBe('POOLMASTER');
    const send = () => sendDocumentSet(set, { client, now: () => new Date(), firstStartAfterMs: 3 * DAY, release: true, jobsTimeoutMs: 30_000 });

    expect(outcomesOf(await send())).toEqual([
      ['EVENTS', SendOutcome.LOADED],
      ['SEATS', SendOutcome.LOADED],
      ['FIELD', SendOutcome.LOADED],
      ['FIELD', SendOutcome.RELEASED],
      // Each semifinal's end brings a SCORES document; the later restates the earlier.
      ['SCORES', SendOutcome.SUPERSEDED],
      ['SCORES', SendOutcome.LOADED],
      ['FIELD', SendOutcome.LOADED],
    ]);
    const name = (index: number) => `${TEAMS[index] ?? ''} ${RUN}`;
    const kickoffOf = (round: number, match: number) => round === 1 ? kickoffs.semifinals[match - 1] : kickoffs.final;
    await expect(gamesOf(sportLeagueId, kickoffOf)).resolves.toEqual([
      `R1M1 locks by its kickoff real slot: ${name(0)} LOST v ${name(3)} WON`,
      `R1M2 locks by its kickoff real slot: ${name(1)} WON v ${name(2)} LOST`,
      `R2M1 locks by its kickoff real slot: ${name(3)} PENDING v ${name(1)} PENDING`,
    ].sort());
    // The event is the PoolMaster provider's, and ends at the final's real kickoff, never moved.
    // The league's one event, and its provider ids from its own read.
    const listed = await leagueEventsListed(client, sportLeagueId);
    expect(listed).toHaveLength(1);
    const { event } = (await getEvent({ client, throwOnError: true, path: { eventId: listed[0].id } })).data;
    expect([event.providerMappings.map((mapping) => mapping.providerCode), event.endDate]).toEqual([['POOLMASTER'], kickoffs.final]);

    // A second run sends nothing again.
    expect(outcomesOf(await send()).map(([, outcome]) => outcome).filter((outcome) => outcome === SendOutcome.LOADED)).toEqual([]);
  });
});
