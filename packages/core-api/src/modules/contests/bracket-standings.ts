/**
 * A bracket contest's standings (#721): each submitted entry's standing picks scored against the
 * bracket's results and ranked, with the final's total points as the tiebreaker. One read for the
 * live bracket leaderboard and for settlement, so the two cannot drift apart, as
 * contest-leaderboard-reads.ts is for roster contests. The rules are in bracket-picks.ts.
 */
import type {
  BracketSeatRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryWithSquad,
  SportEventRoundMatchRepository,
} from '@poolmaster/shared/db';
import { PickOutcome, ScoringDefinition, SportEventStatus, contestEntrySlotTiebreaker, entryOnlySlotOf, tiebreakerActual, type Contest, type ContestEntryRoundMatchPrediction, type SportEvent } from '@poolmaster/shared/domain';
import {
  bracketFinal,
  contestCoveredGames,
  finalTotalPoints,
  rankPredictionStandings,
  fedSeatsOf,
  pickedTeamOf,
  resolveBracketPicks,
  scoreBracketPicks,
  type BracketScore,
} from '../scoring-families/head-to-head/bracket-picks';
import { holderOf } from '../scoring-families/head-to-head/pick-holder';
import { knockoutSeeds, withdrawnRowIds } from '../scoring-families/head-to-head/score-team';
import { reseedByesOf } from '../events/seeded-bracket';
import { resolveContestScoringDefinition, type ContestScoringResolutionFailure } from './contest-leaderboard-calculator';
import {
  loadContestScoringConfiguration,
  loadEventField,
  type ContestLeaderboardReadDeps,
} from './contest-leaderboard-reads';

export interface BracketStandingsReadDeps extends ContestLeaderboardReadDeps {
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent'>;
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  /** The event's seats and play-in links: the sides a play-in feeds, each picked as its seat (10h.2f.2). */
  seats: Pick<BracketSeatRepository, 'findForEvent'>;
}

/** An entry's pick to win a bracket's final, and how that pick stands (#877, #1753). */
export interface BracketChampionPick {
  sportEventParticipantId: string;
  name: string;
  /** The team's seed in the event; null where the event seeds no field, or this team. */
  seedNumber: number | null;
  /** BUSTED once the team is out. */
  outcome: PickOutcome;
}

export interface BracketEntryStanding {
  entry: ContestEntryWithSquad;
  score: BracketScore;
  /** The team the entry picks to win the final, and how that pick stands; null with no final pick standing. */
  champion: BracketChampionPick | null;
  /** The entry's pick on the bracket's final, which a settle saves as its champion pick (#3969); null with none. */
  championPredictionId: string | null;
  position: number;
  displayPosition: string;
}

export interface BracketStandings {
  /** The event was cancelled: it counts for nothing (#743), so no entry scores and no game counts. */
  eventCancelled: boolean;
  /** The final's combined score once it is played: what the tiebreakers are measured against. */
  finalTotalPoints: number | null;
  /** The bracket's games, cancelled ones left out (all of them when the event was cancelled): an entry picks each one. */
  gameCount: number;
  /** The value the entries' tiebreaker guesses were ranked against, by the contest's tiebreaker kind; null with none (#3969). */
  tiebreakerActual: number | null;
  /** Every game of the event: every pick a settle of the bracket saves or clears (#3969). */
  eventMatchIds: string[];
  /** The entries' picks on the event: what their scores key the picks' outcomes by game (#3969). */
  picks: ContestEntryRoundMatchPrediction[];
  /** The team each pick stands for, by pick id: its team, or the team its play-in-fed seat holds now; null for a seat not yet filled (#3969). */
  pickTeams: Map<string, string | null>;
  /** Ranked, best first. */
  entries: BracketEntryStanding[];
}

/** Why a bracket cannot be scored: its rule failed to resolve, or names another definition than knockout round points. */
export type BracketScoringFailure = ContestScoringResolutionFailure | 'NOT_KNOCKOUT_ROUND_POINTS';

/** A bracket contest whose scoring rule cannot score it. Contest setup refuses every such rule. */
export class BracketScoringUnavailableError extends Error {
  constructor(contestId: string, readonly reason: BracketScoringFailure) {
    super(`Contest ${contestId}'s bracket cannot be scored: ${reason}`);
    this.name = 'BracketScoringUnavailableError';
  }
}

/**
 * The contest's entries that submitted the event, scored and ranked. A cancelled event counts for
 * nothing (#743): none of its games is scored, so every entry stands unscored with nothing left
 * to reach, whatever results the games hold.
 */
