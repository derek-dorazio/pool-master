/**
 * A pick'em contest's week standings (#717): each entry that submitted the week, its picks scored
 * against the week's games and ranked, with the week's last game's total points as the
 * tiebreaker. One read for the live leaderboard and for settlement, so the two cannot drift
 * apart, as bracket-standings.ts is for brackets. The scoring rules are in game-picks.ts.
 */
import type { ContestEntryWithSquad } from '@poolmaster/shared/db';
import {
  ContestType,
  SportEventStatus,
  contestEntrySlotTiebreaker,
  contestRoundCoverage,
  entrySlotOfEvent,
  standingPicks,
  type Contest,
  type ContestEntryRoundMatchPrediction,
  type SportEvent,
  type SportEventRoundMatch,
} from '@poolmaster/shared/domain';
import { contestPickedGames } from '../selections/prediction-engines/registry';
import { rankPredictionStandings, type BracketScore } from '../scoring-families/head-to-head/bracket-picks';
import { gameTotalPoints, scoreGamePicks, slotTiebreakerGame, type GamePickScoring } from '../scoring-families/head-to-head/game-picks';
import type { BracketStandingsReadDeps } from './bracket-standings';

export type PickEmStandingsReadDeps = Pick<BracketStandingsReadDeps, 'configurations' | 'entries' | 'predictions' | 'matches'>;

export interface PickEmEntryStanding {
  entry: ContestEntryWithSquad;
  score: BracketScore;
  tiebreakerValue: number | null;
  position: number;
  displayPosition: string;
}

export interface PickEmWeekStandings {
  sportEventId: string;
  /** The week was cancelled: it counts for nothing (#743), so no entry scores and no game counts. */
  eventCancelled: boolean;
  /** The week's games, cancelled ones left out (all of them when the week was cancelled). */
  gameCount: number;
  /** The tiebreaker game's combined score once it is played: what the tiebreakers are measured against. */
  tiebreakerTotalPoints: number | null;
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

/** How the contest scores its picks, read from its stored rules: its mode, and whether against the spread (#720). */
export async function loadPickEmScoring(
  deps: Pick<PickEmStandingsReadDeps, 'configurations'>,
  contestId: string,
): Promise<GamePickScoring> {
  const rules = (await deps.configurations.findByContest(contestId))?.configJson;
  if (rules?.contestType !== ContestType.PICK_EM) {
    throw new PickEmRulesMissingError(contestId);
  }
  return { mode: rules.mode, againstTheSpread: rules.againstTheSpread };
}

/** The week's games as they count (#743, #762): what both the week's standings and the season leaderboard read. */
export interface PickEmWeekGames {
  eventCancelled: boolean;
  /** Cancelled games left out; none when the week was cancelled. */
  games: SportEventRoundMatch[];
  /** The tiebreaker game's combined score once it is played. */
  tiebreakerTotalPoints: number | null;
}

/**
 * The week's games out of its matches: the games the pick screen asks an entry to pick
 * (`contestPickedGames`), so a cancelled game, a game of a slot the contest does not cover, and a
 * game postponed or moved to another week (#2016) are none of the week's games and score nothing;
 * a cancelled week counts for nothing (#743).
 */
export function pickEmWeekGames(
  contest: Pick<Contest, 'coveredSlotDefinitionIds'>,
  sportEvent: Pick<SportEvent, 'status' | 'startDate'>,
  matches: readonly SportEventRoundMatch[],
): PickEmWeekGames {
  const eventCancelled = sportEvent.status === SportEventStatus.CANCELLED;
  const games = eventCancelled ? [] : contestPickedGames(ContestType.PICK_EM, matches, contestRoundCoverage(contest));
  return { eventCancelled, games, tiebreakerTotalPoints: gameTotalPoints(slotTiebreakerGame(games)) };
}

/**
 * The contest's entries that submitted the week, scored against its games and ranked. A caller
 * that already read the week's matches, or its entries' picks, passes them in, so they are not
 * read again.
 */
export async function loadPickEmWeekStandings(
  deps: PickEmStandingsReadDeps,
  contest: Pick<Contest, 'id' | 'contestType' | 'coveredSlots' | 'coveredSlotDefinitionIds'>,
  sportEvent: Pick<SportEvent, 'id' | 'status' | 'startDate'>,
  scoring: GamePickScoring,
  weekMatches?: readonly SportEventRoundMatch[],
  weekPredictions?: readonly ContestEntryRoundMatchPrediction[],
): Promise<PickEmWeekStandings> {
  const sportEventId = sportEvent.id;
  const entrySlotId = entrySlotOfEvent(contest, sportEventId);
  const [entries, matches] = await Promise.all([
    entrySlotId === null ? [] : deps.entries.findByContestWithSquad(contest.id, { submittedFor: entrySlotId }),
    weekMatches ?? deps.matches.findBySportEvent(sportEventId),
  ]);
  const { eventCancelled, games, tiebreakerTotalPoints: tiebreakerTotal } = pickEmWeekGames(contest, sportEvent, matches);
  // A voided pick counts for nothing (#2016).
  const predictions = standingPicks(weekPredictions ?? await deps.predictions.findByEntriesAndEvent(entries.map((entry) => entry.id), sportEventId));

  const picksByEntry = new Map<string, ContestEntryRoundMatchPrediction[]>();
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
  const ranked = rankPredictionStandings(
    scored.map((standing) => ({ ...standing, entryId: standing.entry.id, points: standing.score.points })),
    tiebreakerTotal,
  );
  return {
    sportEventId,
    eventCancelled,
    gameCount: games.length,
    tiebreakerTotalPoints: tiebreakerTotal,
    entries: ranked
      .map(({ entry, score, tiebreakerValue, position, displayPosition }) => ({ entry, score, tiebreakerValue, position, displayPosition }))
      .sort((left, right) => left.position - right.position || left.entry.entryNumber - right.entry.entryNumber || left.entry.name.localeCompare(right.entry.name)),
  };
}
