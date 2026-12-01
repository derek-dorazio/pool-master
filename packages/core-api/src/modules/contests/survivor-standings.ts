/**
 * A survivor contest's season (#719): its weeks in order, and each entry's run through them, who is
 * still standing and the weeks each survived. One read for the live leaderboard and for
 * settlement, so the two cannot drift apart, as pick-em-standings.ts is for pick'em. The rules of
 * a run are in survivor.ts in the head-to-head family; picking a week reads the same weeks
 * through `survivorWeeksOf`.
 */
import type {
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryRepository,
  ContestEntrySeasonPrediction,
  ContestEntryWithSquad,
  SportEventRoundMatchRepository,
  SportEventRepository,
} from '@poolmaster/shared/db';
import {
  ContestEntryStatus,
  MatchStatus,
  SportEventStatus,
  contestEntrySlotStatus,
  entrySlotOfEvent,
  firstCoveredSlotOfEvent,
  hasSubmittedAnySlot,
  type Contest,
  type ContestEntry,
  type SportEvent,
  type SportEventRoundMatch,
  hasSportEventStarted,
  isSportEventStatusFinished,
} from '@poolmaster/shared/domain';
import { slotLabel } from '@poolmaster/shared/display-strings';
import { hasRoundMatchStarted, openingRoundNumber } from './entry-window';
import { survivorRun, type SurvivorRun, type SurvivorWeek } from '../scoring-families/head-to-head/survivor';

export interface SurvivorStandingsReadDeps {
  sportEvents: Pick<SportEventRepository, 'findByIds'>;
  entries: Pick<ContestEntryRepository, 'findByContestWithSquad'>;
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvents'>;
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvents'>;
}

/**
 * One week of the season (#2016): a covered slot an event plays, its place in the season and the
 * slot's games, cancelled ones included. A regular-season week is an event's one slot; a playoff's
 * rounds are each a slot of its event, and so each a week (#785).
 */
export interface SurvivorSeasonWeek {
  /** The covered slot the week is: what its picks and results key by. */
  contestSeasonSlotId: string;
  event: SportEvent;
  /** The covered slot whose entry row holds an entry's status for the week's event (#2016). */
  entrySlotId: string | null;
  /** The round of the event its games are played in; 1 for a week with no game yet. */
  roundNumber: number;
  /**
   * Whether the week is one of several covered slots of its event (a playoff's rounds, #785): the
   * one place this is decided, which every screen and email reads.
   */
  roundOfEvent: boolean;
  /** What the week is called: its slot's label for a round of its event, else the event's name. */
  name: string;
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
  games: SportEventRoundMatch[];
}

