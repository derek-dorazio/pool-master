/**
 * The pure rules for turning a sport data file into API calls: how far a test seed's dates
 * move, which of a test seed's events a run loads, and what each stored round looks like. No I/O, so it is unit tested alone.
 */

import { compareMatchPlaces, describeMatchPlace, GameSideStatus, isAtPlace, type MatchPlace, MatchPlaceMap, matchPlaceOf, MatchStatus, SeasonSlotStatus, SportEventParticipantStatus, SportEventStatus } from '@poolmaster/shared/domain';
import type { GameBoxScoreRequest } from '@poolmaster/shared/dto';
import { isTestEventName, TEST_EVENT_NAME_PREFIX, type SportDataEvent, type SportDataFieldEntry, type SportDataFile, type SportDataLeague, type SportDataRosterPlayer } from './sport-data-file';

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_LEAD_DAYS = 7;

/**
 * Whole weeks to move every tournament by, so the earliest starts at least a week after `now`
 * and each keeps its weekday and its gap to the others.
 */
export function seedDateOffsetDays(file: Pick<SportDataFile, 'sportLeagues'>, now: Date): number {
  const earliest = Math.min(...file.sportLeagues.flatMap((league) => league.events.map((event) => Date.parse(`${event.startDate}T00:00:00Z`))));
  const leadDays = (now.getTime() - earliest) / DAY_MS + MIN_LEAD_DAYS;
  return Math.max(0, Math.ceil(leadDays / 7) * 7);
}

/**
 * Whole weeks to move one test event by so it starts on its own weekday, on the first such
 * day on or after `notBefore`'s date (#1524). A run gives its first event of a league the
 * day after the run, so it lands within the week ahead, and each next event the day a week
 * after the one before, so they keep a week apart.
 */
export function rollingOffsetDays(event: Pick<SportDataEvent, 'startDate'>, notBefore: Date): number {
  const start = Date.parse(`${event.startDate}T00:00:00Z`) / DAY_MS;
  const earliest = Math.floor(notBefore.getTime() / DAY_MS);
  return Math.max(0, Math.ceil((earliest - start) / 7) * 7);
}

/**
 * An event's dates after the offset (0 for real data): it starts at `startsAt` when the file
 * gives one (a race's post time), else at 12:00 UTC, and ends at 12:00 UTC the day after its
 * end date. The end is when automatic lifecycle completes the event and settles its contests,
 * so it falls after any US finish on the end date, Hawaii's evening included (#1068). A
 * `startsAt` is on the start date in its own offset, so it is always before that end.
 */
export function shiftedEventDates(event: Pick<SportDataEvent, 'startDate' | 'endDate' | 'startsAt'>, offsetDays: number): { startDate: string; endDate: string } {
  const shift = (instant: number) => new Date(instant + offsetDays * DAY_MS).toISOString();
  const start = event.startsAt === undefined ? Date.parse(`${event.startDate}T12:00:00Z`) : Date.parse(event.startsAt);
  const end = Date.parse(`${event.endDate}T12:00:00Z`) + DAY_MS;
  return { startDate: shift(start), endDate: shift(end) };
}

/**
 * The window of a test event's slot (#2696). A bracket over several slots plays round n in its nth
 * slot, so each round's slot runs from its first game to a day after its last, moved by the
 * event's offset and never past the event's end: the slot-date rules (a pick room locks when its
 * slot starts) then behave as they do on real slots. A one-slot event (`roundNumber` null), or a
 * round the file gives no game times, takes the whole event's window.
 */
export function testSlotWindow(event: Pick<SportDataEvent, 'startDate' | 'endDate' | 'startsAt' | 'matches'>, roundNumber: number | null, offsetDays: number): { startDate: string; endDate: string } {
  const whole = shiftedEventDates(event, offsetDays);
  if (roundNumber === null) return whole;
  const times = (event.matches ?? [])
    .filter((match) => match.roundNumber === roundNumber)
    .flatMap((match) => [match.scheduledAt, ...(match.games ?? []).map((game) => game.scheduledAt)])
    .flatMap((scheduledAt) => (scheduledAt === undefined ? [] : [Date.parse(scheduledAt) + offsetDays * DAY_MS]));
  if (times.length === 0) return whole;
  const start = Math.min(...times);
  const end = Math.min(Math.max(...times) + DAY_MS, Date.parse(whole.endDate));
  return end > start ? { startDate: new Date(start).toISOString(), endDate: new Date(end).toISOString() } : whole;
}

