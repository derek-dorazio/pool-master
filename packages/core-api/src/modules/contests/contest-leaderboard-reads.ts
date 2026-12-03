/**
 * What the contest leaderboard and golf settlement both read, on ports (#247): the event's field,
 * the contest's counting and scoring configuration, and its active entries with their picks. One
 * set of reads for both, so the live leaderboard and the settled result cannot drift apart.
 */
import type {
  ContestConfigurationRepository,
  ContestEntryPickRepository,
  ContestEntryRepository,
  ContestEntryWithSquad,
  ParticipantContestScoringRuleRepository,
} from '@poolmaster/shared/db';
import { ContestEntryStatus, contestEntrySlotStatus, contestEntrySlotTiebreaker, contestRoundCoverage, entryOnlySlotOf, tiebreakerActual, winningScoreToPar, type Contest, type ContestRoundCoverage, type ContestScoringSettings, type ContestTiebreaker, type ScoreDirection } from '@poolmaster/shared/domain';
import type {
  SportEventParticipantService,
  SportEventParticipantView,
} from '../events/sport-event-participant-service';
import {
  buildContestEntryStanding,
  rankContestEntryStandings,
  type ContestCountingRule,
  type ContestLeaderboardEntryInput,
  type ContestScoringConfigurationRow,
  type ParticipantScore,
} from './contest-leaderboard-calculator';
import { scoringFamilyForEvent, type FieldScoringEvent } from '../scoring-families';
import type { ContestEntryStandingRow } from '../../mappers/contests.mapper';

export interface ContestLeaderboardReadDeps {
  eventParticipants: Pick<SportEventParticipantService, 'listEventParticipants'>;
  configurations: ContestConfigurationRepository;
  scoringRules: ParticipantContestScoringRuleRepository;
  entries: ContestEntryRepository;
  picks: ContestEntryPickRepository;
}

/** The event's field, in seed order, as the event publishes it. */
export async function loadEventField(
  deps: Pick<ContestLeaderboardReadDeps, 'eventParticipants'>,
  sportEventId: string,
): Promise<SportEventParticipantView[]> {
  return deps.eventParticipants.listEventParticipants(sportEventId);
}

/**
 * Each field row's score under one contest's scoring definition and settings, from the scoring
 * family of the event's sport (#606). Per contest, because settings such as a points table
 * belong to the contest. A row the family cannot score yet is unscored.
 */
export function toParticipantScores(
  field: readonly SportEventParticipantView[],
  event: FieldScoringEvent,
  scoring: ContestScoringSettings,
  coverage: ContestRoundCoverage,
): ParticipantScore[] {
  return scoringFamilyForEvent(event).scoreField(field, event, scoring, coverage);
}

/**
 * One event's ranked standings for one contest (#1435): its submitted entries scored by their
 * picks against the field. A field contest covers one event (#2014), so no entry misses one.
 * The live leaderboard and settlement both rank an event here and nowhere else, so the last board
 * a member sees before the event ends is the result its settlement freezes.
 */
export function rankContestEvent(input: {
  field: readonly SportEventParticipantView[];
  event: FieldScoringEvent;
  scoring: ContestScoringSettings;
  /** The rounds the contest covers (#2014): only their results score. */
  coverage: ContestRoundCoverage;
  countingRule: ContestCountingRule;
  direction: ScoreDirection;
  submitted: readonly ContestLeaderboardEntryInput[];
  /** The contest's tiebreaker (#368): entries tied on score are ordered by the closest guess. */
  tiebreaker: ContestTiebreaker | null;
}): { rows: ContestEntryStandingRow[]; scores: ParticipantScore[]; tiebreakerActual: number | null } {
  const { field, event, scoring, coverage, countingRule, direction, submitted, tiebreaker } = input;
  const scores = toParticipantScores(field, event, scoring, coverage);
  const scoreById = new Map(scores.map((score) => [score.sportEventParticipantId, score]));
  // A field contest reads no Game, so a game's total points is not among its facts.
  const actual = tiebreakerActual(tiebreaker, { winningScoreToPar: winningScoreToPar(field.map((row) => row.standing)), tiebreakerGameTotalPoints: null });
  const rows = rankContestEntryStandings(
    submitted.map((entry) => buildContestEntryStanding(entry, scoreById, countingRule, direction)),
    direction,
    actual,
  );
  return { rows, scores, tiebreakerActual: actual };
}