export interface SurvivorEntryStanding {
  entry: ContestEntryWithSquad;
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

export interface SurvivorSeasonStandings {
  weeks: SurvivorSeasonWeek[];
  /** Ranked, best first: every entry that submitted a week. */
  entries: SurvivorEntryStanding[];
}

/**
 * The contest's weeks, in play order (#2016): each covered slot an event plays, with the slot's
 * games. A covered slot no event plays yet is not a week so far. A caller that already holds one
 * event and its matches passes them in, and only the other events are read (#1201).
 */
export async function loadSurvivorWeeks(
  deps: Pick<SurvivorStandingsReadDeps, 'sportEvents' | 'matches'>,
  contest: Pick<Contest, 'sportEventIds' | 'contestType' | 'coveredSlots'>,
  now: Date,
  loaded?: { sportEvent: SportEvent; matches: readonly SportEventRoundMatch[] },
): Promise<SurvivorSeasonWeek[]> {
  const otherIds = contest.sportEventIds.filter((id) => id !== loaded?.sportEvent.id);
  const [otherEvents, otherMatches] = otherIds.length === 0
    ? [[], []]
    : await Promise.all([
      deps.sportEvents.findByIds(otherIds),
      deps.matches.findBySportEvents(otherIds),
    ]);
  const own = loaded && contest.sportEventIds.includes(loaded.sportEvent.id) ? loaded : undefined;
  const eventsById = new Map((own ? [...otherEvents, own.sportEvent] : otherEvents).map((event) => [event.id, event]));
  const matches = own ? [...otherMatches, ...own.matches] : otherMatches;
  const played = contest.coveredSlots.flatMap((slot) => {
    const event = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
    return event === undefined ? [] : [{ slot, event }];
  });
  const weeksOfEvent = new Map<string, number>();
  for (const { event } of played) weeksOfEvent.set(event.id, (weeksOfEvent.get(event.id) ?? 0) + 1);
  const weeks: Omit<SurvivorSeasonWeek, 'weekNumber'>[] = played.map(({ slot, event }) => {
    // Every played event has a count here, so a round of its event is one of several weeks of it.
    const roundOfEvent = weeksOfEvent.get(event.id) !== 1;
    const eventGames = matches.filter((match) => match.sportEventId === event.id);
    const games = eventGames.filter((match) => match.slot.seasonSlotId === slot.seasonSlotId);
    const openingRound = openingRoundNumber(eventGames);
    // The slot playing the event's opening round. An event with no games yet opens with its first
    // covered slot, which then starts with the event.
    const opensEvent = eventGames.length === 0
      ? firstCoveredSlotOfEvent(contest, event.id) === slot.contestSeasonSlotId
      : games.some((match) => match.roundNumber === openingRound);
    const roundNumber = games.length === 0 ? 1 : Math.min(...games.map((match) => match.roundNumber));
    return {
      contestSeasonSlotId: slot.contestSeasonSlotId,
      event,
      entrySlotId: entrySlotOfEvent(contest, event.id),
      roundNumber,
      roundOfEvent,
      name: roundOfEvent ? slotLabel(slot) : event.name,
      // The slot playing the event's opening round starts with the event; any other slot (a later
      // round, or the first covered one after a play-in the contest leaves out) at its first game,
      // its games with no time yet waiting on theirs (#785, #2016).
      started: opensEvent
        ? hasSportEventStarted(event, now)
        : isSportEventStatusFinished(event.status)
          || games.some((match) => match.status !== MatchStatus.CANCELLED && hasRoundMatchStarted(match, event, openingRound, now)),
      cancelled: event.status === SportEventStatus.CANCELLED,
      games,
    };
  });
  return weeks.map((week, index) => ({ ...week, weekNumber: index + 1 }));
}

/** The entry's weeks as its run reads them, from its picks across the season. */
export function survivorWeeksOf(
  entry: Pick<ContestEntry, 'slots'>,
  weeks: readonly SurvivorSeasonWeek[],
  picks: ReadonlyMap<string, SurvivorSeasonPick>,
): SurvivorWeek[] {
  return weeks.map(({ contestSeasonSlotId, event, entrySlotId, started, cancelled, games }) => {
    const pick = picks.get(contestSeasonSlotId) ?? null;
    return {
      contestSeasonSlotId,
      sportEventId: event.id,
      started,
      cancelled,
      submitted: contestEntrySlotStatus(entry, entrySlotId) === ContestEntryStatus.SUBMITTED,
      games,
      pick,
      // A voided pick's team is not used up (#2016).
      pickedParticipantId: pick === null || pick.void !== null ? null : pick.participantId,
    };
  });
}

/** A survivor pick read across the season, with the participant it names. */
export type SurvivorSeasonPick = ContestEntrySeasonPrediction;

/**
 * Each entry's pick per week, by the week's covered slot: a survivor week holds one. A pick on a
 * game no week has is left out. A pick that stands wins over one voided in the same week (#2016):
 * an entry whose pick was voided before kickoff picks again.
 */
export function survivorPicksByEntry(
  predictions: readonly ContestEntrySeasonPrediction[],
  weeks: readonly SurvivorSeasonWeek[],
): Map<string, Map<string, SurvivorSeasonPick>> {
  const weekOfGame = new Map(weeks.flatMap((week) => week.games.map((game) => [game.id, week.contestSeasonSlotId] as const)));
  const byEntry = new Map<string, Map<string, SurvivorSeasonPick>>();
  for (const prediction of predictions) {
    const key = weekOfGame.get(prediction.sportEventRoundMatchId);
    if (key === undefined) continue;
    const picks = byEntry.get(prediction.contestEntryId) ?? new Map<string, SurvivorSeasonPick>();
    if (prediction.void !== null && picks.has(key)) continue;
    picks.set(key, prediction);
    byEntry.set(prediction.contestEntryId, picks);
  }
  return byEntry;
}

/**
 * The season so far: every entry that submitted a week, run through the weeks with the contest's
 * `lives` (`survivorLivesOf`, #1754) and ranked: entries still standing first, then more lives
 * left, then more weeks survived. Entries out have no life left, and the one out later survived
 * more weeks. Entries that tie share a place.
 */
export async function loadSurvivorSeason(
  deps: SurvivorStandingsReadDeps,
  contest: Pick<Contest, 'id' | 'sportEventIds' | 'contestType' | 'coveredSlots'>,
  now: Date,
  lives: number,
): Promise<SurvivorSeasonStandings> {
  const [weeks, entries] = await Promise.all([
    loadSurvivorWeeks(deps, contest, now),
    deps.entries.findByContestWithSquad(contest.id),
  ]);
  const counted = entries.filter(hasSubmittedAnySlot);
  const predictions = await deps.predictions.findByEntriesAndEvents(counted.map((entry) => entry.id), contest.sportEventIds);
  const picksByEntry = survivorPicksByEntry(predictions, weeks);

  const runs = counted.map((entry) => {
    const picks = picksByEntry.get(entry.id) ?? new Map<string, SurvivorSeasonPick>();
    const run = survivorRun(survivorWeeksOf(entry, weeks, picks), lives);
    return { entry, run, picks, alive: run.eliminatedAt === null };
  });
  const rankKey = (standing: { alive: boolean; run: SurvivorRun }) => `${standing.alive ? 1 : 0}:${standing.run.livesLeft}:${standing.run.weeksSurvived}`;
  const better = (left: (typeof runs)[number], right: (typeof runs)[number]) =>
    Number(right.alive) - Number(left.alive)
    || right.run.livesLeft - left.run.livesLeft
    || right.run.weeksSurvived - left.run.weeksSurvived;
  const ordered = [...runs].sort((left, right) =>
    better(left, right) || left.entry.entryNumber - right.entry.entryNumber || left.entry.name.localeCompare(right.entry.name));
  const sharing = new Map<string, number>();
  for (const standing of ordered) sharing.set(rankKey(standing), (sharing.get(rankKey(standing)) ?? 0) + 1);

  let position = 0;
  let previousKey: string | null = null;
  const ranked = ordered.map((standing, index) => {
    const key = rankKey(standing);
    if (key !== previousKey) position = index + 1;
    previousKey = key;
    const tied = (sharing.get(key) ?? 0) > 1;
    return { ...standing, position, displayPosition: tied ? `T${position}` : String(position) };
  });
  return { weeks, entries: ranked };
}
