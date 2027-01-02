/**
 * A pick'em contest's week standings (#717): each entry that submitted the week, its picks scored
 * against the week's games and ranked, with the week's last game's total points as the
 * tiebreaker. One read for the live leaderboard and for settlement, so the two cannot drift
 * apart, as bracket-standings.ts is for brackets. A settled week is never ranked here for a board,
 * which reads what its settle saved (#4052). The scoring rules are in game-picks.ts.
 */
import type { ContestConfigurationRepository, ContestEntrySeasonPrediction, WeekPollReader } from '@poolmaster/shared/db';
import {
  type ContestEntry,
  ContestType,
  MatchStatus,
  isPickEmScoring,
  isEntrySubmittedOn,
  contestEntrySlotTiebreaker,
  tiebreakerActual,
  tiebreakerTotalOf,
  standingPicks,
  pollsBySeasonSlot,
  rankedSlate,
  type SeasonSlotPoll,
  type ContestCoveredSlot,
  type ContestTiebreaker,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchSchedule,
  type ContestTypeDefinition,
} from '@poolmaster/shared/domain';
import { contestPickedGames } from '../selections/prediction-engines/registry';
import { rankPredictionStandings, type BracketScore } from '../scoring-families/head-to-head/bracket-picks';
import { scoreGamePicks, slotTiebreakerGame, weeklySeasonTeamPicks, type GamePickScoring, type TeamPick } from '../scoring-families/head-to-head/game-picks';
import type { LeaderboardResultsReads } from '../events/game-results-reader';
import type { GamePicks } from '../contest-entry-picks/game-picks';

export interface PickEmStandingsReadDeps {
  configurations: Pick<ContestConfigurationRepository, 'findScoringSetupByContest'>;
  gamePicks: Pick<GamePicks, 'findInSeasonSlots'>;
  /** The games of the one week being ranked, with their results. */
  gameResults: Pick<LeaderboardResultsReads, 'slotResults'>;
  /** A week's stored poll (#2165), which sets a ranked pick'em's slate; read only for a ranked pick'em. */
  polls: Pick<WeekPollReader, 'findForEvents'>;
}

export interface PickEmEntryStanding<Entry extends ContestEntry> {
  entry: Entry;
  score: BracketScore;
  tiebreakerValue: number | null;
  position: number;
  displayPosition: string;
}

export interface PickEmWeekStandings<Entry extends ContestEntry> {
  /** The covered slot the week is (#2016, 18.A0). */
  contestSeasonSlotId: string;
  sportEventId: string;
  /** The week's games that count, cancelled ones left out, and in a ranked pick'em only its slate's (#2165). */
  gameCount: number;
  /** Whether one of the games that count is being played now: only then can a pick be winning (#4097). */
  gameInPlay: boolean;
  /** The value the entries' tiebreaker guesses were ranked against, by the contest's tiebreaker kind; null with none (#3969). */
  tiebreakerActual: number | null;
  /** The games of the week's own slot with their results, cancelled and left-out ones too: what a live board shows, and whose every pick a settle of the week saves or clears (#3969). */
  weekMatches: SportEventRoundMatchResults[];
  /** The standing picks scored: what the entries' scores key their picks' outcomes by game (#3969). */
  picks: Array<TeamPick<ContestEntrySeasonPrediction> & { participantId: string }>;
  /** Ranked, best first. */
  entries: PickEmEntryStanding<Entry>[];
}

/** A pick'em contest whose stored rules are not pick'em rules: contest setup never writes one. */
export class PickEmRulesMissingError extends Error {
  constructor(readonly contestId: string) {
    super(`Contest ${contestId} carries no pick'em rules`);
    this.name = 'PickEmRulesMissingError';
  }
}

/** How a pick'em contest scores and ranks a week: its picks' scoring, and its tiebreaker (#368). */
export interface PickEmScoring extends GamePickScoring {
  tiebreaker: ContestTiebreaker | null;
  /** A ranked pick'em's top N (#2165): only its slate's games count; null counts every game. */
  rankedTopN: number | null;
}

/**
 * How the contest scores its picks: its mode, from its stored rules; whether against the spread
 * (#720) and what a correct pick is worth, from its scoring settings (#2018); and its tiebreaker,
 * which orders entries tied on a week's points (#368).
 */
export async function loadPickEmScoring(
  deps: Pick<PickEmStandingsReadDeps, 'configurations'>,
  contestId: string,
): Promise<PickEmScoring> {
  const configuration = await deps.configurations.findScoringSetupByContest(contestId);
  const rules = configuration?.rules;
  if (configuration === null || rules?.contestType !== ContestType.PICK_EM || !isPickEmScoring(configuration.scoring)) {
    throw new PickEmRulesMissingError(contestId);
  }
  const { pickBasis, pointsPerWin } = configuration.scoring.settings;
  return { mode: rules.mode, pickBasis, pointsPerWin, tiebreaker: configuration.tiebreaker, rankedTopN: rules.rankedTopN };
}

/** The week's games as they count (#743, #762): what both the week's standings and the season leaderboard read. */
export interface PickEmWeekGames<Match extends SportEventRoundMatchSchedule = SportEventRoundMatchSchedule> {
  /** Cancelled games left out; a ranked pick'em's slate only, none while its poll is awaited (#2165). */
  games: Match[];
  /** The game the slot names as its tiebreaker, in a ranked slate or not; null while it names none. */
  tiebreakerGame: Match | null;
}

