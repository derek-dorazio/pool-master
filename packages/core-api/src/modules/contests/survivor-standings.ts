/**
 * A survivor contest's season (#719): its weeks in order, and each entry's run through them, who is
 * still standing and the weeks each survived. One read for the live leaderboard and for
 * settlement, so the two cannot drift apart, as pick-em-standings.ts is for pick'em. The rules of
 * a run are in survivor.ts in the head-to-head family; the pick sheet and the reminders read the
 * same season through `loadSurvivorRecords`.
 *
 * A settled week is read from what settlement saved, and its games are not read (#4052). The games
 * of the weeks still open, started and not settled, are read by the caller's own read: the board's
 * with their scores, which it shows; every other caller's as shapes, since who won decides a week.
 */
import type {
  ContestEntryRoundMatchPredictionRepository,
  ContestEntrySeasonPrediction,
  ContestEntrySlotStandingRepository,
  EntrySettledSurvivorWeek,
  SportEventRepository,
} from '@poolmaster/shared/db';
import {
  ContestEntryStatus,
  SeasonSlotStatus,
  contestEntrySlotStatus,
  entrySlotOfCoveredSlot,
  type Contest,
  type ContestEntry,
  type EntrySlotStatuses,
  type SportEvent,
  type SportEventRoundMatchStructure,
  isLocked,
  isSportEventStatusFinished,
  rankTallies,
} from '@poolmaster/shared/domain';
import type { EventGamesReads } from '../events/event-games-reader';
import { contestWeeksOf } from './contest-weeks';
import { survivorRun, type SurvivorRun, type SurvivorSavedWeek, type SurvivorWeek } from '../scoring-families/head-to-head/survivor';
import { weeklySeasonTeamPicks, type TeamPick } from '../scoring-families/head-to-head/game-picks';

/** What an entry's season is read from: its picks, and what its settled weeks saved. */
export interface SurvivorRecordsReadDeps {
  sportEvents: Pick<SportEventRepository, 'findContestEvents'>;
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvents'>;
  slotStandings: Pick<ContestEntrySlotStandingRepository, 'findSettledGameSlots' | 'findSettledSurvivorWeeks'>;
}

/** The slot of an event an open week is played in: what its games are read by. */
export interface OpenSurvivorWeek {
  sportEventId: string;
  seasonSlotId: string;
}

/** How a caller reads the games of the weeks still open: with their scores only where it shows them. Asked for nothing when no week is open. */
export type OpenWeekGamesRead<Game extends SportEventRoundMatchStructure> = (weeks: readonly OpenSurvivorWeek[]) => Promise<readonly Game[]>;

/** The open weeks' games as every reader but the board needs them: who plays, and who won; no score. One statement. */
export function openWeekShapes(eventGames: Pick<EventGamesReads, 'slotShapes'>): OpenWeekGamesRead<SportEventRoundMatchStructure> {
  return (weeks) => eventGames.slotShapes([...new Set(weeks.map((week) => week.sportEventId))], weeks.map((week) => week.seasonSlotId));
}

/**
 * One week of the season (#2016): a covered slot an event plays, its place in the season and, while
 * it is open, the slot's games, cancelled ones included. A regular-season week is an event's one slot; a playoff's
 * rounds are each a slot of its event, and so each a week (#785).
 */
export interface SurvivorSeasonWeek<Game extends SportEventRoundMatchStructure = SportEventRoundMatchStructure> {
  /** The covered slot the week is: what its picks and results key by. */
  contestSeasonSlotId: string;
  /** The Season slot the week is: what a pick names its week by. */
  seasonSlotId: string;
  event: SportEvent;
  /** The entry row that holds an entry's status for the week: the week's own slot (#2016, 18.A0). */
  entrySlotId: string | null;
  /**
   * Whether the week is one of several covered slots of its event (a playoff's rounds, #785): the
   * one place this is decided, which every screen and email reads.
   */
  roundOfEvent: boolean;
  /** What the week is called (`contestWeeksOf`): its slot's label for one of several of its event, else the event's name. */
  name: string;
  /** The week's first kickoff (`contestWeeksOf`). */
  startDate: Date;
  /** 1 for the contest's first week. */
  weekNumber: number;
  /**
   * Whether its first game has kicked off: picks lock then, and a week not started decides
   * nothing. An event's first covered slot starts with the event, so its submit closes then; a
   * later slot at its own first game.
   */
  started: boolean;
  /** A cancelled week counts for nothing (#743): nobody is out for it. */
  cancelled: boolean;
  /** The week has settled (#3969): how it went for each entry is saved, and its games are not read. */
  settled: boolean;
  /** When the week locks (#3078); null while its slot has no lock. */
  locksAt: Date | null;
  /** The games of an open week, started and not settled; none for any other. */
  games: Game[];
}

