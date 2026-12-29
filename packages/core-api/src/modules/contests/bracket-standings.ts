/**
 * A bracket contest's standings (#721): each submitted entry's standing picks scored against the
 * bracket's results and ranked, with the final's total points as the tiebreaker. One read for the
 * live bracket leaderboard and for settlement, so the two cannot drift apart, as
 * contest-leaderboard-reads.ts is for roster contests. The rules are in bracket-picks.ts.
 * Who won decides every pick, so the bracket is read as shapes; the final's score is read, on its
 * own slot, only once the final is played (#4052). A settled contest's board reads what its settle
 * saved (`loadSettledBracket`).
 */
import type {
  ContestEntryRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryWithSquad,
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  BracketTeam,
  SportEventParticipantRepository,
  SportLeagueParticipantRepository,
} from '@poolmaster/shared/db';
import { MatchStatus, PickOutcome, atMostOne, contestRoundCoverage, ScoringDefinition, SportEventStatus, contestEntrySlotTiebreaker, entryOnlySlotOf, scoreRankOf, tiebreakerActual, type Contest, type ContestEntry, type ContestEntryRoundMatchPrediction, type SportEvent, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import type { EventBracketSeatsReads } from '../events/event-bracket-seats-reader';
import {
  bracketFinal,
  contestCoveredGames,
  bracketTiebreakerGame,
  rankPredictionStandings,
  fedSeatsOf,
  pickedTeamOf,
  resolveBracketPicks,
  scoreBracketPicks,
  type BracketScore,
  type FedSeat,
} from '../scoring-families/head-to-head/bracket-picks';
import { gameTotalPoints } from '../scoring-families/head-to-head/game-picks';
import { holderOf } from '../scoring-families/head-to-head/pick-holder';
import { knockoutSeeds, withdrawnRowIds } from '../scoring-families/head-to-head/score-team';
import type { EventGamesReads } from '../events/event-games-reader';
import type { SettlementFieldReads } from '../events/event-field-reader';
import type { LeaderboardResultsReads } from '../events/game-results-reader';
import type { ReseedBye } from '../events/bracket-reseed';
import { reseedByesOf } from '../events/seeded-bracket';
import { resolveParticipantScoring, type ContestScoringResolutionFailure } from './contest-leaderboard-calculator';
import type { ContestLeaderboardReadDeps } from './contest-leaderboard-reads';
import { countedForContest, requireSavedStandings } from './settled-contest-checks';

export interface BracketStandingsReadDeps extends ContestLeaderboardReadDeps {
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent'>;
  eventGames: Pick<EventGamesReads, 'eventShapes'>;
  /** The final's slot with its results, for the tiebreaker, once the final is played. */
  gameResults: Pick<LeaderboardResultsReads, 'slotResults'>;
  /** The event's seats and play-in links: the sides a play-in feeds, each picked as its seat (10h.2f.2). */
  seats: Pick<EventBracketSeatsReads, 'findForEvent'>;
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

export interface BracketEntryStanding<Entry extends ContestEntry> {
  entry: Entry;
  score: BracketScore;
  /** The team the entry picks to win the final, and how that pick stands; null with no final pick standing. */
  champion: BracketChampionPick | null;
  /** The entry's pick on the bracket's final, which a settle saves as its champion pick (#3969); null with none. */
  championPredictionId: string | null;
  position: number;
  displayPosition: string;
}

/** How a caller reads the entries that submitted a bracket's one slot: with their teams' names only where it shows them. */
export type SubmittedEntriesRead<Entry extends ContestEntry> = (contestId: string, contestSeasonSlotId: string) => Promise<readonly Entry[]>;

/** A bracket's games, teams and seats, as every entry's picks are read against them. */
export interface BracketGames {
  /** The games an entry picks: the contest's covered rounds, cancelled games left out; none when the event was cancelled (#743). */
  games: SportEventRoundMatchStructure[];
  /** Every game of the event, the play-ins behind a fed seat among them. */
  matches: SportEventRoundMatchStructure[];
  teams: BracketTeam[];
  /** Each team's seed as the upset bonus reads it (`knockoutSeeds`). */
  seedOf: ReadonlyMap<string, number | null>;
  withdrawn: ReadonlySet<string>;
  fedSeats: FedSeat[];
  reseedByes: ReseedBye[];
}

export interface BracketStandings<Entry extends ContestEntry> {
  /** What the entries' picks were read against (#4096). */
  bracket: BracketGames;
  /** The event was cancelled: it counts for nothing (#743), so no entry scores and no game counts. */
  eventCancelled: boolean;
  /** The bracket's games, cancelled ones left out (all of them when the event was cancelled): an entry picks each one. */
  gameCount: number;
  /** The value the entries' tiebreaker guesses are ranked against, the final's combined score, once it is played; null in a contest with no tiebreaker (#3969). */
  tiebreakerActual: number | null;
  /** Every game of the event: every pick a settle of the bracket saves or clears (#3969). */
  eventMatchIds: string[];
  /** The entries' picks on the event: what their scores key the picks' outcomes by game (#3969). */
  picks: ContestEntryRoundMatchPrediction[];
  /** The team each pick stands for, by pick id: its team, or the team its play-in-fed seat holds now; null for a seat not yet filled (#3969). */
  pickTeams: Map<string, string | null>;
  /** Ranked, best first. */
  entries: BracketEntryStanding<Entry>[];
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

/** The combined score of the bracket's tiebreaker game: read from its slot's results once the game is played, and null, with nothing read, before then. */
async function finalTotalOf(deps: Pick<BracketStandingsReadDeps, 'gameResults'>, games: readonly SportEventRoundMatchStructure[]): Promise<number | null> {
  const tiebreakerGame = bracketTiebreakerGame(games);
  if (tiebreakerGame?.status !== MatchStatus.COMPLETED) return null;
  const { id, sportEventId, slot } = tiebreakerGame;
  return gameTotalPoints((await deps.gameResults.slotResults(sportEventId, slot.seasonSlotId)).find((match) => match.id === id));
}

/** What a settled bracket's board shows (#4052): all of it saved by its settle. */
export interface SettledBracket {
  gameCount: number;
  tiebreakerActual: number | null;
  /** Ranked, best first: every entry with a frozen standing. */
  entries: {
    entry: ContestEntryWithSquad;
    position: number;
    displayPosition: string;
    points: number;
    correctPickCount: number;
    champion: BracketChampionPick | null;
  }[];
}

export interface SettledBracketReadDeps {
  entries: Pick<ContestEntryRepository, 'findSubmittedForSlot'>;
  standings: Pick<ContestEntryStandingRepository, 'findByContest' | 'findSettledChampions'>;
  slotStandings: Pick<ContestEntrySlotStandingRepository, 'findSettledGameSlots'>;
  /** The champion picks' teams: their field rows for the seed, then their participants for the name. */
  fieldRows: Pick<SportEventParticipantRepository, 'findByIds'>;
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
}

/**
 * A completed bracket contest as its settle saved it (#4052): places, points, correct picks,
 * champion picks, the games counted and the final's total. No game of the event is read. Where no
 * slot counted (#743) its settle ranked nobody, and every submitted entry shows unscored, level.
 * A saved row that is missing is refused, never worked out again.
 *
 * Don't use for: a contest still in play, or settling one (use `loadBracketStandings`).
 */
export async function loadSettledBracket(deps: SettledBracketReadDeps, contest: Pick<Contest, 'id' | 'contestType' | 'coveredSlots' | 'coveredSlotDefinitionIds'>): Promise<SettledBracket> {
  const contestId = contest.id;
  const entrySlotId = entryOnlySlotOf(contest);
  const entries = entrySlotId === null ? [] : await deps.entries.findSubmittedForSlot(contestId, entrySlotId);
  if (!countedForContest(contest)) {
    const level = scoreRankOf(1, entries.length > 1);
    return { gameCount: 0, tiebreakerActual: null, entries: entries.map((entry) => ({ entry, ...level, points: 0, correctPickCount: 0, champion: null })) };
  }
  const [standings, champions, slots] = await Promise.all([
    deps.standings.findByContest(contestId),
    deps.standings.findSettledChampions(contestId),
    deps.slotStandings.findSettledGameSlots([contestId]),
  ]);
  requireSavedStandings(contestId, entries.map((entry) => entry.id), standings);
  const rows = await deps.fieldRows.findByIds([...new Set(champions.map((champion) => champion.sportEventParticipantId))]);
  const participants = await deps.participants.findByIds([...new Set(rows.map((row) => row.participantId))]);
  const nameOf = new Map(participants.map((participant) => [participant.id, participant.name]));
  const teamOf = new Map(rows.map((row) => [row.id, { name: nameOf.get(row.participantId), seedNumber: row.seedNumber ?? null }]));
  const championOf = new Map(champions.map((champion) => [champion.contestEntryId, champion]));
  const entryOf = new Map(entries.map((entry) => [entry.id, entry]));
  // A bracket settles on its one entry slot, so it has one row of slot values.
  const slot = atMostOne(slots, 'a settled bracket\'s slot values');
  if (slot === undefined) throw new Error(`Settled bracket contest ${contestId} saved no count of its games.`);
  return {
    gameCount: slot.countedGameCount,
    tiebreakerActual: slot.tiebreakerActual,
    entries: standings.map((standing) => {
      const entry = entryOf.get(standing.contestEntryId);
      const { position, displayPosition, totalScore, correctPickCount } = standing;
      if (entry === undefined || position === null || displayPosition === null || totalScore === null || correctPickCount === null) {
        throw new Error(`Settled bracket contest ${contestId} holds an incomplete standing for entry ${standing.contestEntryId}.`);
      }
      const pick = championOf.get(entry.id);
      const team = pick === undefined ? undefined : teamOf.get(pick.sportEventParticipantId);
      return {
        entry,
        position,
        displayPosition,
        points: totalScore,
        correctPickCount,
        champion: pick === undefined || team?.name === undefined ? null : { sportEventParticipantId: pick.sportEventParticipantId, name: team.name, seedNumber: team.seedNumber, outcome: pick.result },
      };
    }),
  };
}

/**
 * A bracket contest's games, teams and seats, in three reads that name no score and no entry: for
 * scoring its entries, and for one settled entry's opened row (#4096).
 *
 * Don't use for: an entry's pick screen, which reads its games' schedule (`PredictionService`).
 */
export async function loadBracketGames(
  deps: Pick<BracketStandingsReadDeps, 'seats'> & { eventGames: Pick<EventGamesReads, 'eventShapes'>; eventField: Pick<SettlementFieldReads, 'bracketTeams'> },
  contest: Pick<Contest, 'coveredSlotDefinitionIds'>,
  sportEvent: Pick<SportEvent, 'id' | 'status'>,
): Promise<BracketGames> {
  const [matches, teams, eventSeats] = await Promise.all([
    deps.eventGames.eventShapes([sportEvent.id]),
    deps.eventField.bracketTeams(sportEvent.id),
    deps.seats.findForEvent(sportEvent.id),
  ]);
  return {
    games: sportEvent.status === SportEventStatus.CANCELLED ? [] : contestCoveredGames(matches, contestRoundCoverage(contest)),
    matches,
    teams,
    seedOf: knockoutSeeds(teams),
    withdrawn: withdrawnRowIds(teams, matches),
    fedSeats: fedSeatsOf(eventSeats, matches),
    reseedByes: reseedByesOf(eventSeats, teams),
  };
}

/**
 * The contest's entries that submitted the event, scored and ranked. A cancelled event counts for
 * nothing (#743): none of its games is scored, so every entry stands unscored with nothing left
 * to reach, whatever results the games hold. `readSubmitted` reads those entries: the board's with each
 * team's name, a settle's without.
 */
export async function loadBracketStandings<Entry extends ContestEntry>(
  deps: BracketStandingsReadDeps,
  contest: Pick<Contest, 'id' | 'coveredSlotDefinitionIds' | 'contestType' | 'coveredSlots'>,
  sportEvent: Pick<SportEvent, 'id' | 'status'>,
  readSubmitted: SubmittedEntriesRead<Entry>,
): Promise<BracketStandings<Entry>> {
  const contestId = contest.id;
  const sportEventId = sportEvent.id;
  const entrySlotId = entryOnlySlotOf(contest);
  const eventCancelled = sportEvent.status === SportEventStatus.CANCELLED;
  const [configuration, entries, bracket] = await Promise.all([
    deps.configurations.findBracketScoringByContest(contestId),
    entrySlotId === null ? [] : readSubmitted(contestId, entrySlotId),
    loadBracketGames(deps, contest, sportEvent),
  ]);
  const { games, matches, teams, seedOf, withdrawn, fedSeats, reseedByes } = bracket;
  const scoring = resolveParticipantScoring(configuration);
  if (!scoring.ok) {
    throw new BracketScoringUnavailableError(contestId, scoring.reason);
  }
  if (scoring.scoring.scoringDefinition !== ScoringDefinition.KNOCKOUT_ROUND_POINTS) {
    throw new BracketScoringUnavailableError(contestId, 'NOT_KNOCKOUT_ROUND_POINTS');
  }
  const settings = scoring.scoring.settings;
  const predictions = await deps.predictions.findByEntriesAndEvent(entries.map((entry) => entry.id), sportEventId);

  const picksByEntry = new Map<string, typeof predictions>();
  for (const prediction of predictions) {
    const picks = picksByEntry.get(prediction.contestEntryId);
    if (picks) picks.push(prediction);
    else picksByEntry.set(prediction.contestEntryId, [prediction]);
  }

  const final = bracketFinal(games);
  const teamOf = new Map(teams.map((team) => [team.id, team]));
  const scored = entries.map((entry) => {
    const { kept } = resolveBracketPicks(games, picksByEntry.get(entry.id) ?? [], seedOf, withdrawn, fedSeats, reseedByes);
    const score = scoreBracketPicks(games, kept, seedOf, settings, withdrawn, fedSeats);
    const finalPick = final ? kept.find((pick) => pick.sportEventRoundMatchId === final.id) : undefined;
    // A champion picked as a play-in-fed seat is named once its play-in is final (10h.2f.2).
    const championTeam = finalPick === undefined ? null : pickedTeamOf(holderOf(finalPick), matches, fedSeats);
    const team = championTeam === null ? undefined : teamOf.get(championTeam);
    const champion: BracketChampionPick | null = final && team
      ? {
        sportEventParticipantId: team.id,
        name: team.name,
        seedNumber: team.seedNumber ?? null,
        outcome: score.picks.get(final.id)?.outcome ?? PickOutcome.PENDING,
      }
      : null;
    return { entry, score, champion, championPredictionId: finalPick?.id ?? null };
  });
  const tiebreaker = configuration?.tiebreaker ?? null;
  const actual = tiebreakerActual(tiebreaker, {
    // A bracket reads Games, not a field's strokes, so a winning score against par is not among its facts.
    winningScoreToPar: null,
    tiebreakerGameTotalPoints: tiebreaker === null ? null : await finalTotalOf(deps, games),
  });
  const ranked = rankPredictionStandings(
    scored.map((standing) => ({ ...standing, entryId: standing.entry.id, points: standing.score.points, tiebreakerValue: contestEntrySlotTiebreaker(standing.entry, entrySlotId) })),
    actual,
  );
  return {
    bracket,
    eventCancelled,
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
