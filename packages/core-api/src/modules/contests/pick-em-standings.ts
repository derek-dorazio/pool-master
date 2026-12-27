/**
 * A pick'em contest's week standings (#717): each entry that submitted the week, its picks scored
 * against the week's games and ranked, with the week's last game's total points as the
 * tiebreaker. One read for the live leaderboard and for settlement, so the two cannot drift
 * apart, as bracket-standings.ts is for brackets. The scoring rules are in game-picks.ts.
 */
import type { ContestEntryWithSquad, WeekPollReader } from '@poolmaster/shared/db';
import {
  ContestType,
  SeasonSlotStatus,
  isPickEmScoring,
  contestEntrySlotTiebreaker,
  tiebreakerActual,
  standingPicks,
  pollsBySeasonSlot,
  rankedSlate,
  type SeasonSlotPoll,
  type Contest,
  type ContestCoveredSlot,
  type ContestEntryRoundMatchPrediction,
  type ContestTiebreaker,
  type SportEvent,
  type SportEventRoundMatchResults,
} from '@poolmaster/shared/domain';
import { contestPickedGames } from '../selections/prediction-engines/registry';
import { rankPredictionStandings, type BracketScore } from '../scoring-families/head-to-head/bracket-picks';
import { gameTotalPoints, scoreGamePicks, slotTiebreakerGame, weeklyTeamPicks, type GamePickScoring, type TeamPick } from '../scoring-families/head-to-head/game-picks';
import type { BracketStandingsReadDeps } from './bracket-standings';

export type PickEmStandingsReadDeps = Pick<BracketStandingsReadDeps, 'configurations' | 'entries' | 'predictions' | 'matches'> & {
  /** A week's stored poll (#2165), which sets a ranked pick'em's slate; read only for a ranked pick'em. */
  polls: Pick<WeekPollReader, 'findForEvents'>;
};

export interface PickEmEntryStanding {
  entry: ContestEntryWithSquad;
  score: BracketScore;
  tiebreakerValue: number | null;
  position: number;
  displayPosition: string;
}

export interface PickEmWeekStandings {
  /** The covered slot the week is (#2016, 18.A0). */
  contestSeasonSlotId: string;
  sportEventId: string;
  /** The week's slot was cancelled: it counts for nothing (#743), so no entry scores and no game counts. */
  slotCancelled: boolean;
  /** The week's games that count, cancelled ones left out (all of them when the week was cancelled), and in a ranked pick'em only its slate's (#2165). */
  gameCount: number;
  /** The tiebreaker game's combined score once it is played: what the tiebreakers are measured against. */
  tiebreakerTotalPoints: number | null;
  /** The value the entries' tiebreaker guesses were ranked against, by the contest's tiebreaker kind; null with none (#3969). */
  tiebreakerActual: number | null;
  /** The games of the week's own slot, cancelled and left-out ones too: every pick a settle of the week saves or clears (#3969). */
  weekMatchIds: string[];
  /** The standing picks scored: what the entries' scores key their picks' outcomes by game (#3969). */
  picks: ContestEntryRoundMatchPrediction[];
  /** Ranked, best first. */
  entries: PickEmEntryStanding[];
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
  const configuration = await deps.configurations.findByContest(contestId);
  const rules = configuration?.rules;
  if (configuration === null || rules?.contestType !== ContestType.PICK_EM || !isPickEmScoring(configuration.scoring)) {
    throw new PickEmRulesMissingError(contestId);
  }
  const { pickBasis, pointsPerWin } = configuration.scoring.settings;
  return { mode: rules.mode, pickBasis, pointsPerWin, tiebreaker: configuration.tiebreaker, rankedTopN: rules.rankedTopN };
}

/** The week's games as they count (#743, #762): what both the week's standings and the season leaderboard read. */
export interface PickEmWeekGames {
  /** The week's slot was cancelled (18.A): it counts for nothing. */
  slotCancelled: boolean;
  /** Cancelled games left out; none when the week was cancelled; a ranked pick'em's slate only, none while its poll is awaited (#2165). */
  games: SportEventRoundMatchResults[];
  /** The tiebreaker game's combined score once it is played. */
  tiebreakerTotalPoints: number | null;
}

/**
 * The week's games out of its event's matches: the games the pick screen asks an entry to pick
 * (`contestPickedGames`) on the week's own slot (18.A0), so a cancelled game, a game of another
 * week of the event, and a game postponed or moved to another week (#2016) are none of the week's
 * games and score nothing; a cancelled week counts for nothing (#743).
 */