export interface SurvivorEntryStanding<Entry extends ContestEntry> {
  entry: Entry;
  run: SurvivorRun;
  /** The entry's pick in each week, by the week's covered slot. */
  picks: Map<string, SurvivorSeasonPick>;
  /**
   * Still standing: entries out in the same week share a place, below every entry still in.
   * Entries still in rank by lives left (#1754), then weeks survived.
   */
  alive: boolean;
  position: number;
  displayPosition: string;
}

export interface SurvivorSeasonStandings<Game extends SportEventRoundMatchStructure, Entry extends ContestEntry> {
  weeks: SurvivorSeasonWeek<Game>[];
  /** Ranked, best first: every entry that submitted a week. */
  entries: SurvivorEntryStanding<Entry>[];
}

/**
 * Whether a week has started: at its slot's lock (#3078), the stored lock, never the feed's start
 * or status. A slot with no lock yet has not started; a finished event's weeks all have.
 */
export function survivorWeekStarted(slot: Parameters<typeof isLocked>[0], event: Pick<SportEvent, 'status'>, now: Date): boolean {
  return isSportEventStatusFinished(event.status) || isLocked(slot, now);
}

/**
 * The contest's weeks, in play order (#2016), as their slots and events have them: whether each has
 * started, was cancelled and has settled (`settledSlotIds`). A covered slot no event plays yet is
 * not a week so far. It reads nothing, and holds no game.
 */
function survivorCalendarOf(
  contest: Pick<Contest, 'sportEventIds' | 'contestType' | 'coveredSlots'>,
  eventsById: ReadonlyMap<string, SportEvent>,
  settledSlotIds: ReadonlySet<string>,
  now: Date,
): Omit<SurvivorSeasonWeek, 'games'>[] {
  return contestWeeksOf(contest, eventsById).map(({ slot, event, roundOfEvent, name, startDate }, index) => ({
    contestSeasonSlotId: slot.contestSeasonSlotId,
    seasonSlotId: slot.seasonSlotId,
    event,
    entrySlotId: entrySlotOfCoveredSlot(contest, slot.contestSeasonSlotId),
    roundOfEvent,
    name,
    startDate,
    weekNumber: index + 1,
    started: survivorWeekStarted(slot, event, now),
    // A cancelled slot counts for nothing (#743), decided on the slot (18.A).
    cancelled: slot.status === SeasonSlotStatus.CANCELLED,
    settled: settledSlotIds.has(slot.contestSeasonSlotId),
    locksAt: slot.locksAt,
  }));
}

/** The weeks a run still reads the games of: started, not settled and not cancelled. */
function openWeeksOf(weeks: readonly Omit<SurvivorSeasonWeek, 'games'>[]): OpenSurvivorWeek[] {
  return weeks.filter((week) => week.started && !week.settled && !week.cancelled)
    .map((week) => ({ sportEventId: week.event.id, seasonSlotId: week.seasonSlotId }));
}

/** Each week with its own games of those read. */
function withGames<Game extends SportEventRoundMatchStructure>(weeks: readonly Omit<SurvivorSeasonWeek, 'games'>[], games: readonly Game[]): SurvivorSeasonWeek<Game>[] {
  return weeks.map((week) => ({
    ...week,
    games: games.filter((match) => match.sportEventId === week.event.id && match.slot.seasonSlotId === week.seasonSlotId),
  }));
}

/**
 * The contest's weeks, in play order (#2016): each covered slot an event plays, whether it has
 * settled, and the games of those still open, by `readOpenGames`. A covered slot no event plays yet
 * is not a week so far. `settledSlotIds` are the covered slots whose saved results are read; a
 * caller that already holds one event passes it in, and only the others are read (#1201).
 */