/** An event with every match and Game time moved by `offsetMs`: the one shift both a load and a catch-up use. */
function shiftedEventMatches(event: SportDataEvent, offsetMs: number): SportDataEvent {
  if (!event.matches || offsetMs === 0) return event;
  const shift = (scheduledAt: string) => new Date(Date.parse(scheduledAt) + offsetMs).toISOString();
  return {
    ...event,
    matches: event.matches.map((match) => ({
      ...match,
      ...(match.scheduledAt !== undefined && { scheduledAt: shift(match.scheduledAt) }),
      ...(match.games !== undefined && { games: match.games.map((game) => ({ ...game, scheduledAt: shift(game.scheduledAt) })) }),
    })),
  };
}

/** The file with every match time moved by the offset (the file itself for real data). */
export function shiftedMatchTimes(file: SportDataFile, offsetDays: number): SportDataFile {
  if (offsetDays === 0) return file;
  return {
    ...file,
    sportLeagues: file.sportLeagues.map((league) => ({ ...league, events: league.events.map((event) => shiftedEventMatches(event, offsetDays * DAY_MS)) })),
  };
}

/**
 * A file event's matches and Games dated as the site has the event (#1722): moved by however far
 * the site's start is from the file's, so a later run's catch-up writes a series' Games where the
 * first run's shift put them, and where a rolled event now plays them.
 */
export function fileEventOnSite(event: SportDataEvent, siteStart: Date): SportDataEvent {
  return shiftedEventMatches(event, siteStart.getTime() - Date.parse(shiftedEventDates(event, 0).startDate));
}

/**
 * One golfer's round as the score upload takes it, or null when they did not play it: its side
 * status (a withdrawal DID_NOT_FINISH), and on a cut golfer's last round `missedCut`.
 */
export function golferRoundScore(golfer: Pick<SportDataFieldEntry, 'rounds' | 'finish' | 'withdrawnThru'>, roundNumber: number, roundsPar: number): {
  strokes: number;
  scoreToPar: number;
  thru: number;
  status: typeof GameSideStatus.FINISHED | typeof GameSideStatus.DID_NOT_FINISH;
  missedCut?: true;
} | null {
  const strokes = golfer.rounds?.at(roundNumber - 1);
  if (strokes === undefined) return null;
  const isLast = roundNumber === golfer.rounds?.length;
  if (isLast && golfer.finish === 'WD') {
    const thru = golfer.withdrawnThru ?? 9;
    return { strokes, scoreToPar: strokes - Math.round((roundsPar * thru) / 18), thru, status: GameSideStatus.DID_NOT_FINISH };
  }
  const round = { strokes, scoreToPar: strokes - roundsPar, thru: 18, status: GameSideStatus.FINISHED };
  return isLast && golfer.finish === 'MC' ? { ...round, missedCut: true } : round;
}

/** A test event already on the site: its name and where it stands. */
export interface StoredTestEvent {
  name: string;
  status: SportEventStatus;
  /** ISO start. */
  startDate: string;
}

/** One test event to load: a one-event file and the days its dates move by. */
export interface TestSeedEventLoad {
  file: SportDataFile;
  offsetDays: number;
  /** Released for contests: the league's first event. Any later one is left a draft. */
  release: boolean;
}

/** What a test seed run loads, per sport league: its chosen events together, and each alone. */
export interface TestSeedLeagueLoad {
  /** The league with just its chosen events, for the test pool's contests. */
  file: SportDataFile;
  events: TestSeedEventLoad[];
}

export interface TestSeedSelection {
  leagues: TestSeedLeagueLoad[];
  /**
   * Sport leagues left as they are: each still has a test event that has not started. Each comes
   * with a file of its test events already on the site, so test players still enter the one to come.
   */
  waiting: Array<{ name: string; file: SportDataFile }>;
}

