/**
 * A league that takes its events as test data documents (#3290 slice H, #3291): what a suite sets
 * its events, fields, games and results up with, in place of the test-event routes. The suite
 * describes a Season (teams, events, games, finals), a writer of
 * `@poolmaster/test-data-documents` turns it into the documents a feed states, and the sender
 * loads them through the API as a root admin does: the same load route, sync jobs, findings and
 * audit as any pushed league.
 *
 * - `testDataLeague` adds a league of the test's own, as a migration adds one (there is no API
 *   that adds a sport league), and names the test data provider's league its documents come from.
 * - `testDataCalendar` dates last season's play so the sender moves it to start a few days from
 *   now: the events sync makes no event that has started.
 * - `testDataSetOf` wraps written documents as the set the sender takes.
 * - `sendTestData` runs the sender with its clock at a moment of the calendar, so every document
 *   due by then loads: the fields at first, then each game's scores as the suite plays it.
 * - `headToHeadSeason` keeps a head-to-head Season's description and loads it again as the suite
 *   adds finals to it, the way a game feed restates a Season.
 * - `strokePlaySeason` is its twin for a stroke-play Season: a tournament starts, then its rounds
 *   are played one day at a time.
 * - `deleteTestDataLeagues` removes the leagues and everything loaded into them.
 *
 * Scaffolding only: no assertions and no test-specific data here.
 */
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { listEvents, type Client } from '@poolmaster/contract/sdk';
import {
  documentSetOf,
  headToHeadDocuments,
  oneEventOfSet,
  playedThrough,
  readCommittedSet,
  setForLeague,
  sendDocumentSet,
  strokePlayDocuments,
  type DocumentSet,
  type DocumentSource,
  type EventSeats,
  type HeadToHeadEvent,
  type HeadToHeadFinal,
  type HeadToHeadGame,
  type HeadToHeadSeason,
  type SendRow,
  type StrokePlayEvent,
  type TestDataDocument,
  type WeekOffset,
} from '@poolmaster/test-data-documents';
import type { Sport } from '@poolmaster/shared/domain';
import { unmappedSlotFor } from './sync-slots';
import { deleteTestSportLeagues } from './test-slots';
import { insertTestSportLeague } from './test-sport-league';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
/**
 * The most the sender waits for the jobs one load queued. It is a ceiling, not a delay: a load of a
 * large draw (the US Open's 127 matches a tour) takes over 30 seconds of jobs on a CI runner.
 */
const JOBS_TIMEOUT_MS = 150_000;

/** A league of the test's own and the test data provider's league its documents name. */
export type TestDataLeague = {
  readonly sportLeagueId: string;
  readonly urlSegment: string;
  /** Its current Season, which the documents load into. */
  readonly seasonId: string;
  /** Who its documents are from: named on every document a writer writes for it. */
  readonly source: DocumentSource;
  /** The id its documents name the Season by. */
  readonly providerSeasonId: string;
};

/** The leagues this worker's suites added, for `deleteTestDataLeagues`. */
const added: TestDataLeague[] = [];