async function loadSurvivorWeeks<Game extends SportEventRoundMatchStructure>(
  deps: Pick<SurvivorRecordsReadDeps, 'sportEvents'>,
  contest: Pick<Contest, 'sportEventIds' | 'contestType' | 'coveredSlots'>,
  now: Date,
  settledSlotIds: ReadonlySet<string>,
  readOpenGames: OpenWeekGamesRead<Game>,
  loadedEvent?: SportEvent,
): Promise<SurvivorSeasonWeek<Game>[]> {
  const otherIds = contest.sportEventIds.filter((id) => id !== loadedEvent?.id);
  const otherEvents = otherIds.length === 0 ? [] : await deps.sportEvents.findContestEvents(otherIds);
  // A loaded event the contest does not cover is read by no week: each week reads its own event's games.
  const eventsById = new Map((loadedEvent ? [...otherEvents, loadedEvent] : otherEvents).map((event) => [event.id, event]));
  const weeks = survivorCalendarOf(contest, eventsById, settledSlotIds, now);
  const open = openWeeksOf(weeks);
  return withGames(weeks, open.length === 0 ? [] : await readOpenGames(open));
}

/** The entry's weeks as its run reads them, from its picks across the season and what its settled weeks saved, each by the week's covered slot. */
export function survivorWeeksOf(
  entry: EntrySlotStatuses,
  weeks: readonly SurvivorSeasonWeek[],
  picks: ReadonlyMap<string, SurvivorSeasonPick>,
  saved: ReadonlyMap<string, SurvivorSavedWeek>,
): SurvivorWeek[] {
  return weeks.map(({ contestSeasonSlotId, event, entrySlotId, started, cancelled, settled, games }) => {
    const pick = picks.get(contestSeasonSlotId) ?? null;
    return {
      contestSeasonSlotId,
      sportEventId: event.id,
      started,
      cancelled,
      submitted: contestEntrySlotStatus(entry, entrySlotId) === ContestEntryStatus.SUBMITTED,
      settled,
      saved: settled ? saved.get(contestSeasonSlotId) ?? null : null,
      games,
      pick,
      // A voided pick's team is not used up (#2016).
      pickedParticipantId: pick === null || pick.void !== null ? null : pick.participantId,
    };
  });
}

/** A survivor pick read across the season, with the team and participant it names (survivor picks a team, never a seat). */
export type SurvivorSeasonPick = TeamPick<ContestEntrySeasonPrediction> & { participantId: string };

/**
 * Each entry's pick per week, by the week's covered slot: a survivor week holds one. A pick names
 * its week by the Season slot its game is played in, and one in no week of the contest is left out. A pick that stands wins over one voided in the same week (#2016):
 * an entry whose pick was voided before kickoff picks again.
 */
export function survivorPicksByEntry(
  predictions: readonly ContestEntrySeasonPrediction[],
  weeks: readonly SurvivorSeasonWeek[],
): Map<string, Map<string, SurvivorSeasonPick>> {
  const weekOfSlot = new Map(weeks.map((week) => [week.seasonSlotId, week.contestSeasonSlotId]));
  const byEntry = new Map<string, Map<string, SurvivorSeasonPick>>();
  for (const prediction of weeklySeasonTeamPicks(predictions)) {
    const key = weekOfSlot.get(prediction.seasonSlotId);
    if (key === undefined) continue;
    const picks = byEntry.get(prediction.contestEntryId) ?? new Map<string, SurvivorSeasonPick>();
    if (prediction.void !== null && picks.has(key)) continue;
    picks.set(key, prediction);
    byEntry.set(prediction.contestEntryId, picks);
  }
  return byEntry;
}

/** The contest's weeks, with each entry's picks and what each entry's settled weeks saved, by entry then by the week's covered slot. */
export interface SurvivorRecords<Game extends SportEventRoundMatchStructure = SportEventRoundMatchStructure> {
  weeks: SurvivorSeasonWeek<Game>[];
  /** The entries' picks as read, for a caller that places them again under an entry's lock. */
  predictions: ContestEntrySeasonPrediction[];
  picksByEntry: Map<string, Map<string, SurvivorSeasonPick>>;
  savedByEntry: Map<string, Map<string, SurvivorSavedWeek>>;
}