/**
 * The part of a test seed to load now (#1524). A sport league that still has a released test
 * event yet to start is left as it is, so running again every day does not pile events up.
 * Any other league gets its next `eventsPerLeague` events not yet on the site, in file order,
 * each named "Test- <event name>"; once every event of the file is on the site the league
 * starts over with numbered copies ("Test- Super Bowl LX (2)"), so a one-event seed can be
 * loaded again and again. Any test event an earlier run left a draft is included too, so it is
 * finished, and counts toward the league's `eventsPerLeague`. Each event is loaded as its own
 * file with its own offset.
 *
 * Only each league's first event is released for contests. The ones after it are set up whole
 * but left drafts, so an admin can release one early by hand; once the released one has
 * started, the next run moves the first draft into the coming week and releases it.
 *
 * Dates roll with the run, a week at a time: the chosen events are grouped by the week (Monday
 * to Sunday) they were really played in, and those weeks are laid about a week apart from the
 * run. Every event of a week moves by the same whole weeks, so the days between them stay as
 * they were. The first week's earliest event lands on its weekday within the week after `now`;
 * each next week's earliest lands on its weekday 4 to 10 days after the week before's first
 * event, the nearest to a week (rollingOffsetDays). A league with several events (a
 * season tour) is laid out on its own; the one-event leagues (the stages of one competition)
 * share one sequence. So a football week still starts on a Thursday, a tournament still runs
 * Thursday to Sunday, every tour starts in the coming week, and the conference championships
 * fall in the coming week with the Super Bowl a week after.
 *
 * `stored` holds each sport league's events on the site, by lower-cased league name.
 */