export async function loadBracketStandings(
  deps: BracketStandingsReadDeps,
  contest: Pick<Contest, 'id' | 'coveredSlotDefinitionIds' | 'contestType' | 'coveredSlots'>,
  sportEvent: Pick<SportEvent, 'id' | 'status'>,
): Promise<BracketStandings> {
  const contestId = contest.id;
  const sportEventId = sportEvent.id;
  const entrySlotId = entryOnlySlotOf(contest);
  const eventCancelled = sportEvent.status === SportEventStatus.CANCELLED;
  const [configuration, entries, matches, field, eventSeats] = await Promise.all([
    loadContestScoringConfiguration(deps, contest),
    entrySlotId === null ? [] : deps.entries.findByContestWithSquad(contestId, { submittedFor: entrySlotId }),
    deps.matches.findBySportEvent(sportEventId),
    loadEventField(deps, contest, sportEventId),
    deps.seats.findForEvent(sportEventId),
  ]);
  const scoring = resolveContestScoringDefinition(configuration);
  if (!scoring.ok) {
    throw new BracketScoringUnavailableError(contestId, scoring.reason);
  }
  if (scoring.scoring.scoringDefinition !== ScoringDefinition.KNOCKOUT_ROUND_POINTS) {
    throw new BracketScoringUnavailableError(contestId, 'NOT_KNOCKOUT_ROUND_POINTS');
  }
  const settings = scoring.scoring.settings;
  const games = eventCancelled ? [] : contestCoveredGames(matches, scoring.coverage);
  const seedOf = knockoutSeeds(field.map((row) => row.entry));
  const withdrawn = withdrawnRowIds(field.map((row) => row.entry), matches);
  const fedSeats = fedSeatsOf(eventSeats, matches);
  const reseedByes = reseedByesOf(eventSeats, field.map((row) => row.entry));
  const predictions = await deps.predictions.findByEntriesAndEvent(entries.map((entry) => entry.id), sportEventId);

  const picksByEntry = new Map<string, typeof predictions>();
  for (const prediction of predictions) {
    const picks = picksByEntry.get(prediction.contestEntryId);
    if (picks) picks.push(prediction);
    else picksByEntry.set(prediction.contestEntryId, [prediction]);
  }

  const final = bracketFinal(games);
  const rowOf = new Map(field.map((row) => [row.entry.id, row]));
  const scored = entries.map((entry) => {
    const { kept } = resolveBracketPicks(games, picksByEntry.get(entry.id) ?? [], seedOf, withdrawn, fedSeats, reseedByes);
    const score = scoreBracketPicks(games, kept, seedOf, settings, withdrawn, fedSeats);
    const finalPick = final ? kept.find((pick) => pick.sportEventRoundMatchId === final.id) : undefined;
    // A champion picked as a play-in-fed seat is named once its play-in is final (10h.2f.2).
    const championTeam = finalPick === undefined ? null : pickedTeamOf(holderOf(finalPick), matches, fedSeats);
    const row = championTeam === null ? undefined : rowOf.get(championTeam);
    const champion: BracketChampionPick | null = final && row
      ? {
        sportEventParticipantId: row.entry.id,
        name: row.participant.name,
        seedNumber: row.entry.seedNumber ?? null,
        outcome: score.picks.get(final.id)?.outcome ?? PickOutcome.PENDING,
      }
      : null;
    return { entry, score, champion, championPredictionId: finalPick?.id ?? null };
  });
  const finalTotal = finalTotalPoints(games);
  const actual = tiebreakerActual(configuration?.tiebreaker ?? null, {
    // A bracket reads Games, not a field's strokes, so a winning score against par is not among its facts.
    winningScoreToPar: null,
    tiebreakerGameTotalPoints: finalTotal,
  });
  const ranked = rankPredictionStandings(
    scored.map((standing) => ({ ...standing, entryId: standing.entry.id, points: standing.score.points, tiebreakerValue: contestEntrySlotTiebreaker(standing.entry, entrySlotId) })),
    actual,
  );
  return {
    eventCancelled,
    finalTotalPoints: finalTotal,
    gameCount: games.length,
    tiebreakerActual: actual,
    eventMatchIds: matches.map((match) => match.id),
    picks: predictions,
    pickTeams: new Map(predictions.map((prediction) => [prediction.id, pickedTeamOf(holderOf(prediction), matches, fedSeats)])),
    entries: ranked
      .map(({ entry, score, champion, championPredictionId, position, displayPosition }) => ({ entry, score, champion, championPredictionId, position, displayPosition }))
      .sort((left, right) => left.position - right.position || left.entry.entryNumber - right.entry.entryNumber || left.entry.name.localeCompare(right.entry.name)),
  };
}