/**
 * What the named entries' runs are read from (#4052): the contest's weeks, the entries' picks, and
 * what their settled weeks saved. For the pick sheet, the reminders and the entry's page
 * (`entrySlotRefusals`), and for the season the board and settlement rank (`loadSurvivorSeason`). `savedSlotIds`, given by settlement alone,
 * names the weeks to read as saved in place of every settled one, so the weeks it settles again are
 * worked out again.
 *
 * Don't use for: a ranked season (use `loadSurvivorSeason`).
 */
export async function loadSurvivorRecords<Game extends SportEventRoundMatchStructure>(
  deps: SurvivorRecordsReadDeps,
  contest: Pick<Contest, 'id' | 'sportEventIds' | 'contestType' | 'coveredSlots'>,
  entryIds: readonly string[],
  now: Date,
  readOpenGames: OpenWeekGamesRead<Game>,
  known: { sportEvent?: SportEvent; savedSlotIds?: ReadonlySet<string> } = {},
): Promise<SurvivorRecords<Game>> {
  const settledSlotIds = known.savedSlotIds
    ?? new Set((await deps.slotStandings.findSettledGameSlots([contest.id])).map((slot) => slot.contestSeasonSlotId));
  const [weeks, predictions, saved] = await Promise.all([
    loadSurvivorWeeks(deps, contest, now, settledSlotIds, readOpenGames, known.sportEvent),
    deps.predictions.findByEntriesAndEvents(entryIds, contest.sportEventIds),
    settledSlotIds.size === 0 ? [] : deps.slotStandings.findSettledSurvivorWeeks(entryIds),
  ]);
  return recordsOf(weeks, predictions, saved);
}

/** The records a run reads, from a contest's weeks and its entries' own rows. */
function recordsOf<Game extends SportEventRoundMatchStructure>(
  weeks: SurvivorSeasonWeek<Game>[],
  predictions: ContestEntrySeasonPrediction[],
  saved: readonly EntrySettledSurvivorWeek[],
): SurvivorRecords<Game> {
  const savedByEntry: SurvivorRecords['savedByEntry'] = new Map();
  for (const { contestEntryId, contestSeasonSlotId, ...week } of saved) {
    savedByEntry.set(contestEntryId, (savedByEntry.get(contestEntryId) ?? new Map<string, SurvivorSavedWeek>()).set(contestSeasonSlotId, week));
  }
  return { weeks, predictions, picksByEntry: survivorPicksByEntry(predictions, weeks), savedByEntry };
}

/**
 * What the named entries' runs are read from, as `loadSurvivorRecords` answers it, for several
 * contests together (#4166): the viewer's own entries across a league's live contests
 * (`openPickSlots`). Which weeks have settled is the contests' own (`gamesSettled`) and their
 * events are given, so it reads the entries' picks, what their settled weeks saved, and the games
 * of the weeks still open: three statements however many contests, two while none has settled a week.
 *
 * Don't use for: one contest (`loadSurvivorRecords`), or a ranked season (`loadSurvivorSeason`).
 */
export async function loadSurvivorRecordsByContests<Game extends SportEventRoundMatchStructure>(
  deps: { predictions: SurvivorRecordsReadDeps['predictions']; slotStandings: Pick<SurvivorRecordsReadDeps['slotStandings'], 'findSettledSurvivorWeeks'> },
  asked: readonly { contest: Pick<Contest, 'id' | 'sportEventIds' | 'contestType' | 'coveredSlots'>; entryIds: readonly string[] }[],
  eventsById: ReadonlyMap<string, SportEvent>,
  now: Date,
  readOpenGames: OpenWeekGamesRead<Game>,
): Promise<ReadonlyMap<string, SurvivorRecords<Game>>> {
  const seasons = asked.map(({ contest, entryIds }) => {
    const settledSlotIds = new Set(contest.coveredSlots.filter((slot) => slot.gamesSettled).map((slot) => slot.contestSeasonSlotId));
    return { contest, entryIds: new Set(entryIds), hasSettled: settledSlotIds.size > 0, calendar: survivorCalendarOf(contest, eventsById, settledSlotIds, now) };
  });
  const open = seasons.flatMap(({ calendar }) => openWeeksOf(calendar));
  const withSaved = seasons.filter(({ hasSettled }) => hasSettled).flatMap(({ entryIds }) => [...entryIds]);
  const [predictions, saved, games] = await Promise.all([
    deps.predictions.findByEntriesAndEvents(seasons.flatMap(({ entryIds }) => [...entryIds]), [...new Set(seasons.flatMap(({ contest }) => contest.sportEventIds))]),
    withSaved.length === 0 ? [] : deps.slotStandings.findSettledSurvivorWeeks(withSaved),
    open.length === 0 ? [] : readOpenGames(open),
  ]);
  return new Map(seasons.map(({ contest, entryIds, calendar }) => [contest.id, recordsOf(
    withGames(calendar, games),
    predictions.filter((pick) => entryIds.has(pick.contestEntryId)),
    saved.filter((week) => entryIds.has(week.contestEntryId)),
  )]));
}