export function selectTestSeedEvents(
  file: SportDataFile,
  stored: ReadonlyMap<string, readonly StoredTestEvent[]>,
  eventsPerLeague: number,
  now: Date,
): TestSeedSelection {
  const chosenByLeague: Array<{ league: SportDataLeague; events: SportDataEvent[] }> = [];
  const waiting: TestSeedSelection['waiting'] = [];
  const leagueFile = (league: SportDataLeague, events: SportDataEvent[]): SportDataFile => ({
    ...file,
    scope: { ...file.scope, sportLeagues: [league.name] },
    sportLeagues: [{ ...league, events }],
  });
  /** Which round of copies each candidate is: 1 for the event itself, 2 for "(2)", and so on. */
  const copies = new Map<SportDataEvent, number>();
  for (const league of file.sportLeagues) {
    if (league.events.length === 0) continue;
    const testEvents = (stored.get(league.name.toLowerCase()) ?? []).filter((event) => isTestEventName(event.name));
    const statuses = new Map(testEvents.map((event) => [event.name.toLowerCase(), event.status]));
    const upcoming = testEvents.some((event) => event.status !== SportEventStatus.DRAFT && Date.parse(event.startDate) > now.getTime());
    // Enough rounds of copies to hold every stored test event and the next ones after them.
    const rounds = Math.ceil((testEvents.length + eventsPerLeague) / league.events.length) + 1;
    const candidates = Array.from({ length: rounds }, (_, index) => index + 1).flatMap((copy) => league.events.map((event) => {
      const named = { ...event, name: `${TEST_EVENT_NAME_PREFIX}${event.name}${copy === 1 ? '' : ` (${copy})`}` };
      copies.set(named, copy);
      return named;
    }));
    // The next events not yet on the site, never two copies of one real event in the same run.
    const drafts = testEvents.filter((event) => event.status === SportEventStatus.DRAFT).length;
    const fresh = new Set<SportDataEvent>();
    const freshKeys = new Set<string>();
    for (const candidate of upcoming ? [] : candidates) {
      if (fresh.size + drafts >= eventsPerLeague) break;
      if (statuses.has(candidate.name.toLowerCase()) || freshKeys.has(candidate.key)) continue;
      fresh.add(candidate);
      freshKeys.add(candidate.key);
    }
    // A league with a released event to come is left whole, its drafts too: the first is next.
    const events = upcoming ? [] : candidates.filter((event) => fresh.has(event) || statuses.get(event.name.toLowerCase()) === SportEventStatus.DRAFT);
    if (upcoming) waiting.push({ name: league.name, file: leagueFile(league, candidates.filter((candidate) => statuses.has(candidate.name.toLowerCase()))) });
    if (events.length > 0) chosenByLeague.push({ league, events });
  }

  const offsets = new Map<SportDataEvent, number>();
  const offsetOf = (event: SportDataEvent): number => offsets.get(event) ?? 0;
  const startDay = (event: SportDataEvent): number => Date.parse(`${event.startDate}T00:00:00Z`) / DAY_MS;
  // Day 0 (1 January 1970) was a Thursday, so day + 3 counts weeks from a Monday. A later round
  // of copies comes after every real week of the round before.
  const realWeek = (event: SportDataEvent): number => (copies.get(event) ?? 1) * 1_000_000 + Math.floor((startDay(event) + 3) / 7);
  /** Lays the events' real weeks about a week after another, from the run. */
  const layOut = (events: readonly SportDataEvent[]): void => {
    const weeks = [...new Set(events.map(realWeek))].sort((a, b) => a - b);
    let notBefore = new Date(now.getTime() + DAY_MS);
    for (const week of weeks) {
      const inWeek = events.filter((event) => realWeek(event) === week);
      // One offset for the whole week, from its earliest event, so the days between its events
      // stay as they were: the semifinals still come before the final.
      const earliest = inWeek.reduce((first, event) => (startDay(event) < startDay(first) ? event : first));
      const offset = rollingOffsetDays(earliest, notBefore);
      for (const event of inWeek) offsets.set(event, offset);
      const firstStart = Math.min(...inWeek.map((event) => startDay(event) + offsetOf(event)));
      // The next week's events land on their weekdays closest to a week after this week's first:
      // from 4 to 10 days after it.
      notBefore = new Date((firstStart + 4) * DAY_MS);
    }
  };
  // A season tour (a league with several events in the file) rolls on its own, so each tour's
  // first event lands in the coming week however far apart the tours' seasons started. One-event
  // leagues are the stages of one competition (the conference championships, then the Super
  // Bowl), so they share one sequence in the order they were played.
  const stages = chosenByLeague.filter(({ league }) => league.events.length === 1);
  for (const { league, events } of chosenByLeague) if (league.events.length > 1) layOut(events);
  layOut(stages.flatMap(({ events }) => events));

  const leagues = chosenByLeague.map(({ league, events }) => {
    const shiftedStart = (event: SportDataEvent): number => startDay(event) + offsetOf(event);
    // Exactly one released: the earliest, the first in file order on a tie.
    const first = events.reduce((earliest, event) => (shiftedStart(event) < shiftedStart(earliest) ? event : earliest));
    return {
      file: leagueFile(league, events),
      events: events.map((event) => ({ file: leagueFile(league, [event]), offsetDays: offsetOf(event), release: event === first })),
    };
  });
  return { leagues, waiting };
}

/** The file event a stored test event was loaded from: "Test- Super Bowl LX (2)" is "Super Bowl LX". Null for any other event. */
export function testSeedEventNameOf(storedName: string): string | null {
  if (!isTestEventName(storedName)) return null;
  return storedName.slice(TEST_EVENT_NAME_PREFIX.length).replace(/ \(\d+\)$/, '');
}

/**
 * The games of a test seed's event whose results go in now (#1720): each the file has a result
 * for, still undecided on the site, whose kickoff (the event's start for a game with none) is at
 * or before `through`. A game still to come keeps its result for a later run, so a squares pool
 * or a pick can still be made on it. A series (#1722) is due once its last Game has started, not
 * at Game 1: its Games' spacing in the file, added to its kickoff on the site, which may be
 * shifted from the file's.
 */
export function dueResultMatches(
  fileMatches: ReadonlyArray<MatchPlace & { result?: unknown; games?: ReadonlyArray<{ scheduledAt: string }> }>,
  storedMatches: ReadonlyArray<MatchPlace & { scheduledDate: string | null; status: string }>,
  through: Date,
  eventStart: Date,
): MatchPlace[] {
  const lastGameAfter = new MatchPlaceMap(fileMatches.filter((match) => match.result !== undefined).map((match) => [match, seriesLength(match.games ?? [])] as const));
  return storedMatches
    .filter((match) => {
      const after = lastGameAfter.get(match);
      if (after === undefined || match.status !== MatchStatus.SCHEDULED) return false;
      const kickoff = match.scheduledDate === null ? eventStart.getTime() : Date.parse(match.scheduledDate);
      return kickoff + after <= through.getTime();
    })
    .map(matchPlaceOf)
    .sort(compareMatchPlaces);
}