export function pickEmWeekGames(
  slot: Pick<ContestCoveredSlot, 'slotDefinitionId' | 'status'>,
  matches: readonly SportEventRoundMatchResults[],
  rankedTopN: number | null,
  polls: ReadonlyMap<string, SeasonSlotPoll>,
): PickEmWeekGames {
  const slotCancelled = slot.status === SeasonSlotStatus.CANCELLED;
  const weekGames = slotCancelled ? [] : contestPickedGames(ContestType.PICK_EM, matches, { slotDefinitionIds: [slot.slotDefinitionId] });
  // A ranked pick'em scores its slate only (#2165); the slot's tiebreaker game is every contest's, in the slate or not.
  return { slotCancelled, games: rankedSlate(weekGames, polls, rankedTopN).games, tiebreakerTotalPoints: gameTotalPoints(slotTiebreakerGame(weekGames)) };
}

/** The events' stored polls by Season slot, read only for a ranked pick'em (#2165). */
export async function loadPickEmPolls(
  deps: Pick<PickEmStandingsReadDeps, 'polls'>,
  scoring: Pick<PickEmScoring, 'rankedTopN'>,
  sportEventIds: readonly string[],
): Promise<ReadonlyMap<string, SeasonSlotPoll>> {
  return scoring.rankedTopN === null ? new Map() : pollsBySeasonSlot(await deps.polls.findForEvents(sportEventIds));
}

/**
 * The contest's entries that submitted the week, the covered slot `slot` (18.A0), scored against
 * its games and ranked. A caller that already read the week's event's matches, its entries'
 * picks, or a ranked pick'em's polls (#2165), passes them in, so they are not read again.
 */
export async function loadPickEmWeekStandings(
  deps: PickEmStandingsReadDeps,
  contest: Pick<Contest, 'id'>,
  slot: Pick<ContestCoveredSlot, 'contestSeasonSlotId' | 'seasonSlotId' | 'slotDefinitionId' | 'status'>,
  sportEvent: Pick<SportEvent, 'id'>,
  scoring: PickEmScoring,
  eventMatches?: readonly SportEventRoundMatchResults[],
  eventPredictions?: readonly ContestEntryRoundMatchPrediction[],
  eventPolls?: ReadonlyMap<string, SeasonSlotPoll>,
): Promise<PickEmWeekStandings> {
  const sportEventId = sportEvent.id;
  const entrySlotId = slot.contestSeasonSlotId;
  const [entries, matches, polls] = await Promise.all([
    deps.entries.findByContestWithSquad(contest.id, { submittedFor: entrySlotId }),
    eventMatches ?? deps.matches.findBySportEvent(sportEventId),
    eventPolls ?? loadPickEmPolls(deps, scoring, [sportEventId]),
  ]);
  const { slotCancelled, games, tiebreakerTotalPoints: tiebreakerTotal } = pickEmWeekGames(slot, matches, scoring.rankedTopN, polls);
  // The week's picks are those on its own slot's games; a voided pick counts for nothing (#2016).
  const weekMatchIds = new Set(matches.filter((match) => match.slot.seasonSlotId === slot.seasonSlotId).map((match) => match.id));
  const predictions = weeklyTeamPicks(standingPicks(eventPredictions ?? await deps.predictions.findByEntriesAndEvent(entries.map((entry) => entry.id), sportEventId))
    .filter((prediction) => weekMatchIds.has(prediction.sportEventRoundMatchId)));

  const picksByEntry = new Map<string, TeamPick<ContestEntryRoundMatchPrediction>[]>();
  for (const prediction of predictions) {
    const picks = picksByEntry.get(prediction.contestEntryId);
    if (picks) picks.push(prediction);
    else picksByEntry.set(prediction.contestEntryId, [prediction]);
  }

  const scored = entries.map((entry) => ({
    entry,
    score: scoreGamePicks(games, picksByEntry.get(entry.id) ?? [], scoring),
    tiebreakerValue: contestEntrySlotTiebreaker(entry, entrySlotId),
  }));
  // A pick'em week reads Games, not a field, so a winning score against par is not among its facts.
  const actual = tiebreakerActual(scoring.tiebreaker, { winningScoreToPar: null, tiebreakerGameTotalPoints: tiebreakerTotal });
  const ranked = rankPredictionStandings(
    scored.map((standing) => ({ ...standing, entryId: standing.entry.id, points: standing.score.points })),
    actual,
  );
  return {
    contestSeasonSlotId: entrySlotId,
    sportEventId,
    slotCancelled,
    gameCount: games.length,
    tiebreakerTotalPoints: tiebreakerTotal,
    tiebreakerActual: actual,
    weekMatchIds: [...weekMatchIds],
    picks: predictions,
    entries: ranked
      .map(({ entry, score, tiebreakerValue, position, displayPosition }) => ({ entry, score, tiebreakerValue, position, displayPosition }))
      .sort((left, right) => left.position - right.position || left.entry.entryNumber - right.entry.entryNumber || left.entry.name.localeCompare(right.entry.name)),
  };
}