/** A league of the test's own that plays as its sport's leagues do, with a provider league code no other run's league has. */
export async function testDataLeague(database: PrismaClient, input: { sport: Sport; name: string; timeZone?: string }): Promise<TestDataLeague> {
  const { id } = await insertTestSportLeague(database, { sport: input.sport, name: input.name, timeZone: input.timeZone ?? 'UTC' });
  const { urlSegment, currentSeasonId } = await database.sportLeague.findUniqueOrThrow({ where: { id }, select: { urlSegment: true, currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error(`${input.name} has no current Season`);
  const code = `test-${randomUUID().slice(0, 13)}`;
  const league: TestDataLeague = { sportLeagueId: id, urlSegment, seasonId: currentSeasonId, source: { providerCode: 'TEST_DATA', providerLeagueCode: code }, providerSeasonId: `season-${code}` };
  added.push(league);
  return league;
}

/**
 * Removes every league `testDataLeague` added in this worker, with the events, fields, players
 * and documents loaded into them and the provider leagues they were loaded from. A suite's own
 * rows (its pools, contests and entries) go first, by its own cleanup.
 */
export async function deleteTestDataLeagues(database: PrismaClient): Promise<void> {
  const leagues = added.splice(0);
  if (leagues.length === 0) return;
  const leagueIds = leagues.map((league) => league.sportLeagueId);
  const ofLeagues = { sportEvent: { sportLeagueId: { in: leagueIds } } };
  const ofFields = { sportEventParticipant: ofLeagues };
  // An override names whichever row it is on, so each subject of the leagues' is named.
  await database.adminOverride.deleteMany({
    where: {
      OR: [
        ofLeagues,
        { participant: { sportLeagueId: { in: leagueIds } } },
        { game: { match: ofLeagues } },
        { sideResult: { game: { match: ofLeagues } } },
        { fieldRow: ofLeagues },
        { valuation: ofFields },
        { sportLeagueSeason: { sportLeagueId: { in: leagueIds } } },
        { seasonSlot: { sportLeagueId: { in: leagueIds } } },
      ],
    },
  });
  await database.sportEventRoundMatch.deleteMany({ where: ofLeagues });
  await database.sportEventRound.deleteMany({ where: ofLeagues });
  await database.sportEventParticipantStanding.deleteMany({ where: ofFields });
  await database.sportEventSlotParticipantValuation.deleteMany({ where: ofFields });
  await database.sportEventParticipant.deleteMany({ where: ofLeagues });
  await database.sportEventSlotTier.deleteMany({ where: { slot: ofLeagues } });
  await database.sportEvent.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  // A seated team's seat keeps its Season team from going with its participant: the seats are freed first.
  await database.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { sportLeagueId: { in: leagueIds } }, data: { seasonTeamId: null } });
  await database.participantProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await database.participant.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await deleteTestSportLeagues(database, leagueIds);
  const codes = leagues.map((league) => league.source.providerLeagueCode);
  await database.providerDocument.deleteMany({ where: { providerLeague: { code: { in: codes } } } });
  await database.providerLeague.deleteMany({ where: { code: { in: codes } } });
}

/**
 * Last season's days, dated so that the sender moves them a whole 52 weeks: day 0 is 52 weeks
 * before the day `daysAhead` from now, so the Season's first event starts `daysAhead` days out.
 * The sender's clock is held at a moment of this calendar on every run (`sendTestData`). The sender
 * chooses the move from the set's first event, so a set dated by this calendar starts its first
 * event on one of days 0 to 6 (`headToHeadSeason` refuses another).
 */
export type TestDataCalendar = {
  /** YYYY-MM-DD of last season's day `offset` days after day 0. */
  day(offset: number): string;
  /** The instant `hours` (and `minutes`) into last season's day `offset`, UTC. */
  at(offset: number, hours: number, minutes?: number): string;
  /** Where the sender moves an instant of last season to. */
  moved(lastSeasonInstant: string): Date;
  /** The whole weeks the sender moves the calendar's instants by. */
  readonly offset: WeekOffset;
  /** The moment the first load is sent at: now, when the calendar was made. */
  readonly madeAt: Date;
  /** How far ahead of `madeAt` day 0 starts once moved. */
  readonly firstStartAfterMs: number;
};

export function testDataCalendar(daysAhead = 3): TestDataCalendar {
  const madeAt = new Date();
  const thisSeason = Date.parse(`${new Date(madeAt.getTime() + daysAhead * DAY_MS).toISOString().slice(0, 10)}T00:00:00.000Z`);
  const lastSeason = thisSeason - 52 * WEEK_MS;
  const instant = (offset: number, hours = 0, minutes = 0) => new Date(lastSeason + offset * DAY_MS + hours * 60 * 60 * 1000 + minutes * 60 * 1000).toISOString();
  return {
    day: (offset) => instant(offset).slice(0, 10),
    at: instant,
    moved: (lastSeasonInstant) => new Date(Date.parse(lastSeasonInstant) + 52 * WEEK_MS),
    offset: { weeks: 52 },
    madeAt,
    firstStartAfterMs: thisSeason - madeAt.getTime(),
  };
}

/** A league's written documents as the set the sender takes, in the order written, with the seats a seated postseason states. */
export function testDataSetOf(
  league: TestDataLeague,
  written: ReadonlyArray<{ readonly document: TestDataDocument; readonly dueAt: string | null }>,
  options: { seats?: readonly EventSeats[]; typicalGameMinutes?: number } = {},
): DocumentSet {
  const files = written.map((each, index) => ({ file: `${String(index + 1)}.json`, ...each }));
  const { providerLeagueCode: code } = league.source;
  return documentSetOf(
    {
      provenance: 'Made up for a test.',
      sportLeagueUrlSegment: league.urlSegment,
      providerLeague: { code, name: `Test data ${code}`, quietAfterMinutes: 240, typicalGameMinutes: options.typicalGameMinutes ?? 150, statCorrectionHours: 1 },
      documents: files.map(({ file, dueAt }) => ({ file, ...(dueAt !== null && { dueAt }) })),
    },
    new Map(files.map(({ file, document }) => [file, document])),
    options.seats ?? [],
  );
}

/**
 * Sends the set as a root admin, with the sender's clock at the moment last season's `through`
 * moves to, or at the calendar's start when none is given: every document due by then loads.
 */
export function sendTestData(client: Client, set: DocumentSet, calendar: TestDataCalendar, through?: string): Promise<SendRow[]> {
  const now = through === undefined ? calendar.madeAt : calendar.moved(through);
  return sendDocumentSet(set, { client, now: () => now, firstStartAfterMs: calendar.firstStartAfterMs, jobsTimeoutMs: JOBS_TIMEOUT_MS });
}

/** The id of the league's event its documents name `externalId`. */
export async function loadedEventId(client: Client, league: TestDataLeague, externalId: string): Promise<string> {
  const { data, error } = await listEvents({ throwOnError: false, client, query: { sportLeagueId: league.sportLeagueId } });
  if (data === undefined) throw new Error(`Listing the league's events failed: ${JSON.stringify(error)}`);
  const event = data.events.find((each) => each.providerMappings.some((mapping) => mapping.providerCode === league.source.providerCode && mapping.externalId === externalId));
  if (event === undefined) throw new Error(`No event of the league is read by "${externalId}"`);
  return event.id;
}

/** Game `matchNumber` of a `weekOfGames` week, as its documents name it. */
export const weekGameKey = (weekExternalId: string, matchNumber: number) => `${weekExternalId} game ${String(matchNumber)}`;

/**
 * A week as a game feed states it: one slot of single games between consecutive pairs of `teams`
 * (by their ids in the documents, the home team first), game 1 first, kicking off at `kickoffs`.
 * The games take their match numbers in kickoff order, so `kickoffs` rise. The field ranks the
 * teams in the order given.
 */
export function weekOfGames(input: { externalId: string; name: string; slotKey: string; teams: readonly string[]; kickoffs: readonly string[] }): HeadToHeadEvent {
  const { externalId, slotKey, teams, kickoffs } = input;
  const days = kickoffs.map((kickoff) => kickoff.slice(0, 10)).sort();
  const [startDay, endDay] = [days.at(0), days.at(-1)];
  if (startDay === undefined || endDay === undefined || kickoffs.length * 2 !== teams.length) throw new Error(`${externalId}: a week has a kickoff for each pair of its teams`);
  const team = (index: number) => teams[index] ?? null;
  return {
    externalId,
    name: input.name,
    slotKeys: [slotKey],
    startDay,
    endDay,
    field: teams.map((each, index) => ({ externalId: each, ranking: index + 1 })),
    matches: kickoffs.map((startsAt, index) => ({ slotKey, games: [{ externalId: weekGameKey(externalId, index + 1), gameNumber: 1, start: { at: startsAt }, homeTeam: team(index * 2), awayTeam: team(index * 2 + 1) }] })),
  };
}

/** A game of a described event, by the event's and the game's ids in the documents. */
export type DescribedGame = { readonly eventExternalId: string; readonly gameExternalId: string };

/**
 * A head-to-head Season a suite describes and plays: `load` sends its documents ahead of play, and
 * `play` states games' finals (or a game called off) and sends the Season again with the sender's
 * clock past the last game stated, so their SCORES document loads through the scores sync. A final
 * stated again with other scores is the feed's correction.
 */
export type TestHeadToHeadSeason = {
  load(client: Client): Promise<SendRow[]>;
  /**
   * States that games have kicked off: the Season is sent again with each game's start restated
   * as just past, the way a feed reports a kickoff that has happened.
   */
  kickOff(client: Client, games: readonly DescribedGame[]): Promise<SendRow[]>;
  /** States games' finals (or a game called off). A game not yet kicked off kicks off first. */
  play(client: Client, results: ReadonlyArray<DescribedGame & ({ readonly final: HeadToHeadFinal } | { readonly cancelled: true })>): Promise<SendRow[]>;
  /**
   * Restates the teams of games not yet played, as a feed pairs a later round again after a
   * correction to the round before: sent with the next `kickOff` or `play`.
   */
  pair(games: ReadonlyArray<DescribedGame & { readonly homeTeam: string; readonly awayTeam: string }>): void;
};

export function headToHeadSeason(
  league: TestDataLeague,
  calendar: TestDataCalendar,
  description: Pick<HeadToHeadSeason, 'teams' | 'events' | 'roster' | 'boxScores'> & { gameMinutes?: number; seats?: readonly EventSeats[] },
): TestHeadToHeadSeason {
  const gameMinutes = description.gameMinutes ?? 150;
  // The sender moves a set by the whole weeks that bring its first event's start to the calendar's
  // first day: 52 only while that event starts in the calendar's first week.
  const firstStartDay = [...description.events.map((event) => event.startDay)].sort().at(0);
  if (firstStartDay === undefined || firstStartDay < calendar.day(0) || firstStartDay > calendar.day(6)) {
    throw new Error(`A described Season's first event starts on one of the calendar's days 0 to 6, not ${String(firstStartDay)}`);
  }
  let events: readonly HeadToHeadEvent[] = description.events;
  const set = () => testDataSetOf(
    league,
    headToHeadDocuments({ source: league.source, providerSeasonId: league.providerSeasonId, gameMinutes, teams: description.teams, events, roster: description.roster, boxScores: description.boxScores }),
    { seats: description.seats, typicalGameMinutes: gameMinutes },
  );
  const settled = (game: HeadToHeadGame) => game.final !== undefined || game.cancelled === true;
  /** The latest start, in last season's dates, of a game the feed has stated as kicked off; null before any has. */
  let startedThrough: string | null = null;
  const keyOf = (game: DescribedGame) => JSON.stringify([game.eventExternalId, game.gameExternalId]);
  const startOf = (game: HeadToHeadGame) => ('at' in game.start ? game.start.at : game.start.day);
  /** When a game is over, as the writer dates its score: its minutes after its start, or the end of its day where only the day is stated. */
  const endOf = (game: HeadToHeadGame) => ('at' in game.start ? Date.parse(game.start.at) + gameMinutes * 60_000 : Date.parse(game.start.day) + 86_400_000);
  /** The instant just past that those games are stated as started at: it moves only when a later game kicks off, so a load that states nothing new restates nothing. */
  let startedAt = new Date();
  /**
   * The written set with every game that starts by the latest kicked-off game's start restated as
   * just past, by the package's one function for it (`playedThrough`): a later game has kicked off
   * only once every earlier one has.
   */
  /** When the helper's last load ended. */
  let loadedAt = new Date(0);
  /** The last load before the latest kickoff: no restated start is earlier, as that load can have set a game's teams. */
  let startedAfter = new Date(0);
  const sent = async (rows: Promise<SendRow[]>) => {
    const answer = await rows;
    loadedAt = new Date();
    return answer;
  };
  const stated = () => (startedThrough === null ? set() : playedThrough(set(), { through: startedThrough, offset: calendar.offset, startedAt, loadedAt: startedAfter }));
  /** Rewrites the games named, each through `change`; refuses a game the Season does not describe. */
  const restate = (named: readonly DescribedGame[], change: (game: HeadToHeadGame, at: number) => HeadToHeadGame) => {
    const keys = named.map(keyOf);
    const found = new Set<string>();
    events = events.map((event) => ({
      ...event,
      matches: event.matches.map((match) => ({
        ...match,
        games: match.games.map((game) => {
          const at = keys.indexOf(keyOf({ eventExternalId: event.externalId, gameExternalId: game.externalId }));
          if (at < 0) return game;
          found.add(keys[at] ?? '');
          return change(game, at);
        }),
      })),
    }));
    const missing = named.find((game) => !found.has(keyOf(game)));
    if (missing !== undefined) throw new Error(`The Season describes no game "${missing.gameExternalId}" of "${missing.eventExternalId}"`);
  };
  /** The games named have kicked off, and with them every game that starts no later. */
  const startNow = (named: readonly DescribedGame[]) => {
    const starts = events.flatMap((event) => event.matches.flatMap((match) => match.games.filter((game) => named.some((each) => keyOf(each) === keyOf({ eventExternalId: event.externalId, gameExternalId: game.externalId }))).map(startOf)));
    if (starts.length !== named.length) throw new Error('The Season describes no such game to kick off');
    const through = [...starts, ...(startedThrough === null ? [] : [startedThrough])].sort().at(-1) ?? null;
    if (through === startedThrough) return;
    startedThrough = through;
    startedAt = new Date(Date.now() - 60_000);
    startedAfter = loadedAt;
  };
  return {
    load: (client) => sent(sendTestData(client, set(), calendar)),
    kickOff: (client, games) => {
      startNow(games);
      return sent(sendTestData(client, stated(), calendar));
    },
    play: (client, results) => {
      startNow(results.filter((result) => 'final' in result));
      restate(results, (game, at) => {
        const result = results[at];
        const unplayed = { externalId: game.externalId, gameNumber: game.gameNumber, start: game.start, homeTeam: game.homeTeam, awayTeam: game.awayTeam };
        return 'final' in result ? { ...unplayed, final: result.final } : { ...unplayed, cancelled: true as const };
      });
      // Every game stated so far stands once the last of them is over.
      const lastEnd = Math.max(...events.flatMap((event) => event.matches.flatMap((match) => match.games)).filter(settled).map(endOf));
      return sent(sendTestData(client, stated(), calendar, new Date(lastEnd).toISOString()));
    },
    pair: (games) => {
      restate(games, (game, at) => {
        if (settled(game)) throw new Error(`Game "${game.externalId}" is played: its teams stand`);
        const { homeTeam, awayTeam } = games[at];
        return { ...game, homeTeam, awayTeam };
      });
    },
  };
}

/**
 * A stroke-play Season a suite describes and plays, the twin of `headToHeadSeason`: `load` sends
 * its events and fields ahead of play; `start` states that an event has begun (its start restated
 * as just past, through the package's `playedThrough`); `playThrough` sends the event's scores
 * once `round` rounds are played, with the sender's clock at the end of that round's day, so the
 * SCORES document due then loads through the scores sync. The last round's states the event final.
 */
export type TestStrokePlaySeason = {
  load(client: Client): Promise<SendRow[]>;
  start(client: Client, eventExternalId: string): Promise<SendRow[]>;
  playThrough(client: Client, eventExternalId: string, round: number): Promise<SendRow[]>;
};

export function strokePlaySeason(league: TestDataLeague, calendar: TestDataCalendar, description: { events: readonly StrokePlayEvent[] }): TestStrokePlaySeason {
  const set = () => testDataSetOf(league, strokePlayDocuments({ source: league.source, providerSeasonId: league.providerSeasonId, events: description.events }));
  /** The latest start, in last season's dates, of an event stated as begun; null before any has. */
  let startedThrough: string | null = null;
  let startedAt = new Date();
  const eventOf = (externalId: string) => {
    const event = description.events.find((each) => each.externalId === externalId);
    if (event === undefined) throw new Error(`The Season describes no event "${externalId}"`);
    return event;
  };
  /** The event has begun, and with it every event that starts no later. */
  const startNow = (externalId: string) => {
    const start = `${eventOf(externalId).startDay}T00:00:00.000Z`;
    if (startedThrough !== null && start <= startedThrough) return;
    startedThrough = start;
    startedAt = new Date(Date.now() - 60_000);
    startedAfter = loadedAt;
  };
  /** When the helper's last load ended, and the last load before the latest start: no restated start is earlier. */
  let loadedAt = new Date(0);
  let startedAfter = new Date(0);
  const sent = async (rows: Promise<SendRow[]>) => {
    const answer = await rows;
    loadedAt = new Date();
    return answer;
  };
  const stated = () => (startedThrough === null ? set() : playedThrough(set(), { through: startedThrough, offset: calendar.offset, startedAt, loadedAt: startedAfter }));
  return {
    load: (client) => sent(sendTestData(client, set(), calendar)),
    start: (client, eventExternalId) => {
      startNow(eventExternalId);
      return sent(sendTestData(client, stated(), calendar));
    },
    playThrough: (client, eventExternalId, round) => {
      const event = eventOf(eventExternalId);
      if (round < 1 || round > event.rounds) throw new Error(`"${eventExternalId}" plays rounds 1 to ${String(event.rounds)}`);
      startNow(eventExternalId);
      const roundDayEnds = new Date(Date.parse(`${event.startDay}T00:00:00.000Z`) + round * DAY_MS).toISOString();
      return sent(sendTestData(client, stated(), calendar, roundDayEnds));
    },
  };
}
/**
 * One event of a committed set, addressed to a league of the test's own that copies the
 * definitions the event is placed by from the set's real league: each of `slotKeys` is a
 * definition of the test's league with the real one's key, kind, week number and whether its
 * games can end level. The set's teams load into the test's league from its documents, so no
 * suite shares a league, a provider league or a selection of the test data provider with another.
 * Regular-season weeks and tournaments only: a seated round's definition is not copied here.
 */
export async function committedEventLeague(
  database: PrismaClient,
  input: { setFolder: string; eventExternalId: string; slotKeys: readonly string[]; name: string },
): Promise<{ league: TestDataLeague; set: DocumentSet }> {
  const committed = oneEventOfSet(readCommittedSet(input.setFolder), input.eventExternalId);
  const real = await database.sportLeague.findUniqueOrThrow({
    where: { urlSegment: committed.manifest.sportLeagueUrlSegment },
    select: { timeZone: true, sport: { select: { sport: true } }, competitionSlots: { where: { key: { in: [...input.slotKeys] } }, select: { key: true, slotKind: true, weekNumber: true, canEndTied: true } } },
  });
  const league = await testDataLeague(database, { sport: real.sport.sport, name: input.name, timeZone: real.timeZone });
  for (const key of input.slotKeys) {
    const definition = real.competitionSlots.find((each) => each.key === key);
    if (definition === undefined) throw new Error(`${committed.manifest.sportLeagueUrlSegment} has no slot definition "${key}"`);
    if (definition.slotKind !== 'WEEK' && definition.slotKind !== 'TOURNAMENT') throw new Error(`"${key}" is a ${definition.slotKind} definition, which this helper does not copy`);
    await unmappedSlotFor(database, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId], key, canEndTied: definition.canEndTied, ...(definition.weekNumber !== null && { weekNumber: definition.weekNumber }) });
  }
  return { league, set: setForLeague(committed, { sportLeagueUrlSegment: league.urlSegment, providerLeagueCode: league.source.providerLeagueCode }) };
}

/** How long past now the sender's clock stands when every document of a committed set is due. */
const WHOLE_SEASON_MS = 2 * 366 * 86_400_000;

/**
 * Sends a committed set (or one event of it). `'BEFORE_PLAY'` holds the sender's clock at now, so
 * the events and their fields load, starting a few days out. `'AFTER_PLAY'` holds it past the end
 * of the Season, so every result loads; the events keep the dates of their first load.
 */
export function sendCommittedSet(client: Client, set: DocumentSet, moment: 'BEFORE_PLAY' | 'AFTER_PLAY'): Promise<SendRow[]> {
  const now = new Date(Date.now() + (moment === 'AFTER_PLAY' ? WHOLE_SEASON_MS : 0));
  return sendDocumentSet(set, { client, now: () => now, firstStartAfterMs: 3 * 86_400_000, jobsTimeoutMs: JOBS_TIMEOUT_MS });
}