/** How long after Game 1 a series' last Game starts, in milliseconds; 0 for a single game. */
function seriesLength(games: ReadonlyArray<{ scheduledAt: string }>): number {
  const first = games.at(0);
  const last = games.at(-1);
  return first === undefined || last === undefined ? 0 : Date.parse(last.scheduledAt) - Date.parse(first.scheduledAt);
}

/**
 * The lifecycle steps a run takes a released test event through, as an admin would on its
 * Workflow card (#1720): In Progress once it has started, then Completed, which settles its
 * contests, once every result is in. A bracket or week has every result once its last game's
 * has gone in; a tournament or race loads its results with the event, so it waits
 * for its end. Test events run with automatic lifecycle off, so their results move neither their
 * slots nor them; each step is taken through the event's slots (`testSlotsToSet`).
 */
export function testEventTransitions(
  event: { status: SportEventStatus; startDate: string; endDate: string | null },
  { now, playsMatches, everyResultIn }: { now: Date; playsMatches: boolean; everyResultIn: boolean },
): Array<typeof SportEventStatus.IN_PROGRESS | typeof SportEventStatus.COMPLETED> {
  if (event.status !== SportEventStatus.SCHEDULED && event.status !== SportEventStatus.IN_PROGRESS) return [];
  if (Date.parse(event.startDate) > now.getTime()) return [];
  const ended = playsMatches ? everyResultIn : everyResultIn && event.endDate !== null && Date.parse(event.endDate) <= now.getTime();
  const steps: Array<typeof SportEventStatus.IN_PROGRESS | typeof SportEventStatus.COMPLETED> = event.status === SportEventStatus.SCHEDULED ? [SportEventStatus.IN_PROGRESS] : [];
  return ended ? [...steps, SportEventStatus.COMPLETED] : steps;
}

/**
 * The labelled test slot a file event can be made on again: one no event holds and not yet
 * started. A slot an earlier event played to the end, or cancelled, stays so (#2013), so a new
 * event on it would never start; the loader makes it a slot of its own instead.
 */
export function reusableTestSlot<Slot extends { sportEventId: string | null; status: SeasonSlotStatus }>(slots: readonly Slot[]): Slot | undefined {
  return slots.find((slot) => slot.sportEventId === null && slot.status === SeasonSlotStatus.SCHEDULED);
}

/**
 * The slots a run or a test sets by hand to take a test event to `toStatus` (#2013), as a root
 * admin does in the event's Slots tab: In Progress starts its first slot when none has started,
 * Completed completes every slot that is not yet complete or cancelled. A slot its results have
 * already moved is left to them.
 */
export function testSlotsToSet<Slot extends { status: SeasonSlotStatus; allowedStatusMoves: readonly SeasonSlotStatus[] }>(
  slots: readonly Slot[],
  toStatus: typeof SportEventStatus.IN_PROGRESS | typeof SportEventStatus.COMPLETED,
): Slot[] {
  const movable = slots.filter((slot) => slot.allowedStatusMoves.includes(toStatus));
  if (toStatus === SportEventStatus.COMPLETED) return movable;
  return slots.some((slot) => slot.status !== SeasonSlotStatus.SCHEDULED) ? [] : movable.slice(0, 1);
}

/** A match whose result is in or that will never be played: every Game it will have is on the site. */
const DECIDED_MATCH_STATUSES: ReadonlySet<string> = new Set([MatchStatus.COMPLETED, MatchStatus.CANCELLED]);

/** A Game on the site, as a test box score finds it: its match place and number, and who plays each side. */
export interface SiteBoxScoreGame extends MatchPlace {
  gameNumber: number;
  sportEventRoundMatchGameId: string;
  /** Whether its result is in: only a decided Game takes its box score. */
  isFinal: boolean;
  /** The participant on each side, side 1 first; null for a side still to be filled. */
  sideParticipantIds: ReadonlyArray<string | null>;
}