/**
 * The week's games out of its event's matches: the games the pick screen asks an entry to pick
 * (`contestPickedGames`) on the week's own slot (18.A0), so a cancelled game, a game of another
 * week of the event, and a game postponed or moved to another week (#2016) are none of the week's
 * games and score nothing. A cancelled week counts for nothing (#743): neither caller ranks one.
 */
function pickEmWeekGames<Match extends SportEventRoundMatchSchedule>(
  typeDefinition: Pick<ContestTypeDefinition, 'voidsPicksOfUnplayedGames'>,
  slot: Pick<ContestCoveredSlot, 'slotDefinitionId'>,
  matches: readonly Match[],
  rankedTopN: number | null,
  polls: ReadonlyMap<string, SeasonSlotPoll>,
): PickEmWeekGames<Match> {
  const weekGames = contestPickedGames(typeDefinition, matches, { slotDefinitionIds: [slot.slotDefinitionId] });
  // A ranked pick'em scores its slate only (#2165); the slot's tiebreaker game is every contest's, in the slate or not.
  return { games: rankedSlate(weekGames, polls, rankedTopN).games, tiebreakerGame: slotTiebreakerGame(weekGames) };
}

/** The events' stored polls by Season slot, read only for a ranked pick'em (#2165). */
export async function loadPickEmPolls(
  deps: Pick<PickEmStandingsReadDeps, 'polls'>,
  scoring: Pick<PickEmScoring, 'rankedTopN'>,
  sportEventIds: readonly string[],
): Promise<ReadonlyMap<string, SeasonSlotPoll>> {
  return scoring.rankedTopN === null || sportEventIds.length === 0 ? new Map() : pollsBySeasonSlot(await deps.polls.findForEvents(sportEventIds));
}

/** One week to rank: its covered slot, the event playing it, and what the caller already holds of its contest. */
export interface PickEmWeekToRank<Entry extends ContestEntry> {
  /** What its contest's type is, which says whether a game out of its slot is a game of the week. */
  typeDefinition: Pick<ContestTypeDefinition, 'voidsPicksOfUnplayedGames'>;
  slot: Pick<ContestCoveredSlot, 'contestSeasonSlotId' | 'seasonSlotId' | 'slotDefinitionId'>;
  sportEventId: string;
  scoring: PickEmScoring;
  /** The contest's entries; those that submitted the week are ranked. */
  entries: readonly Entry[];
  /** The stored polls of the events the caller ranks (`loadPickEmPolls`). */
  polls: ReadonlyMap<string, SeasonSlotPoll>;
}

/**
 * The entries that submitted one week, the covered slot `slot` (18.A0), scored against its games
 * and ranked: reads that slot's results and the picks on it. For the board's weeks being played,
 * and for settling a week.
 *
 * Don't use for: a settled week on a board (its slot standings and its picks' saved results), or a
 * week not started.
 */
export async function loadPickEmWeekStandings<Entry extends ContestEntry>(
  deps: Pick<PickEmStandingsReadDeps, 'gameResults' | 'gamePicks'>,
  { typeDefinition, slot, sportEventId, scoring, entries: contestEntries, polls }: PickEmWeekToRank<Entry>,
): Promise<PickEmWeekStandings<Entry>> {
  const entrySlotId = slot.contestSeasonSlotId;
  const entries = contestEntries.filter((entry) => isEntrySubmittedOn(entry, entrySlotId));
  const [matches, slotPicks] = await Promise.all([
    deps.gameResults.slotResults(sportEventId, slot.seasonSlotId),
    deps.gamePicks.findInSeasonSlots(entries.map((entry) => entry.id), [slot.seasonSlotId]),
  ]);
  const { games, tiebreakerGame } = pickEmWeekGames(typeDefinition, slot, matches, scoring.rankedTopN, polls);
  // A voided pick counts for nothing (#2016).
  const predictions = weeklySeasonTeamPicks(standingPicks(slotPicks));

  const picksByEntry = new Map<string, typeof predictions>();
  for (const prediction of predictions) {
    const picks = picksByEntry.get(prediction.contestEntryId);
    if (picks) picks.push(prediction);
    else picksByEntry.set(prediction.contestEntryId, [prediction]);
  }

  const results = new Map(matches.map((match) => [match.id, match]));
  const scored = entries.map((entry) => ({
    entry,
    score: scoreGamePicks(games, picksByEntry.get(entry.id) ?? [], scoring, results),
    tiebreakerValue: contestEntrySlotTiebreaker(entry, entrySlotId),
  }));
  // A pick'em week reads Games, not a field, so a winning score against par is not among its facts.
  const actual = tiebreakerActual(scoring.tiebreaker, { winningScoreToPar: null, tiebreakerGameTotalPoints: tiebreakerGame === null ? null : tiebreakerTotalOf(tiebreakerGame) });
  const ranked = rankPredictionStandings(
    scored.map((standing) => ({ ...standing, entryId: standing.entry.id, points: standing.score.points })),
    actual,
  );
  return {
    contestSeasonSlotId: entrySlotId,
    sportEventId,
    gameCount: games.length,
    gameInPlay: games.some((game) => game.status === MatchStatus.IN_PROGRESS),
    tiebreakerActual: actual,
    weekMatches: matches,
    picks: predictions,
    entries: ranked
      .map(({ entry, score, tiebreakerValue, position, displayPosition }) => ({ entry, score, tiebreakerValue, position, displayPosition }))
      .sort((left, right) => left.position - right.position || left.entry.entryNumber - right.entry.entryNumber || left.entry.name.localeCompare(right.entry.name)),
  };
}