/**
 * The contest's counting and scoring configuration, or null when it has none. Each scoring
 * rule arrives read through its definition's settings schema; `resolveContestScoringDefinition`
 * refuses one that failed it.
 */
export async function loadContestScoringConfiguration(
  deps: Pick<ContestLeaderboardReadDeps, 'configurations' | 'scoringRules'>,
  contest: Pick<Contest, 'id' | 'coveredSlotDefinitionIds'>,
): Promise<ContestScoringConfigurationRow | null> {
  const configuration = await deps.configurations.findByContest(contest.id);
  if (!configuration) {
    return null;
  }
  const rules = await deps.scoringRules.findByContestConfiguration(configuration.id);
  return {
    configJson: configuration.configJson ?? null,
    coverage: contestRoundCoverage(contest),
    tiebreaker: configuration.tiebreaker,
    participantScoringRules: rules.map((rule) => ({
      sortOrder: rule.sortOrder,
      scoring: rule.scoring,
      active: rule.active,
    })),
  };
}

/** A contest entry as the leaderboard reads it: its name, its squad, and its picks in one event. */
export function toLeaderboardEntryInput(
  entry: ContestEntryWithSquad,
  picks: ContestLeaderboardEntryInput['picks'],
  entrySlotId: string | null,
): ContestLeaderboardEntryInput {
  return {
    id: entry.id,
    entryNumber: entry.entryNumber,
    name: entry.name,
    squadId: entry.squadId,
    squad: { name: entry.squadName },
    tiebreakerValue: contestEntrySlotTiebreaker(entry, entrySlotId),
    picks,
  };
}

/**
 * The contest's entries that SUBMITTED one event, in entry order, each with its picks in that
 * event, in pick order (#713, #1162).
 */
export async function loadContestLeaderboardEntries(
  deps: Pick<ContestLeaderboardReadDeps, 'entries' | 'picks'>,
  contest: Pick<Contest, 'id' | 'contestType' | 'coveredSlots'>,
  sportEventId: string,
): Promise<ContestLeaderboardEntryInput[]> {
  const entrySlotId = entryOnlySlotOf(contest);
  if (entrySlotId === null) return [];
  const entries = await deps.entries.findByContestWithSquad(contest.id, { submittedFor: entrySlotId });
  const picks = await loadEventPicks(deps, entries.map((entry) => entry.id), [sportEventId]);
  return submittedLeaderboardEntries(entries, { sportEventId, entrySlotId }, picks);
}

/** Each entry's picks in one event, by entry id, in pick order. */
export type EntryEventPicks = Map<string, ContestLeaderboardEntryInput['picks']>;

/**
 * The entries' picks in each of the events asked for, by event, in one read however many events
 * (#1162): an event not asked for loads none.
 */
export async function loadEventPicks(
  deps: Pick<ContestLeaderboardReadDeps, 'picks'>,
  entryIds: readonly string[],
  sportEventIds: readonly string[],
): Promise<Map<string, EntryEventPicks>> {
  const byEvent = new Map<string, EntryEventPicks>(sportEventIds.map((sportEventId) => [sportEventId, new Map()]));
  for (const pick of await deps.picks.findByEntriesAndEvents(entryIds, sportEventIds)) {
    const byEntry = byEvent.get(pick.sportEventId);
    if (!byEntry) continue;
    const list = byEntry.get(pick.entryId) ?? [];
    list.push({
      id: pick.id,
      sportEventParticipantId: pick.sportEventParticipantId,
      pickedAt: pick.pickedAt,
    });
    byEntry.set(pick.entryId, list);
  }
  return byEvent;
}

/** Of the contest's entries, those that SUBMITTED the event (on its entry slot, #2016), in the order given, each with its picks there. */
export function submittedLeaderboardEntries(
  entries: readonly ContestEntryWithSquad[],
  event: { sportEventId: string; entrySlotId: string | null },
  picks: ReadonlyMap<string, EntryEventPicks>,
): ContestLeaderboardEntryInput[] {
  const eventPicks = picks.get(event.sportEventId);
  return entries
    .filter((entry) => contestEntrySlotStatus(entry, event.entrySlotId) === ContestEntryStatus.SUBMITTED)
    .map((entry) => toLeaderboardEntryInput(entry, eventPicks?.get(entry.id) ?? [], event.entrySlotId));
}