/** An entry's run through the contest's weeks, from the records read for it: the one way its season is worked out. */
export function survivorRunOf(entry: Pick<ContestEntry, 'id'> & EntrySlotStatuses, records: SurvivorRecords, lives: number): SurvivorRun {
  const { weeks, picksByEntry, savedByEntry } = records;
  return survivorRun(survivorWeeksOf(entry, weeks, picksByEntry.get(entry.id) ?? new Map<string, SurvivorSeasonPick>(), savedByEntry.get(entry.id) ?? new Map<string, SurvivorSavedWeek>()), lives);
}

/** Whether an entry is out ahead of a week, by its run: one that went out in an earlier week of the contest picks no later one. */
export function outAheadOf(contest: Pick<Contest, 'coveredSlots'>, records: Pick<SurvivorRecords, 'weeks'>, { eliminatedAt }: SurvivorRun): (contestSeasonSlotId: string) => boolean {
  const placeOf = (contestSeasonSlotId: string | undefined) => contest.coveredSlots.findIndex((covered) => covered.contestSeasonSlotId === contestSeasonSlotId);
  const outAt = eliminatedAt === null ? null : placeOf(records.weeks[eliminatedAt]?.contestSeasonSlotId);
  return (contestSeasonSlotId) => outAt !== null && outAt < placeOf(contestSeasonSlotId);
}

/**
 * The season so far: `counted`, every entry that submitted a week, run through the weeks with the contest's
 * `lives` (`survivorLivesOf`, #1754) and ranked: entries still standing first, then more lives
 * left, then more weeks survived. Entries out have no life left, and the one out later survived
 * more weeks. Entries that tie share a place. Settled weeks count as they were saved; `savedSlotIds`
 * as `loadSurvivorRecords` reads it.
 */
export async function loadSurvivorSeason<Game extends SportEventRoundMatchStructure, Entry extends ContestEntry>(
  deps: SurvivorRecordsReadDeps,
  contest: Pick<Contest, 'id' | 'sportEventIds' | 'contestType' | 'coveredSlots'>,
  counted: readonly Entry[],
  now: Date,
  lives: number,
  readOpenGames: OpenWeekGamesRead<Game>,
  savedSlotIds?: ReadonlySet<string>,
): Promise<SurvivorSeasonStandings<Game, Entry>> {
  const records = await loadSurvivorRecords(deps, contest, counted.map((entry) => entry.id), now, readOpenGames, { savedSlotIds });
  const { weeks, picksByEntry } = records;

  const runs = counted.map((entry) => {
    const picks = picksByEntry.get(entry.id) ?? new Map<string, SurvivorSeasonPick>();
    const run = survivorRunOf(entry, records, lives);
    return { entry, run, picks, alive: run.eliminatedAt === null };
  });
  const better = (left: (typeof runs)[number], right: (typeof runs)[number]) =>
    Number(right.alive) - Number(left.alive)
    || right.run.livesLeft - left.run.livesLeft
    || right.run.weeksSurvived - left.run.weeksSurvived;
  const ordered = [...runs].sort((left, right) =>
    better(left, right) || left.entry.entryNumber - right.entry.entryNumber || left.entry.name.localeCompare(right.entry.name));
  // Entries `better` calls equal share the place, kept in entry order (the one ranker, #2632).
  const ranked = rankTallies(ordered, better);
  return { weeks, entries: ranked };
}