export interface BoxScoreWrite {
  place: MatchPlace & { gameNumber: number };
  sportEventRoundMatchGameId: string;
  body: GameBoxScoreRequest;
}

/**
 * The box score writes for an event's decided Games (#2031), or every problem that stops them, so
 * a file with one bad line writes no box score at all: a Game the site does not have, a player or
 * team with no participant on the site, or a line whose player's team plays neither side of the
 * Game as the site has it. A Game still undecided is left for a later run, and so is a Game the
 * site has not made yet because its match is still to be decided: the site makes a series' Games
 * as they are played, so a playoff file's later Games wait for the run after their results go in.
 */
export function boxScoreWrites(
  event: Pick<SportDataEvent, 'boxScores'>,
  rosterPlayers: readonly SportDataRosterPlayer[],
  participantIds: ReadonlyMap<string, string | null>,
  games: readonly SiteBoxScoreGame[],
  siteMatches: ReadonlyArray<MatchPlace & { status: string }>,
): { writes: BoxScoreWrite[]; problems: string[] } {
  const undecided = new MatchPlaceMap(siteMatches.filter((match) => !DECIDED_MATCH_STATUSES.has(match.status)).map((match) => [match, true] as const));
  const teamOf = new Map(rosterPlayers.map((player) => [player.key, player.team]));
  const writes: BoxScoreWrite[] = [];
  const problems: string[] = [];
  for (const box of event.boxScores ?? []) {
    const where = `the box score of ${describeMatchPlace(box)}, game ${String(box.gameNumber)}`;
    const game = games.find((candidate) => isAtPlace(candidate, box) && candidate.gameNumber === box.gameNumber);
    if (game === undefined) {
      if (undecided.has(box)) continue;
      problems.push(`${where}: the site has no such Game`);
      continue;
    }
    if (!game.isFinal) continue;
    const lines: GameBoxScoreRequest['lines'] = [];
    for (const line of box.lines) {
      const team = teamOf.get(line.player);
      const participantId = participantIds.get(line.player) ?? null;
      const teamId = team === undefined ? null : participantIds.get(team) ?? null;
      if (participantId === null || teamId === null) {
        problems.push(`${where}: ${line.player} or their team has no participant on the site`);
        continue;
      }
      if (!game.sideParticipantIds.includes(teamId)) {
        problems.push(`${where}: ${line.player}'s team ${String(team)} plays neither side of the Game`);
        continue;
      }
      lines.push({ participantId, teamId, stats: Object.entries(line.stats).map(([stat, value]) => ({ stat: stat as keyof typeof line.stats, value })) });
    }
    writes.push({ place: { roundNumber: box.roundNumber, matchNumber: box.matchNumber, gameNumber: box.gameNumber }, sportEventRoundMatchGameId: game.sportEventRoundMatchGameId, body: { lines } });
  }
  return problems.length > 0 ? { writes: [], problems } : { writes, problems };
}

/**
 * The roster players with no active player row on their file team's field row, and why: no row
 * at all (no roster row in the event's Season), or a row on another team (the roster has moved
 * them).
 */
export function unpickableRosterPlayers(
  rosterPlayers: readonly SportDataRosterPlayer[],
  participantIds: ReadonlyMap<string, string | null>,
  fieldRowOfParticipant: ReadonlyMap<string, string>,
  playerRows: ReadonlyArray<{ participantId: string; status: string; teamSportEventParticipantId: string; teamName: string }>,
): Array<{ key: string; name: string; reason: string }> {
  const rowOf = new Map(playerRows.filter((row) => row.status === SportEventParticipantStatus.ACTIVE).map((row) => [row.participantId, row]));
  return rosterPlayers.flatMap((player) => {
    const participantId = participantIds.get(player.key) ?? null;
    const row = participantId === null ? undefined : rowOf.get(participantId);
    if (row === undefined) return [{ key: player.key, name: player.name, reason: 'no roster row in the event\'s Season' }];
    const teamId = participantIds.get(player.team) ?? null;
    const teamRow = teamId === null ? undefined : fieldRowOfParticipant.get(teamId);
    return row.teamSportEventParticipantId === teamRow ? [] : [{ key: player.key, name: player.name, reason: `the roster has them on ${row.teamName}` }];
  });
}
