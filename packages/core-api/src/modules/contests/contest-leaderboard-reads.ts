/**
 * What the contest leaderboard and golf settlement both read, on ports (#247): the event's field,
 * the contest's counting and scoring configuration, and its active entries with their picks. One
 * set of reads for both, so the live leaderboard and the settled result cannot drift apart.
 */
import type {
  BracketTeam,
  ContestConfigurationRepository,
  ContestEntrySeasonTeamEventPick,
  FieldGameRepository,
  PickedFieldRow,
  ScoringFieldRow,
  RosterPickPool,
  SportEventParticipantView,
} from '@poolmaster/shared/db';
import { rosterPickPoolOf } from '@poolmaster/shared/db';
import { itemAt, ContestEntryStatus, PLAYER_PICK_CONTEST_TYPES, ScoringDefinition, contestEntrySlotStatus, eventPlaysField, contestEntrySlotTiebreaker, contestRoundCoverage, tiebreakerActual, winningScoreToPar, type Contest, type ContestEntry, type ContestRoundCoverage, type ContestScoringSettings, type ContestTiebreaker, type ScoreDirection, type SportEvent, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import type { LeaderboardFieldReads, PickedRowReads, SettlementFieldReads } from '../events/event-field-reader';
import type { EventGamesReads } from '../events/event-games-reader';
import {
  buildContestEntryStanding,
  rankContestEntryStandings,
  type ContestCountingRule,
  type ContestLeaderboardEntryInput,
  type ContestScoringConfigurationRow,
  type ParticipantScore,
} from './contest-leaderboard-calculator';
import { scoringFamilyForEvent, type FieldScoringEvent, type FieldScoringEventRead } from '../scoring-families';
import { knockoutSeeds } from '../scoring-families/head-to-head/score-team';
import type { ContestEntryStandingRow } from '../../mappers/contests.mapper';
import { weightedStatPoints } from '../player-scores/composite-score';
import type { CompositeTotalsReads } from '../player-scores/composite-totals-reader';
import type { RosterPicks } from '../contest-entry-picks/roster-picks';

export interface ContestLeaderboardReadDeps {
  eventField: SettlementFieldReads;
  /** The players' stored Game scores summed, which a composite total ranks by (#2030). */
  compositeTotals: CompositeTotalsReads;
  /** The rounds the feed called off, which stroke play scores for nobody (#3359). */
  fieldGames: Pick<FieldGameRepository, 'findFieldRounds'>;
  configurations: Pick<ContestConfigurationRepository, 'findBracketScoringByContest' | 'findBracketScoringByContests' | 'findEntryLimitByContest' | 'findEntryLimitsByContests' | 'findRosterScoringByContest' | 'findRosterScoringByContests' | 'findRulesByContest' | 'findRulesByContests' | 'findScoringSetupByContest' | 'findScoringSetupByContests' | 'findTiebreakerByContest' | 'findTiebreakersByContests'>;
  picks: Pick<RosterPicks, 'findByEntriesAndEvents'>;
}

/** What `loadScoredMatches` reads through: one event's matches, with who won each and no score (#4052). */
export interface ScoredMatchesReadDeps {
  eventGames: Pick<EventGamesReads, 'eventShapes'>;
}

/**
 * The rows a roster contest's picks are scored from in one event: its field, or the event's player
 * rows for a contest picking players (#2030), which the field leaves out. For settlement, and for a
 * leaderboard's events that are scored and not shown.
 *
 * Don't use for: the event a leaderboard shows (use `loadLeaderboardField`), or a bracket contest's
 * teams (`loadBracketStandings` reads its own).
 */
export async function loadScoringField(
  deps: { eventField: Pick<SettlementFieldReads, 'scoringField' | 'scoringPlayers'> },
  contest: Pick<Contest, 'contestType'>,
  sportEventId: string,
): Promise<ScoringFieldRow[]> {
  return PLAYER_PICK_CONTEST_TYPES.includes(contest.contestType)
    ? deps.eventField.scoringPlayers(sportEventId)
    : deps.eventField.scoringField(sportEventId);
}

/**
 * The whole rows of the event a roster contest's leaderboard shows: its field, or, for a contest
 * picking players, the event's player rows (#2030), valued in the player set of the first covered
 * slot of the event holding one, so the lineup size counts that set's tiers.
 *
 * Don't use for: settling, or an event scored and not shown (use `loadScoringField`).
 */
export async function loadLeaderboardField(
  deps: { eventField: Pick<LeaderboardFieldReads, 'leaderboardField' | 'leaderboardPlayers'> },
  contest: Pick<Contest, 'contestType' | 'coveredSlots'>,
  sportEventId: string,
): Promise<SportEventParticipantView[]> {
  return PLAYER_PICK_CONTEST_TYPES.includes(contest.contestType)
    ? deps.eventField.leaderboardPlayers(sportEventId, contest.coveredSlots.filter((slot) => slot.sportEventId === sportEventId).map((slot) => slot.seasonSlotId))
    : deps.eventField.leaderboardField(sportEventId);
}

/**
 * The event's head-to-head matches, as a contest scoring its field reads them: a win scores by its
 * round, so who won is enough and no score is read (#4052). Read once for the event, and none
 * where nothing scores from them (`scoresFromMatches`, or a composite total, which sums the
 * players' stored Game scores). For the leaderboard and settlement, each once per event it scores.
 *
 * Don't use for: a bracket's or a pick'em's games (`loadBracketStandings` and the pick'em standings
 * read their own), or a game's score, which these matches never carry.
 */
export async function loadScoredMatches(
  deps: ScoredMatchesReadDeps,
  event: Pick<SportEvent, 'id'> & FieldScoringEventRead,
  scoring: Pick<ContestScoringSettings, 'scoringDefinition'>,
): Promise<SportEventRoundMatchStructure[]> {
  const scoresFromMatches = scoring.scoringDefinition !== ScoringDefinition.COMPOSITE_TOTAL && scoringFamilyForEvent(event).scoresFromMatches;
  return scoresFromMatches ? deps.eventGames.eventShapes([event.id]) : [];
}

/**
 * Each field row's score under one contest's scoring definition and settings, from the scoring
 * family of the event's sport (#606). Per contest, because settings such as a points table
 * belong to the contest. A row the family cannot score yet is unscored.
 */
export function toParticipantScores(
  field: readonly ScoringFieldRow[],
  event: FieldScoringEvent,
  scoring: ContestScoringSettings,
  coverage: ContestRoundCoverage,
): ParticipantScore[] {
  return scoringFamilyForEvent(event).scoreField(field, event, scoring, coverage);
}

/**
 * Each row's score in one contest (#606, #2030): a composite total is the player's stored Game
 * scores under the contest's profile, summed over the Games it covers (one read, however many
 * players), and a player no covered Game has scored yet is unscored; any other definition is the
 * event's scoring family's (`toParticipantScores`). The live leaderboard and settlement both score
 * here, so they cannot drift apart. `matches` are the event's, from `loadScoredMatches`.
 */
export async function scoreContestField(
  deps: Pick<ContestLeaderboardReadDeps, 'compositeTotals' | 'fieldGames'>,
  input: { contestId: string; sportEventId: string; field: readonly ScoringFieldRow[]; matches: readonly SportEventRoundMatchStructure[]; event: FieldScoringEventRead; scoring: ContestScoringSettings; coverage: ContestRoundCoverage },
): Promise<ParticipantScore[]> {
  const { field, scoring, coverage } = input;
  return scoring.scoringDefinition === ScoringDefinition.COMPOSITE_TOTAL
    ? compositeScores(deps, input, field)
    : toParticipantScores(field, await scoringEventOf(deps, input), scoring, coverage);
}

/**
 * How the named picks of a settled slot's event scored (#4096), beside the scores its settlement
 * saved: the picks' own rows and result lines, asked of the events owner by row id, read through the
 * same scoring family as the live board. A score is never worked out: each one here is null, for the
 * saved value to fill (`settledContestEntryStandings`).
 *
 * Don't use for: a slot still in play, whose board scores its whole field (`scoreContestField`).
 */
export async function pickedRowScores(
  deps: Pick<ContestLeaderboardReadDeps, 'compositeTotals' | 'fieldGames'> & { eventField: Pick<PickedRowReads, 'highestStartedRound'> },
  input: Omit<Parameters<typeof scoreContestField>[1], 'field'> & { rows: readonly PickedFieldRow[]; teams: readonly BracketTeam[] },
): Promise<ParticipantScore[]> {
  const { rows, teams, sportEventId, event, scoring, coverage } = input;
  if (rows.length === 0) return [];
  if (scoring.scoringDefinition === ScoringDefinition.COMPOSITE_TOTAL) {
    return (await compositeScores(deps, input, rows)).map((score) => ({ ...score, score: null }));
  }
  const [scoringEvent, highestStartedRound] = await Promise.all([
    scoringEventOf(deps, input),
    // Only a field event has rounds a competitor may have missed.
    eventPlaysField(event) ? deps.eventField.highestStartedRound(sportEventId) : 0,
  ]);
  const details = scoringFamilyForEvent(event).detailOfRows(rows, { highestStartedRound, seedById: knockoutSeeds(teams) }, scoringEvent, scoring, coverage);
  return rows.map((row, index) => ({
    sportEventParticipantId: row.entry.id,
    name: row.participant.name,
    score: null,
    detail: itemAt(details, index, 'score detail'),
    asOf: row.standing?.asOf ?? null,
  }));
}

/** The event as its scoring family reads it: with its rounds (#3523) and which the feed called off (#3359), read for scoring alone, and its matches. */
async function scoringEventOf(
  deps: Pick<ContestLeaderboardReadDeps, 'fieldGames'>,
  { sportEventId, event, matches }: { sportEventId: string; event: FieldScoringEventRead; matches: readonly SportEventRoundMatchStructure[] },
): Promise<FieldScoringEvent> {
  // Only for an event whose slots play FIELD, as the field read decides it (#2227): a head-to-head event has none.
  const rounds = eventPlaysField(event)
    ? (await deps.fieldGames.findFieldRounds([sportEventId])).map(({ roundNumber, calledOff }) => ({ roundNumber, calledOff }))
    : [];
  return { ...event, rounds, matches };
}

/** Each named row's composite total (#2030) and stat line, from its stored Game scores alone. */
async function compositeScores(
  deps: Pick<ContestLeaderboardReadDeps, 'compositeTotals'>,
  { contestId, sportEventId }: { contestId: string; sportEventId: string },
  field: readonly Pick<ScoringFieldRow, 'entry' | 'participant'>[],
): Promise<ParticipantScore[]> {
  const totals = new Map((await deps.compositeTotals.findCompositeTotals({
    contestId,
    sportEventId,
    participantIds: field.map((row) => row.participant.id),
  })).map((total) => [total.participantId, total]));
  return field.map((row) => {
    const total = totals.get(row.participant.id);
    return {
      sportEventParticipantId: row.entry.id,
      name: row.participant.name,
      score: total?.total ?? null,
      detail: { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, gameCount: total?.gameCount ?? 0, stats: (total?.stats ?? []).map(({ weight, value }) => ({ stat: weight.stat, value, points: weightedStatPoints(weight, value) })) },
      asOf: total?.asOf ?? null,
    };
  });
}

/**
 * One event's ranked standings for one contest (#1435): its submitted entries scored by their
 * picks against the field. A field contest covers one event (#2014), so no entry misses one.
 * The live leaderboard and settlement both rank an event here and nowhere else, so the last board
 * a member sees before the event ends is the result its settlement freezes.
 */
export function rankContestEvent(input: {
  field: readonly ScoringFieldRow[];
  /** Each row's score in the contest, from `scoreContestField`. */
  scores: ParticipantScore[];
  countingRule: ContestCountingRule;
  direction: ScoreDirection;
  submitted: readonly ContestLeaderboardEntryInput[];
  /** The contest's tiebreaker (#368): entries tied on score are ordered by the closest guess. */
  tiebreaker: ContestTiebreaker | null;
}): { rows: ContestEntryStandingRow[]; scores: ParticipantScore[]; tiebreakerActual: number | null } {
  const { field, scores, countingRule, direction, submitted, tiebreaker } = input;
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
 * A roster contest's counting and scoring configuration, or null when it has none, for its board
 * and its settlement. Its scoring is read with the configuration, typed by its definition (#2018).
 * Don't use for: a bracket's or a pick'em's scoring (`loadBracketStandings`, `loadPickEmScoring`),
 * or the format of a settled contest's totals (`readFinalStandings`).
 */
export async function loadContestScoringConfiguration(
  deps: Pick<ContestLeaderboardReadDeps, 'configurations'>,
  contest: Pick<Contest, 'id' | 'coveredSlotDefinitionIds'>,
): Promise<ContestScoringConfigurationRow | null> {
  const configuration = await deps.configurations.findRosterScoringByContest(contest.id);
  if (!configuration) {
    return null;
  }
  return {
    rules: configuration.rules,
    coverage: contestRoundCoverage(contest),
    tiebreaker: configuration.tiebreaker,
    scoring: configuration.scoring,
    rosterPickPool: rosterPickPoolOf(configuration.coverageMode),
  };
}

/** An entry as an event ranks it, with the entry the caller read, whose team's name a board shows. */
export type LeaderboardEntryOf<Entry extends ContestEntry> = ContestLeaderboardEntryInput & { contestEntry: Entry };

/** A contest entry as an event ranks it: its name and number, its guess, and its picks in one event. */
export function toLeaderboardEntryInput<Entry extends ContestEntry>(
  entry: Entry,
  picks: ContestLeaderboardEntryInput['picks'],
  entrySlotId: string | null,
): LeaderboardEntryOf<Entry> {
  return {
    id: entry.id,
    entryNumber: entry.entryNumber,
    name: entry.name,
    squadId: entry.squadId,
    tiebreakerValue: contestEntrySlotTiebreaker(entry, entrySlotId),
    picks,
    contestEntry: entry,
  };
}

/** Each entry's picks in one event, by entry id, in pick order. */
export type EntryEventPicks = Map<string, ContestLeaderboardEntryInput['picks']>;

/**
 * The entries' picks in the events asked for: the picks of field rows, which are what an event
 * scores, and beside them the Season teams a whole-Season entry holds that have no row in an
 * event's field (#2971), which score nothing there and are only shown.
 */
export interface EventPicks {
  /** Each event's field-row picks, by event then entry. */
  inField: Map<string, EntryEventPicks>;
  /** Each event's Season-team picks with no row in its field, by event then entry. */
  outsideField: Map<string, Map<string, ContestEntrySeasonTeamEventPick[]>>;
}

/**
 * The entries' picks in each of the events asked for, by event, in one read however many events
 * (#1162): an event not asked for loads none. `pool` is the contest's (`rosterPickPool`).
 */
export async function loadEventPicks(
  deps: Pick<ContestLeaderboardReadDeps, 'picks'>,
  entryIds: readonly string[],
  sportEventIds: readonly string[],
  pool: RosterPickPool,
): Promise<EventPicks> {
  const byEvent = new Map<string, EntryEventPicks>(sportEventIds.map((sportEventId) => [sportEventId, new Map()]));
  const outsideField: EventPicks['outsideField'] = new Map();
  for (const pick of await deps.picks.findByEntriesAndEvents(entryIds, sportEventIds, pool)) {
    if (pick.sportEventParticipantId === null) {
      const ofEvent = outsideField.get(pick.sportEventId) ?? new Map<string, ContestEntrySeasonTeamEventPick[]>();
      ofEvent.set(pick.entryId, [...(ofEvent.get(pick.entryId) ?? []), pick]);
      outsideField.set(pick.sportEventId, ofEvent);
      continue;
    }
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
  return { inField: byEvent, outsideField };
}

/** Of the contest's entries, those that SUBMITTED the event (on its entry slot, #2016), in the order given, each with its picks there. */
export function submittedLeaderboardEntries<Entry extends ContestEntry>(
  entries: readonly Entry[],
  event: { sportEventId: string; entrySlotId: string | null },
  picks: ReadonlyMap<string, EntryEventPicks>,
): LeaderboardEntryOf<Entry>[] {
  const eventPicks = picks.get(event.sportEventId);
  return entries
    .filter((entry) => contestEntrySlotStatus(entry, event.entrySlotId) === ContestEntryStatus.SUBMITTED)
    .map((entry) => toLeaderboardEntryInput(entry, eventPicks?.get(entry.id) ?? [], event.entrySlotId));
}
