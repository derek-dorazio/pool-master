/**
 * PredictionService — a prediction contest entry's picks on one event's games (#716): reading
 * the week, saving picks, clearing one, and submitting the week.
 *
 * How one week runs (the #599 knockout plan §5.2, Q5.4):
 * - The entry's week is a DRAFT while it picks, and every pick saves. It is SUBMITTED once every
 *   game is picked (with confidence values 1 to the game count, each once, in a confidence pool).
 *   Picks stay changeable after submitting.
 * - Each pick locks at its game's kickoff and is revealed to the league then (the contest
 *   type's pick window: game by game for pick'em).
 * - Before the first kickoff, a change that leaves a submitted week incomplete or its confidence
 *   values invalid sends it back to DRAFT. A week still in draft at the first kickoff doesn't
 *   count, and can no longer be picked or submitted.
 * - After the first kickoff a submitted week stays submitted: a pick on a game not yet started
 *   can be swapped to the other team, but not cleared, and confidence values must stay valid.
 * - In a bracket (#721) the whole event is one "week" picked before it starts, a later game offers
 *   the teams the entry's earlier picks put there, and changing a pick clears the later picks that
 *   followed from it.
 * - Every week is submitted with its tiebreaker (#717), a guess of its tiebreaker game's total
 *   points: a bracket's final, a pick'em week's last game. It is kept per event, and locks and is
 *   revealed with that game's pick. A survivor week has none.
 * - In survivor (#719) a week holds one pick, which replaces the entry's other one, of a team the
 *   entry has not picked in another week it submitted. An entry that is out picks no later week.
 * - A pick'em pick may be a tie (#792), a draw in soccer, where the event's sport offers tie picks.
 *   A bracket or survivor pick always names a team.
 *
 * The shared parts are here; the code that varies by prediction type (the values a pick carries,
 * what stops a week being submitted) is a `PredictionEngine`, and when its picks close is a fact of
 * its `ContestTypeDefinition`.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { EventBracketSeats, EventBracketSeatsReads } from '../events/event-bracket-seats-reader';
import type { Clock } from '../../core/clock';
import {
  GameSidePickRefusal,
  TiebreakerGuessRefusal,
  sideSpread,
  isSportEventStatusFinished,
  SlotPicksRefusal,
  PicksSubmitRefusal,
  LeagueStatus,
  ContestEntryStatus,
  contestEntryStatusMoveTo,
  ContestStatus,
  PickEmMode,
  PickOutcome,
  PredictionVoidReason,
  ContestType,
  contestEntrySlotStatus,
  isEntrySubmittedOn,
  contestEntrySlotTiebreaker,
  entrySlotScope,
  entrySlotOfCoveredSlot,
  coversMatchRound,
  hasEntered,
  isPredictionContestType,
  isActiveSquadMembership,
  survivorLivesOf,
  bracketFinal,
  currentRoundNumber,
  hasSportEventStarted,
  isChampionPickOut,
  hasMissedCoveredSlot,
  isOutBeforeSlot,
  slotsPlayed,
  isEventVisibleTo,
  tiebreakerGuessIssue,
  GamePickBasis,
  isPickEmScoring,
  pollRankOf,
  pollsBySeasonSlot,
  rankedSlate,
  MatchStatus,
  picksCheckTimesOf,
  PickWindow,
  PredictionIssueKind,
  PickHolderKind,
  ContestEntryMethod,
} from '@poolmaster/shared/domain';
import { slotLabel } from '@poolmaster/shared/display-strings';
import { gamePickTeamOf, teamByFieldRow, weekGameKickoff, weekGameSidesOf, type GamePickTeam, type WeekGameSide } from './week-games';
import type {
  ContestConfigurationRepository,
  ContestEntryRoundMatchPredictionChange,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryRoundMatchPredictionSidedWrite,
  ContestEntryRoundMatchPredictionWrite,
  ContestEntryRepository,
  ContestEntryWithSquad,
  ContestRepository,
  ContestEntryRoundMatchPredictionSave,
  ContestEntrySeasonPrediction,
  LockedPredictionWeek,
  SportLeagueParticipantRepository,
  WeekPollReader,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRow,
  SquadMembershipRepository,
  SquadRepository,
  ContestTypeDefinitionReader,
} from '@poolmaster/shared/db';
import type { EventResults } from '../events/event-derivations';
import { gamesTakingChanges } from '../contests/slots-taking-picks';
import {
  areMatchPicksOpen,
  areMatchPicksRevealed,
  contestCutoff,
  cutoffTiming,
  hasGameToLock,
  lockedOnlyPick,
  matchPickLocksAt,
  slotPicksRefusal,
  type EventTiming,
} from '../contests/entry-window';
import { knockoutSeeds, withdrawnRowIds } from '../scoring-families/head-to-head/score-team';
import {
  fedSeatsOf,
  pickedTeamOf,
  predictedOn,
  predictedSideOf,
  realSides,
  type FedSeat,
  type PredictedSides,
  type ScoredBracketPick,
} from '../scoring-families/head-to-head/bracket-picks';
import { holderIdOf, holderOf, type PickTeamColumns } from '../scoring-families/head-to-head/pick-holder';
import { reseedByesOf } from '../events/seeded-bracket';
import type { ReseedBye } from '../events/bracket-reseed';
import { contestConfidenceGames, contestPickedGames, getPredictionEngine } from './prediction-engines/registry';
import {
  type PredictionEngine,
  type PickIssue,
  type PicksScore,
  type PredictionIssue,
  type PredictionSeason,
  type SurvivorSlotWeek,
  type WeekPrediction,
} from './prediction-engines/prediction-engine';
import { selectionErrors } from './selection-errors';
import { saveEntryDetails, type EntryDetailsOwner } from './entry-details-save';
import type { GamePicksReceiptNotice } from '../notifications/entry-receipts';
import { PickEmRulesMissingError } from '../contests/pick-em-standings';
import {
  loadSurvivorRecords,
  openWeekShapes,
  survivorPicksByEntry,
  survivorWeeksOf,
  type OpenSurvivorWeek,
  type SurvivorRecords,
  type SurvivorRecordsReadDeps,
} from '../contests/survivor-standings';
import type { EventGamesReads } from '../events/event-games-reader';
import type { GameResultsReads } from '../events/game-results-reader';
import { survivorRun, survivorTeamsUsedInCycle } from '../scoring-families/head-to-head/survivor';
import type { JobsForWrite } from '../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { picksOfEvent, type GamePicks } from '../contest-entry-picks/game-picks';
import type {
  CodedError,
  ContestEntryStatusMove,
  SportEventRoundSlot,
  EntrySlotScope,
  BracketContestRules,
  Contest,
  ContestWithCoverage,
  ContestWithDraw,
  ContestGamePickRules,
  ContestScoringSetup,
  ContestEntry,
  ContestEntryRoundMatchPrediction,
  PickEmContestRules,
  PredictionContestType,
  SportEvent,
  SquadMembership,
  SportEventRoundMatchResults,
  SportEventRoundMatchSchedule,
  SportEventRoundMatchStructure,
  SportEventParticipant,
  SurvivorContestRules,
  SurvivorWeekOutcome,
  ContestTiebreaker,
  ContestScoring,
  SeasonSlotPoll,
  CheckTimes,
  SeriesFormat,
  ContestTypeDefinition,
  PredictionContestTypeDefinition,
} from '@poolmaster/shared/domain';

export interface PredictionServiceDeps {
  contests: Pick<ContestRepository, 'findWithCoverageById' | 'findWithDrawById'>;
  configurations: Pick<ContestConfigurationRepository, 'findScoringSetupByContest' | 'findGamePickRulesByContest'>;
  entries: Pick<ContestEntryRepository, 'findById'>;
  /** The owner of the entry's name, which a submit and a save may change with the picks (#4313). */
  entryDetails: EntryDetailsOwner;
  /** The team of the entry a submit's receipt names, with its every owner, whom it goes to. */
  squads: Pick<SquadRepository, 'findNameWithOwners'>;
  /** Whether the viewer owns the entry's team. */
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquadAndUser'>;
  sportEvents: Pick<SportEventRepository, 'findContestEvents' | 'findRowById'>;
  /**
   * The games a pick screen lists, with their kickoffs and locks and who won: a week's, a whole
   * bracket's or a preview's; the games of a survivor contest's other open weeks (#4052); and the
   * games whose picks are void, each moved one's with the slot it now plays in. No score is among them (#4064).
   */
  eventGames: Pick<EventGamesReads, 'slotShapes' | 'slotSchedules' | 'gameSchedules' | 'gamesOutOfSlot' | 'movedToSlots'>;
  /** The scores of a week still being played, for a pool against the spread only. */
  gameResults: Pick<GameResultsReads, 'slotResults'>;
  /** What a survivor contest's settled weeks saved (#4052). */
  slotStandings: SurvivorRecordsReadDeps['slotStandings'];
  field: Pick<SportEventParticipantRepository, 'findBySportEvent' | 'countDistinctParticipants'>;
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntryAndEvent' | 'findContestsToVoid' | 'voidOnMatches' | 'findVoidedOnMatches'>;
  /** What a setup's contest type is, for a preview, which has no contest to carry the definition; and which types void picks. */
  contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'definitionOf' | 'allDefinitions'>;
  /** An entry's picks across a survivor season, and the one write of its picks. */
  gamePicks: SurvivorRecordsReadDeps['gamePicks'] & Pick<GamePicks, 'save'>;
  /** A bracket's seats and play-in links, for its play-in-fed seats (10h.2f.2); read only for a bracket. */
  seats: Pick<EventBracketSeatsReads, 'findForEvent'>;
  /** A week's stored poll (#2165), which sets a ranked pick'em's slate; read only for a ranked pick'em. */
  polls: Pick<WeekPollReader, 'findForEvents'>;
  /** Sends the entry's owners a receipt of a submitted week (#867); none sends nothing. */
  receipts?: GamePicksReceiptNotice;
  /**
   * What follows a week submitted or sent back to draft (#1946), collected before the write and
   * written in its transaction (#1435, #1466).
   */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectEach' | 'collectResults'>;
  /** A pick void's new results version (#3113). */
  eventResults: Pick<EventResults, 'record'>;
  /** The event's row, taken before a void's first write (#3113). */
  eventRows: Pick<SportEventRepository, 'lockForWrite'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export interface GamePicksInput {
  contestId: string;
  entryId: string;
  /** The covered slot the entry picks and submits on (#2016): one of its contest's events' entry slots. */
  contestSeasonSlotId: string;
  actorUserId?: string;
}

/** A submit, with what it saves beside the picks already saved (#4313); a member left out stays as it is. */
export interface SubmitGamePicksInput extends GamePicksInput {
  entryName?: string;
  /** The week's tiebreaker, which the submit is judged with. */
  tiebreakerValue?: number;
}

/**
 * One game's pick as a save asks for it: with no `confidence` it keeps the value the entry's pick
 * on the game holds, or on a first pick takes the highest value still free; null clears it, and a
 * value another pick holds is exchanged with it.
 */
export type GamePickChange = Omit<ContestEntryRoundMatchPredictionWrite, 'confidence'> & { confidence?: number | null };

export interface SaveGamePicksInput extends GamePicksInput {
  /** The entry's new name; undefined leaves it as it is. */
  entryName?: string;
  picks: readonly GamePickChange[];
  /** The week's tiebreaker, its tiebreaker game's total points; undefined leaves it as it is. */
  tiebreakerValue?: number | null;
}

export type { GamePickTeam } from './week-games';

/** A bracket seat a play-in feeds (10h.2f.2), as a pick screen draws it: its seed and the teams that may come through it. */
export interface GamePickFedSeat {
  seasonSeatId: string;
  seedNumber: number | null;
  candidates: GamePickTeam[];
}

/** The event's teams as a pick screen names them: by field row, and by participant for a fed seat's play-in teams. */
interface TeamLookup {
  byField: (fieldId: string | null) => GamePickTeam | null;
  byParticipant: (participantId: string) => GamePickTeam | null;
}

/** One side of a game as a pick screen draws it (#2016). */
export interface GamePickSide extends WeekGameSide {
  /** The team the entry's own picks put on the side: in a bracket, its picks of the games before; else the real team. A fed seat's once its play-in is final. */
  predictedTeam: GamePickTeam | null;
  /** In a bracket, the play-in-fed seat the entry's picks put on the side (10h.2f.2), which a pick of the side names; else null. */
  predictedFedSeat: GamePickFedSeat | null;
  /** The spread this side plays the game at (`sideSpread`); null until set, and in a pool not against the spread. */
  spread: number | null;
  /** The side's team's rank in its week's poll (#2165); null when unranked, or for a pool that is not ranked. */
  pollRank: number | null;
  /** Why the entry may not pick this side's team though its game takes picks (`teamPickRefusal`); null when it may, on a side with no team, and to anyone but its own team. */
  pickRefusal: GameSidePickRefusal | null;
  /** The week the entry used the team in, with `TEAM_USED`; else null. */
  usedInSlot: { contestSeasonSlotId: string; name: string } | null;
}

/**
 * The side of a game's predicted sides a pick is on (#3843): a seat pick's the side its fed seat is
 * predicted on (10h.2f.2), a team pick's the side its team is, never a fed seat's side; undefined
 * while it is on neither. What a screen or an email shows a pick by.
 */
export function pickedSideOf<Side extends Pick<GamePickSide, 'predictedTeam' | 'predictedFedSeat'>>(sides: readonly Side[], pick: PickTeamColumns): Side | undefined {
  const holder = holderOf(pick);
  return holder.kind === PickHolderKind.FED_SEAT
    ? sides.find((side) => side.predictedFedSeat?.seasonSeatId === holder.seasonSeatId)
    : sides.find((side) => side.predictedFedSeat === null && side.predictedTeam?.sportEventParticipantId === holder.participantId);
}

/** What a bracket's games say together (#4389), for its pick screen and its preview. */
export interface GamePicksBracketView {
  /** The round the bracket is on (`currentRoundNumber`); null once every game is decided. */
  currentRoundNumber: number | null;
  /** The side of the final the entry picks, and whether that pick can no longer come true; null with no pick shown on it. */
  champion: { team: GamePickTeam | null; fedSeat: GamePickFedSeat | null; isOut: boolean } | null;
}

/**
 * The round a bracket is on and the champion picked, off its games as the screen shows them, so a
 * hidden pick names no champion and one whose bracket has not locked is not called out. Null for a
 * pool that is no bracket. It reads nothing.
 */
function bracketViewOf({ entryMethod }: Pick<ContestTypeDefinition, 'entryMethod'>, games: readonly (Pick<GamePickGame, 'match' | 'sides'> & { pick: PickTeamColumns | null; pickScore?: ScoredBracketPick | null })[]): GamePicksBracketView | null {
  if (entryMethod !== ContestEntryMethod.BRACKET) return null;
  const matches = games.map(({ match }) => match);
  const finalId = bracketFinal(matches)?.id;
  const final = games.find(({ match }) => match.id === finalId);
  const champion = final?.pick ? pickedSideOf(final.sides, final.pick) : undefined;
  return {
    currentRoundNumber: currentRoundNumber(matches),
    champion: champion === undefined ? null : { team: champion.predictedTeam, fedSeat: champion.predictedFedSeat, isOut: isChampionPickOut({ outcome: final?.pickScore?.outcome ?? null }) },
  };
}

export interface GamePickGame {
  match: SportEventRoundMatchSchedule;
  /** The game's scheduled time, else its event's start. */
  kickoff: Date;
  /** Whether `kickoff` is the game's own scheduled time (#3140). */
  kickoffScheduled: boolean;
  /** Neither side is at home (`matchScheduleNaming`). */
  isNeutralSite: boolean;
  /** The game's sides, in the order a schedule names them (`matchScheduleNaming`). */
  sides: GamePickSide[];
  /** When the game's pick locks (#3079), by the rule `locked` applies (`matchPickLocksAt`); null while it has none. */
  locksAt: Date | null;
  locked: boolean;
  /**
   * Whether the game is in the week's slate (#2165): every game of an unranked pool, and in a
   * ranked one each game with a team ranked its top N; false for every game while the poll is
   * awaited. A game outside it takes no pick and counts for nothing.
   */
  inSlate: boolean;
  /** Whether the viewer can make or change the entry's pick on this game now: the week takes changes, the game's pick has not locked, and it is in the slate. */
  canPick: boolean;
  revealed: boolean;
  /** Null when the entry has none, or the viewer may not see it yet. */
  pick: ContestEntryRoundMatchPrediction | null;
  /** How the pick stands: what its week's settlement saved once that week has settled, else against the results so far; null with no pick shown, while the pick can still change (its game has not locked), or where it is not scored. */
  pickScore: ScoredBracketPick | null;
  /** A survivor pick's week, as the entry's season decides it (#1992); null with no pick shown, while its game has not locked, and outside a survivor pool. */
  survivorOutcome: SurvivorWeekOutcome | null;
}

/** What a save of game picks answers: the week as the save left it, and what the save did to its status. */
export interface SavedGamePicksView extends GamePicksView {
  /** This save sent the entry's submitted week back to DRAFT: its picks no longer pass, before the first kickoff. */
  returnedToDraft: boolean;
}

export interface GamePicksView {
  contestId: string;
  entryId: string;
  entryName: string;
  sportEventId: string;
  /** The covered slot the entry picks and submits this week on (#2016). */
  contestSeasonSlotId: string;
  contestType: PredictionContestType;
  /** A pick'em pool's mode; null in a bracket or survivor pool. */
  mode: PickEmMode | null;
  /** A pick'em pool scored against each game's spread (#720); false in every other pool. */
  againstTheSpread: boolean;
  /** A ranked pick'em's slate (#2165); null in every other pool. */
  slate: GamePicksSlate | null;
  /** A survivor entry's season (#719); null in the other pools. */
  survivor: GamePicksSurvivorView | null;
  /** The round a bracket is on and the champion picked (#4389); null in the other pools. */
  bracket: GamePicksBracketView | null;
  status: ContestEntryStatus;
  submittedAt: Date | null;
  /** When the entry's picks for the event close as a whole: its first covered Game's start; null while that slot is not scheduled yet (#2013). */
  picksCloseAt: Date | null;
  ownEntry: boolean;
  /** Why the caller cannot submit the week now, by the rules a submit refuses by; null when they can. A missing tiebreaker guess is among them only when none can be given now: otherwise the submit can carry it. */
  submitRefusal: PicksSubmitRefusal | null;
  /** Whether the caller can still change the entry's picks for the week (#2633). */
  /** The caller's own entry was still in draft at the week's first kickoff (#2633). */
  missedWeek: boolean;
  canEdit: boolean;
  pickedCount: number;
  gameCount: number;
  /**
   * A confidence week's values run 1 to this (#2674): its games and its covered games postponed or
   * moved away, whose voided picks keep their values. Null outside a confidence pool.
   */
  confidenceCount: number | null;
  /**
   * The confidence values a pick that can still change may carry, largest first (#2629): 1 to
   * `confidenceCount`, without the values the entry's voided picks keep (#2674) and those of its
   * picks on locked games, which can no longer give them up. Empty where picks carry none.
   */
  confidenceValues: number[];
  /** The game the tiebreaker guesses the total points of: a bracket's final, a week's last game; null while there is none. */
  tiebreakerMatchId: string | null;
  /** How that match is won, which says which of its Games the guess is measured against (#4622); null while there is none. */
  tiebreakerSeriesFormat: SeriesFormat | null;
  /** The entry's tiebreaker for the event; null when not given, or hidden until its game is revealed. */
  tiebreakerValue: number | null;
  /** The contest's tiebreaker (#368): what the guess is of and its range; null when it has none. */
  tiebreaker: ContestTiebreaker | null;
  /** Why the caller cannot give or change the guess now, by the rule a save refuses by; null when they can (#4613). */
  tiebreakerRefusal: TiebreakerGuessRefusal | null;
  /** Points so far and the most still possible, one number once the week has settled; null while hidden, where it is not scored, and in a settled week whose picks earn no points (survivor). */
  points: number | null;
  maxPossiblePoints: number | null;
  games: GamePickGame[];
  /**
   * The entry's picks voided because their game was postponed or moved to another slot (#2016),
   * with the team picked and why; they count for nothing. Its own team's only: empty to anyone else.
   */
  voidedPicks: VoidedGamePickView[];
  /** When the week was read, and when to read it again (#4400). */
  times: CheckTimes;
}

/** A ranked pick'em's week (#2165): its top N, and when the poll set its slate. */
export interface GamePicksSlate {
  rankedTopN: number;
  /** When the week's poll arrived and set the slate; null while it is awaited and nothing can be picked. */
  setAt: Date | null;
}

/** A voided pick as the pick screen tells it (#2016). */
export interface VoidedGamePickView {
  sportEventRoundMatchId: string;
  /** The team picked; null when it is no longer in the event's field. */
  team: GamePickTeam | null;
  reason: PredictionVoidReason;
  /** What the slot its game was moved to is called, "Week 15"; null for a postponed game. */
  movedToSlotName: string | null;
}

export interface GamePicksSurvivorView {
  /** The week that put the entry out, by its covered slot (#2634); null while it stands. */
  eliminatedInSlotId: string | null;
  /** Every week of the season, each a covered slot with its number and name, in play order (#2016, 18.A0). */
  slotWeeks: SurvivorSlotWeek[];
}

/** A game setup's pick preview (#1612): its event, its unsaved rules and the trial picks. */
export interface PreviewGamesInput {
  sportEventId: string;
  /** Who asks: a draft event is there only for a root admin (#431). */
  viewer: { isRootAdmin: boolean };
  rules: PickEmContestRules | BracketContestRules | SurvivorContestRules;
  /** A pick'em setup's pick basis, from its template's scoring (#2018); straight up when left out. */
  pickBasis?: GamePickBasis;
  /** The trial picks before the change. */
  picks: readonly WeekPrediction[];
  /** The one just made, taken on them as a save takes one. */
  change?: GamePickChange;
}

/** One game of a pick preview, with the trial pick that stands on it. */
export interface GamePreview extends Omit<GamePickGame, 'pick' | 'pickScore' | 'survivorOutcome'> {
  pick: WeekPrediction | null;
}

/**
 * A game setup's pick screen before its contest is saved (#1612): no contest, entry or pick
 * stands behind it.
 */
export interface GamesPreview {
  sportEventId: string;
  contestType: PredictionContestType;
  /** The contest type definition's two facts that say how the screen is drawn. */
  entryMethod: ContestEntryMethod;
  onePickPerRound: boolean;
  /** The trial picks are the caller's own. */
  ownEntry: true;
  mode: PickEmMode | null;
  againstTheSpread: boolean;
  slate: GamePicksSlate | null;
  pickedCount: number;
  gameCount: number;
  /** A confidence setup's values run 1 to this (#2674); null outside a confidence pool. */
  confidenceCount: number | null;
  /** The confidence values a pick may carry, largest first; empty where picks carry none (#2629). */
  confidenceValues: number[];
  tiebreakerMatchId: string | null;
  /** How that match is won, which says which of its Games the guess is measured against (#4622); null while there is none. */
  tiebreakerSeriesFormat: SeriesFormat | null;
  bracket: GamePicksBracketView | null;
  games: GamePreview[];
}

/**
 * The values the entry's voided picks keep (#2674): those on a covered game postponed or moved
 * away. No other pick may take one, and none scores.
 */
function heldConfidences(week: Pick<WeekRules, 'games'> & WeekPicks): number[] {
  const played = new Set(week.games.map((game) => game.id));
  const unplayed = new Set(week.confidenceGames.filter((game) => !played.has(game.id)).map((game) => game.id));
  return [...week.predictions, ...week.voidedPredictions]
    .flatMap((prediction) => (unplayed.has(prediction.sportEventRoundMatchId) && prediction.confidence !== null ? [prediction.confidence] : []));
}

/**
 * The entry's picks on the week, of all it holds on the event: those on the week's own slot's
 * games, split into those that stand and those voided (#2016), and the games its confidence values
 * run over. A covered game cancelled after the entry gave it a value keeps its place in that range
 * (#2674), as a voided game does: its pick's value stays held and scores 0.
 */
function weekPicksOf({ weekMatchIds, confidenceRange }: Pick<WeekToWrite, 'weekMatchIds' | 'confidenceRange'>, onEvent: readonly ContestEntryRoundMatchPrediction[]): WeekPicks {
  const picks = onEvent.filter((prediction) => weekMatchIds.has(prediction.sportEventRoundMatchId));
  const valuedIds = new Set(picks.flatMap((prediction) => (prediction.confidence === null ? [] : [prediction.sportEventRoundMatchId])));
  return {
    predictions: picks.filter((prediction) => prediction.void === null),
    voidedPredictions: picks.filter((prediction) => prediction.void !== null),
    confidenceGames: [...confidenceRange.games, ...confidenceRange.cancelled.filter((game) => valuedIds.has(game.id))],
  };
}

/** The games of the week's own slots, cancelled and moved ones included (18.A0): only picks on them are the week's. */
function weekMatchIdsOf({ coverage }: Pick<EntrySlotScope, 'coverage'>, matches: readonly SportEventRoundMatchSchedule[]): ReadonlySet<string> {
  return new Set(matches.filter((match) => coversMatchRound(coverage, match)).map((match) => match.id));
}

/** Why a submit is refused, by what stops the picks passing (#4323): an entry that is out has its week closed to it. */
const SUBMIT_REFUSAL_OF_ISSUE: Record<PickIssue['kind'], PicksSubmitRefusal> = {
  [PredictionIssueKind.WEEK_INCOMPLETE]: PicksSubmitRefusal.PICKS_INCOMPLETE,
  [PredictionIssueKind.CONFIDENCE_MISSING]: PicksSubmitRefusal.CONFIDENCE_MISSING,
  [PredictionIssueKind.CONFIDENCE_INVALID]: PicksSubmitRefusal.CONFIDENCE_INVALID,
  [PredictionIssueKind.ONE_PICK_REQUIRED]: PicksSubmitRefusal.ONE_PICK_REQUIRED,
  [PredictionIssueKind.TEAM_ALREADY_USED]: PicksSubmitRefusal.TEAM_ALREADY_USED,
  [PredictionIssueKind.ENTRY_ELIMINATED]: PicksSubmitRefusal.PICKS_CLOSED,
};

/** What a missing guess that cannot be given says of the submit: nothing where the contest has no tiebreaker, or where the picks are closed and say so themselves. */
const SUBMIT_REFUSAL_OF_CLOSED_GUESS: Record<TiebreakerGuessRefusal, PicksSubmitRefusal | null> = {
  [TiebreakerGuessRefusal.NO_TIEBREAKER]: null,
  [TiebreakerGuessRefusal.PICKS_CLOSED]: null,
  [TiebreakerGuessRefusal.GAME_NOT_SET]: PicksSubmitRefusal.TIEBREAKER_NOT_SET,
  [TiebreakerGuessRefusal.LOCKED]: PicksSubmitRefusal.TIEBREAKER_LOCKED,
};

/**
 * The contest a preview's games lock as: open, and not drawn, which is how its entries will pick
 * once it opens.
 */
const OPENED_CONTEST = { status: ContestStatus.OPEN, drawnAt: undefined, leagueStatus: LeagueStatus.ACTIVE } as const;

/** A change to a week's picks, with the picks that stand after it, which its status is judged on. */
interface WeekChange {
  after: readonly WeekPrediction[];
  saves: readonly ContestEntryRoundMatchPredictionSidedWrite[];
  clearedMatchIds: readonly string[];
  tiebreakerValue?: number | null;
}

/** A game setup's rules: what a saved contest holds, and what a preview (#1612) is handed unsaved. */
type GameRules = PickEmContestRules | BracketContestRules | SurvivorContestRules;

/**
 * What a survivor week's season is read against that its entry's picks do not change (#1326):
 * the contest's weeks, the week's own slot, its field, the lives an entry has, and, when teams
 * may be picked again, how many teams the contest's events hold. Read once per request.
 */
interface SeasonFrame {
  /** The contest's covered slots in play order: which week comes before which. */
  coveredSlots: ContestWithCoverage['coveredSlots'];
  weeks: SurvivorRecords['weeks'];
  /** What the entry's settled weeks saved (#4052): a pick change never touches one. */
  savedByEntry: SurvivorRecords['savedByEntry'];
  contestSeasonSlotId: string;
  field: readonly SportEventParticipant[];
  lives: number;
  teamCount: number | null;
  sportEventIds: readonly string[];
  /** The entry's picks on those events as read before the lock, whose games and teams the lock's read need not ask for. */
  picksRead: readonly ContestEntrySeasonPrediction[];
}

/**
 * The entry's season as a survivor week reads it, from its slots and its picks on the season's
 * events: as loaded, or as they stand under its lock (#1326), so two weeks saved at once never
 * both use one team. See `loadSeason`.
 */
function seasonOf(frame: SeasonFrame, entry: Pick<ContestEntry, 'id' | 'slots'>, predictions: readonly ContestEntrySeasonPrediction[]): PredictionSeason {
  const { weeks, savedByEntry, contestSeasonSlotId, field, lives, teamCount } = frame;
  const picks = survivorPicksByEntry(predictions, weeks).get(entry.id) ?? new Map<string, never>();
  const entryWeeks = survivorWeeksOf(entry, weeks, picks, savedByEntry.get(entry.id) ?? new Map<string, never>());
  const run = survivorRun(entryWeeks, lives);
  // The week is its covered slot (18.A0): its own pick is read from the week, not the season.
  const weekIndex = entryWeeks.findIndex((week) => week.contestSeasonSlotId === contestSeasonSlotId);
  const usedTeamWeekIndexes = survivorTeamsUsedInCycle(
    entryWeeks.map((week) => (week.contestSeasonSlotId !== contestSeasonSlotId && !week.cancelled && week.submitted ? week.pickedParticipantId : null)),
    weekIndex,
    teamCount,
  );
  return {
    // Each entry week is a covered slot (#2634): a used team and the week that put the entry out
    // are named by it.
    usedTeamSlots: new Map([...usedTeamWeekIndexes].flatMap(([participantId, index]) => {
      const week = entryWeeks.at(index);
      return week === undefined ? [] : [[participantId, week.contestSeasonSlotId] as const];
    })),
    isOut: isOutBeforeSlot(frame, run.eliminatedInSlotId, contestSeasonSlotId),
    eliminatedInSlotId: run.eliminatedInSlotId,
    participantIdOf: new Map(field.map((row) => [row.id, row.participantId])),
    // Every week, so a used team or the week that put the entry out is named as the board names it.
    slotWeeks: weeks.map(({ contestSeasonSlotId: slotId, weekNumber, name, roundOfEvent }) => ({ contestSeasonSlotId: slotId, weekNumber, name, roundOfEvent })),
    outcome: run.weeks.find((week) => week.contestSeasonSlotId === contestSeasonSlotId)?.outcome ?? null,
  };
}

/** What the week that put the entry out is called, as the pick screen and board name it (#2634). */
function eliminatedWeekName(season: PredictionSeason | null): string {
  return season?.slotWeeks.find((week) => week.contestSeasonSlotId === season.eliminatedInSlotId)?.name ?? 'an earlier week';
}

/**
 * Whether a saved week's picks count against the spread (#720, #2018): a pick'em's settings say;
 * a bracket's and a survivor's picks are straight up. A pick'em with no pick'em settings breaks
 * the invariant every migration and write keeps, as `loadPickEmScoring` refuses it.
 */
function weekPickBasis(contestId: string, rules: GameRules, scoring: ContestScoring | null): GamePickBasis {
  if (rules.contestType !== ContestType.PICK_EM) return GamePickBasis.STRAIGHT_UP;
  if (scoring === null || !isPickEmScoring(scoring)) throw new PickEmRulesMissingError(contestId);
  return scoring.settings.pickBasis;
}

/**
 * What a contest's rules make of one week that needs none of the event's field: the games it
 * picks, when it closes and what its values run over. All a reopened week is judged by.
 */
interface WeekRules {
  engine: PredictionEngine;
  /** When the contest type's picks close, and are revealed: with the event, or each with its game. */
  pickWindow: PickWindow;
  contestType: PredictionContestType;
  mode: PickEmMode | null;
  sportEvent: Pick<SportEventRow, 'id' | 'status' | 'startDate'>;
  /** The timing the contest's window runs on: the event's (#721). */
  window: EventTiming;
  /** The week's games, in game-number order: cancelled games are not picked. A ranked pick'em shows them all, and picks its slate. */
  weekGames: SportEventRoundMatchSchedule[];
  /** The games the entry picks, scores and gives confidence values to: the week's slate (#2165), every week game in an unranked pool. */
  games: SportEventRoundMatchSchedule[];
  /**
   * The games a confidence week's values range over (#2674): `games` and the week's covered games
   * in its slate that were postponed or moved away, whose voided picks keep their values; and the
   * event's cancelled ones, each counted only for an entry that had given it a value.
   */
  confidenceRange: { games: SportEventRoundMatchSchedule[]; cancelled: SportEventRoundMatchSchedule[] };
  /** A ranked pick'em's slate and the polls it was set from (#2165); null in an unranked pool. */
  slate: (GamePicksSlate & { waiting: boolean; polls: ReadonlyMap<string, SeasonSlotPoll> }) | null;
}

/**
 * What a game setup's rules make of one event, whether the contest is saved or only previewed
 * (#1612): one computation, so a preview can never show a rule the saved week no longer has.
 */
interface WeekSetup extends WeekRules {
  againstTheSpread: boolean;
  /** The event's field, and each row's seed as a reseeded bracket and the upset bonus read it. */
  field: SportEventParticipant[];
  seedOf: Map<string, number | null>;
  /** The field rows withdrawn after the draw (#704): a pick of one made before stands, and loses. */
  withdrawn: Set<string>;
  /** A bracket's first-round sides a play-in feeds (10h.2f.2), each picked as its seat; empty for any other contest type. */
  fedSeats: FedSeat[];
  /** A bracket's teams seated to enter a reseeded round on no match of it (#2749); empty for any other contest type. */
  reseedByes: ReseedBye[];
  /** The game whose total points the tiebreaker guesses, among the week's games: the slot's, in or out of the slate. */
  tiebreakerGame: SportEventRoundMatchSchedule | null;
}

/** How an entry's picks for a week came out: each pick's outcome by match id, and what they add up to. */
interface WeekScore extends Pick<PicksScore, 'picks'> {
  points: number | null;
  maxPossiblePoints: number | null;
}

/** The entry's picks on one week, as loaded or as its lock read them (`weekPicksOf`). */
interface WeekPicks {
  /** Its picks on the week's games that stand. */
  predictions: ContestEntryRoundMatchPrediction[];
  /** Its picks voided because their game was postponed or moved away (#2016): they count for nothing. */
  voidedPredictions: ContestEntryRoundMatchPrediction[];
  /** The games a confidence week's values run over for this entry (#2674). */
  confidenceGames: SportEventRoundMatchSchedule[];
}

/**
 * What a change to a week is written and judged by under the entry's lock (`writeWeek`), and all a
 * reopen loads. It holds no picks: the lock reads those.
 */
interface WeekToWrite extends Pick<WeekRules, 'engine' | 'pickWindow' | 'window' | 'games' | 'confidenceRange'> {
  sportEvent: Pick<SportEventRow, 'id'>;
  contest: Pick<Contest, 'id'>;
  /** The covered slot whose entry row holds the week's status and tiebreaker (#2016). */
  entrySlotId: string;
  /** The rules and tiebreaker the week is checked by; a reopen reads no scoring. */
  configuration: ContestGamePickRules | null;
  entry: ContestEntry;
  weekMatchIds: ReadonlySet<string>;
  /** The entry's other weeks, for a contest type that reads them (survivor); else null. */
  season: PredictionSeason | null;
  /** What its season is read against, so the lock can read it again (#1326); null with no season. */
  seasonFrame: SeasonFrame | null;
  now: Date;
}

/** What says whether a week's picks pass (`findWeekIssues`). */
type WeekChecks = Pick<WeekToWrite, 'engine' | 'configuration' | 'games' | 'season'> & WeekPicks;

/** What a refused week names (`weekIssueError`). */
type WeekRefusalFacts = Pick<WeekToWrite, 'entry' | 'season'> & Pick<WeekPicks, 'confidenceGames'>;

/** What a pick screen shows of one entry's week (`buildView`). */
interface PickPageWeek extends WeekSetup, WeekPicks, Pick<WeekToWrite, 'entrySlotId' | 'season' | 'now'> {
  contest: ContestWithDraw;
  /** The rules and tiebreaker, with the scoring the shown picks' points are worked out by. */
  configuration: ContestScoringSetup | null;
  /** The covered slot the entry's row is for: its Season slot is what a week's scores are read by, its lock what a week is missed by. */
  coveredSlot: ContestWeek['coveredSlot'];
  /** Whether the week has settled (#4064): its picks then show what settlement saved, and nothing is scored again. */
  settled: boolean;
  entry: ContestEntry;
  /** Whether the viewer owns the entry's team. */
  ownEntry: boolean;
}

/** A pick save's week: what its change is judged and written by, and the screen it answers with. */
interface SaveWeek extends PickPageWeek, Pick<WeekToWrite, 'weekMatchIds' | 'seasonFrame'> {}

/** A submit's week: a save's, and what the receipt of it is sent from (#1201). */
interface SubmitWeek extends SaveWeek {
  sportEvent: SportEvent;
  entry: ContestEntryWithSquad;
  /** The active memberships of the entry's squad: whose entry it is, and who gets its receipt (#2600). */
  squadMemberships: SquadMembership[];
}

/** What decides whether the viewer may change the entry's picks for the week (`weekPicksRefusal`). */
type PickWindowWeek = Pick<PickPageWeek, 'contest' | 'pickWindow' | 'window' | 'weekGames' | 'games' | 'slate' | 'configuration' | 'tiebreakerGame' | 'season' | 'predictions' | 'entry' | 'entrySlotId' | 'ownEntry' | 'sportEvent' | 'now'>;

/** What decides when the tiebreaker is revealed: its game's pick. */
type TiebreakerWindow = Pick<PickPageWeek, 'tiebreakerGame' | 'pickWindow' | 'contest' | 'window' | 'now'>;

/** What decides which teams the entry may pick: the withdrawn, and a survivor's used ones. */
type TeamPickRules = Pick<PickPageWeek, 'withdrawn' | 'season'>;

/** What decides which picks stand: the teams each game offers the entry. */
type PickedGames = Pick<WeekSetup, 'engine' | 'games' | 'seedOf' | 'withdrawn' | 'fedSeats' | 'reseedByes'>;

/** One contest week as a request's address names it, found and checked, before its entry or anything of its event is read. */
interface AddressedWeek {
  contest: ContestWithDraw;
  slot: ContestWeek;
}

/** A game-picked contest's week: its covered slot, and the games and window that slot stands for. */
interface ContestWeek {
  typeDefinition: PredictionContestTypeDefinition;
  scope: EntrySlotScope;
  coveredSlot: ContestWithCoverage['coveredSlots'][number];
}

/**
 * The picks a change writes, given the picks that stand before it. One sent with no confidence
 * value keeps the value the entry's pick on the game holds; a first pick on a game takes the
 * highest of `confidenceValues` no other pick holds, which the member may then change. A value is
 * used once, so one sent with a value another pick holds exchanges the two: that pick takes the
 * value this one held, or none, and is written too. A pick that can no longer change
 * (`canGiveUp`), and one the change itself sends a value for, keeps its own.
 */
function changedPicks(
  changes: readonly GamePickChange[],
  standing: readonly WeekPrediction[],
  week: {
    /** The values a pick of the week may carry, largest first; none where picks carry none. */
    confidenceValues: readonly number[];
    canGiveUp: (sportEventRoundMatchId: string) => boolean;
  },
): ContestEntryRoundMatchPredictionWrite[] {
  const held = new Map(standing.map((pick) => [pick.sportEventRoundMatchId, pick.confidence]));
  const given = new Set(changes.filter((pick) => pick.confidence !== undefined).map((pick) => pick.sportEventRoundMatchId));
  const exchanged = new Set<string>();
  for (const { sportEventRoundMatchId, confidence } of changes) {
    if (confidence === undefined) continue;
    const holder = confidence === null ? undefined : standing.find((each) => (
      !given.has(each.sportEventRoundMatchId) && held.get(each.sportEventRoundMatchId) === confidence && week.canGiveUp(each.sportEventRoundMatchId)
    ));
    if (holder !== undefined) {
      held.set(holder.sportEventRoundMatchId, held.get(sportEventRoundMatchId) ?? null);
      exchanged.add(holder.sportEventRoundMatchId);
    }
    held.set(sportEventRoundMatchId, confidence);
  }
  // After the values asked for, so a first pick never takes one the same change names.
  for (const { sportEventRoundMatchId } of changes) {
    if (held.has(sportEventRoundMatchId)) continue;
    const taken = new Set(held.values());
    held.set(sportEventRoundMatchId, week.confidenceValues.find((value) => !taken.has(value)) ?? null);
  }
  const sent = new Set(changes.map((pick) => pick.sportEventRoundMatchId));
  return [...changes, ...standing.filter((pick) => exchanged.has(pick.sportEventRoundMatchId) && !sent.has(pick.sportEventRoundMatchId))]
    .map(({ sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId }) => ({
      sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId, confidence: held.get(sportEventRoundMatchId) ?? null,
    }));
}

/**
 * A pick with the number of the side it picks (#2046): the side its game's predicted sides put its
 * team on, which in a bracket's later game the entry's earlier picks decide.
 */
function withPickedSide(pick: ContestEntryRoundMatchPredictionWrite, sides: ReadonlyMap<string, PredictedSides>): ContestEntryRoundMatchPredictionSidedWrite {
  const sideNumber = predictedSideOf(sides.get(pick.sportEventRoundMatchId), holderOf(pick));
  // A saved pick whose team or seat its game does not offer is refused before it is written.
  if (sideNumber === null) throw new Error(`Game ${pick.sportEventRoundMatchId} does not offer pick ${holderIdOf(holderOf(pick))}.`);
  return { ...pick, sideNumber };
}

/**
 * Why an entry may not pick a team its game offers: withdrawn after the draw (#704), or used in
 * another week of a survivor season (#719). Null when it may. The one rule a pick screen's sides
 * and a save both ask.
 */
function teamPickRefusal({ withdrawn, season }: TeamPickRules, sportEventParticipantId: string): GameSidePickRefusal | null {
  if (withdrawn.has(sportEventParticipantId)) return GameSidePickRefusal.TEAM_WITHDRAWN;
  return usedSlotIdOf(season, sportEventParticipantId) === null ? null : GameSidePickRefusal.TEAM_USED;
}

/** The covered slot of the other week a survivor entry used the team in; null for a team it has not used, and outside a survivor pool. */
function usedSlotIdOf(season: PredictionSeason | null, sportEventParticipantId: string): string | null {
  const participantId = season?.participantIdOf.get(sportEventParticipantId);
  return participantId === undefined ? null : season?.usedTeamSlots.get(participantId) ?? null;
}

/** What a side says of the entry's picking it: why not, and the week its team was used in. */
function sidePickRefusal(rules: TeamPickRules, team: GamePickTeam | null): Pick<GamePickSide, 'pickRefusal' | 'usedInSlot'> {
  const pickRefusal = team === null ? null : teamPickRefusal(rules, team.sportEventParticipantId);
  if (team === null || pickRefusal !== GameSidePickRefusal.TEAM_USED) return { pickRefusal, usedInSlot: null };
  const slotId = usedSlotIdOf(rules.season, team.sportEventParticipantId);
  const week = rules.season?.slotWeeks.find((each) => each.contestSeasonSlotId === slotId);
  return { pickRefusal, usedInSlot: week === undefined ? null : { contestSeasonSlotId: week.contestSeasonSlotId, name: week.name } };
}

/**
 * One game as a pick screen draws it, for a saved entry's week and a setup's preview alike: when
 * it kicks off, its real and predicted sides (a bracket's from the picks before it), whether its
 * pick is closed for the contest given, an opened one for a preview, and what the viewer may pick
 * on it.
 */
function gameRow(
  setup: Pick<WeekSetup, 'pickWindow' | 'sportEvent' | 'window' | 'games' | 'fedSeats' | 'slate' | 'withdrawn' | 'againstTheSpread'>,
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueStatus'>,
  teams: TeamLookup,
  match: SportEventRoundMatchSchedule,
  sides: PredictedSides | undefined,
  /** The viewer's own picking: whether the week takes their changes, and the season of a survivor entry. */
  picking: { takesChanges: boolean; season: PredictionSeason | null },
  now: Date,
): Omit<GamePreview, 'pick' | 'revealed'> {
  const shownSides = sides ?? realSides(match);
  const locked = !areMatchPicksOpen(setup.pickWindow, contest, setup.window, match, now);
  const inSlate = setup.games.some((game) => game.id === match.id);
  const canPick = picking.takesChanges && !locked && inSlate;
  const { isNeutralSite, sides: weekSides } = weekGameSidesOf(match)(teams.byField);
  return {
    match,
    ...weekGameKickoff(match, setup.sportEvent.startDate),
    isNeutralSite,
    sides: weekSides.map((side) => {
      const predicted = predictedOn(shownSides, side.sideNumber);
      const fedSeat = predicted?.kind === PickHolderKind.FED_SEAT ? setup.fedSeats.find((seat) => seat.seasonSeatId === predicted.seasonSeatId) : undefined;
      const matchSide = match.sides.find((each) => each.sideNumber === side.sideNumber);
      const predictedTeam = teams.byField(predicted === null ? null : pickedTeamOf(predicted, setup.games, setup.fedSeats));
      return {
        ...side,
        // A fed seat's team is the one that came through it, once its play-in is final (10h.2f.2).
        predictedTeam,
        predictedFedSeat: fedSeat === undefined ? null : {
          seasonSeatId: fedSeat.seasonSeatId,
          seedNumber: fedSeat.seed,
          candidates: fedSeat.candidateParticipantIds.flatMap((participantId) => teams.byParticipant(participantId) ?? []),
        },
        spread: setup.againstTheSpread ? sideSpread(match, side.sideNumber) : null,
        pollRank: setup.slate === null ? null : pollRankOf(setup.slate.polls, match, matchSide?.sportEventParticipantId ?? null),
        // Asked only where the viewer could pick: on another team's entry it would show picks not yet revealed. A fed seat is picked as a seat.
        ...sidePickRefusal({ withdrawn: setup.withdrawn, season: picking.season }, canPick && fedSeat === undefined ? predictedTeam : null),
      };
    }),
    locksAt: matchPickLocksAt(setup.pickWindow, setup.window, match),
    locked,
    inSlate,
    canPick,
  };
}

/** A ranked pick'em's top N (#2165); null for an unranked pick'em and every other contest type. */
function rankedTopNOf(rules: GameRules): number | null {
  return rules.contestType === ContestType.PICK_EM ? rules.rankedTopN : null;
}

/** A week's slate as the pick screen reads it (#2165): its top N, and when its poll set it. */
function slateView(slate: WeekSetup['slate']): GamePicksSlate | null {
  return slate === null ? null : { rankedTopN: slate.rankedTopN, setAt: slate.setAt };
}

/** Owns a prediction entry's game picks: reading the week, saving, clearing and submitting. */
export class PredictionService {
  constructor(private readonly deps: PredictionServiceDeps) {}

  /**
   * The event's games with the entry's picks on them. Anyone the route lets in (members of the
   * contest's league) may read any entry; another team's pick shows only once its game is revealed.
   */
  async getGamePicks(input: GamePicksInput): Promise<GamePicksView> {
    return this.buildView(await this.weekForPickPage(input));
  }

  /**
   * Saves picks on the event's games, all or none. Refused for another team's entry, outside the
   * pick window, for a game not in the event or already started, for a team not in its game, and
   * for a confidence value the pool does not allow. See the class comment for the week's status.
   * The answer says whether this save sent a submitted week back to DRAFT, so a screen never
   * works it out from the status before and after.
   * An entry's new name sent with them is saved by its owner in the same unit of work (#4313).
   * Don't use for: renaming an entry with no picks screen, or a roster contest's tiebreaker. Use
   * `ContestService.updateEntry`.
   */
  async saveGamePicks(input: SaveGamePicksInput): Promise<SavedGamePicksView> {
    const context = await this.weekForSave(input);
    this.assertCanChange(context, input.actorUserId);
    if (input.tiebreakerValue !== undefined) this.assertTiebreakerTaken(context, input.tiebreakerValue);

    const gamesById = new Map(context.games.map((game) => [game.id, game]));
    if (context.contest.typeDefinition.onePickPerRound) {
      const perRound = new Map<number, number>();
      for (const pick of input.picks) {
        const round = gamesById.get(pick.sportEventRoundMatchId)?.roundNumber ?? 0;
        perRound.set(round, (perRound.get(round) ?? 0) + 1);
      }
      const crowded = [...perRound.values()].find((count) => count > 1);
      if (crowded !== undefined) throw selectionErrors.onePickRequired(context.entry.id, crowded);
    }
    for (const pick of input.picks) {
      const game = gamesById.get(pick.sportEventRoundMatchId);
      if (!game) throw this.gameNotPickedError(context, pick.sportEventRoundMatchId);
      this.assertGameOpen(context, game);
      // A team withdrawn after the draw (#704) is in no game: an earlier pick of it stands, a new one can't.
      if (pick.sportEventParticipantId !== null && teamPickRefusal(context, pick.sportEventParticipantId) === GameSidePickRefusal.TEAM_WITHDRAWN) {
        throw selectionErrors.teamNotInGame(pick.sportEventParticipantId, game.id);
      }
      this.assertFedSidePickedBySeat(context, pick);
    }

    // Judged against the picks as they stand under the entry's lock (#1268). A saved pick must
    // name a team its game offers the entry, its earlier picks included; a pick already saved
    // that no longer does (a bracket pick that followed from a changed one) is cleared. The team
    // is checked before the pick's confidence value, as it always was (#716).
    const asked = new Set(input.picks.map((pick) => pick.sportEventRoundMatchId));
    const { after, returnedToDraft, written } = await this.writeWeek(context, (current) => {
      const picks = changedPicks(input.picks, current.predictions, {
        confidenceValues: this.confidenceValues(current),
        canGiveUp: (matchId) => {
          const game = gamesById.get(matchId);
          return game !== undefined && areMatchPicksOpen(current.pickWindow, current.contest, current.window, game, current.now);
        },
      });
      const changed = new Set(picks.map((pick) => pick.sportEventRoundMatchId));
      const resolved = this.resolvePicks(current, [
        ...current.predictions.filter((prediction) => !changed.has(prediction.sportEventRoundMatchId)),
        ...picks,
      ]);
      const refused = resolved.stranded.find((pick) => asked.has(pick.sportEventRoundMatchId));
      if (refused) throw selectionErrors.teamNotInGame(holderIdOf(holderOf(refused)), refused.sportEventRoundMatchId);
      for (const pick of picks) this.assertTeamUnused(current, pick, resolved.kept);
      // The week's one pick stands once its game locks (survivor), so no other can replace it.
      const lockedPick = this.lockedOnlyPick(current);
      if (this.weekPicksRefusal(current) === SlotPicksRefusal.PICK_LOCKED && lockedPick !== null) throw selectionErrors.gameStarted(lockedPick.sportEventRoundMatchId);
      // A pick this change clears (its team no longer in the game) is cleared only while its game is open.
      for (const pick of resolved.stranded) {
        const game = gamesById.get(pick.sportEventRoundMatchId);
        if (game && !asked.has(game.id)) this.assertGameOpen(current, game);
      }
      for (const pick of picks) {
        if (!current.engine.acceptsConfidence({
          configuration: current.configuration?.rules,
          confidence: pick.confidence,
          confidenceCount: current.confidenceGames.length,
        })) {
          throw selectionErrors.confidenceInvalid(current.mode === PickEmMode.CONFIDENCE
            ? `A confidence value is a whole number from 1 to ${String(current.confidenceGames.length)}, the week's number of games, a voided one included`
            : 'This pool\'s picks carry no confidence value');
        }
      }
      return {
        after: resolved.kept,
        saves: picks.filter((pick) => !resolved.stranded.includes(pick)).map((pick) => withPickedSide(pick, resolved.sides)),
        clearedMatchIds: resolved.stranded.map((pick) => pick.sportEventRoundMatchId),
        tiebreakerValue: input.tiebreakerValue,
      };
    });
    const named = await this.withEntryName(after, input.entryName);
    this.deps.logger?.info(
      { action: 'prediction.save', data: { contestId: context.contest.id, entryId: context.entry.id, sportEventId: context.sportEvent.id, pickCount: input.picks.length, clearedCount: written?.clearedMatchIds.length ?? 0 } },
      'Saved game picks for one event of a contest entry',
    );
    return { ...(await this.buildView(named)), returnedToDraft };
  }

  /**
   * Submits the entry's picks for the event once every game is picked and the pool's confidence
   * values are valid, before the event's first kickoff. The entry's name and the week's tiebreaker
   * sent with it are saved with it, all or none (#4313), and the week is judged with that
   * tiebreaker. Submitting a submitted week leaves it submitted: a name or tiebreaker sent is
   * saved under a save's rules, and nothing else changes.
   */
  async submitGamePicks(input: SubmitGamePicksInput): Promise<GamePicksView> {
    const context = await this.weekForSubmit(input);
    this.assertOwner(context, input.actorUserId);
    if (
      isEntrySubmittedOn(context.entry, context.entrySlotId)
      && input.entryName === undefined && input.tiebreakerValue === undefined
    ) {
      return this.buildView(context);
    }
    this.assertWeekTakesChanges(context);
    if (input.tiebreakerValue !== undefined) this.assertTiebreakerTaken(context, input.tiebreakerValue);
    // A ranked week awaiting its poll has no games to pick yet, so nothing to submit (#2165).
    if (context.slate?.waiting === true) throw selectionErrors.slateNotSet(context.sportEvent.id);

    // Judged against the picks as they stand under the entry's lock (#1268), so a clear or a
    // change that committed while this submit waited is judged too. What follows a submit
    // (#1466) is written with it.
    const followUps = await this.weekStatusChanged(context, ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED);
    const { written, week } = await this.deps.gamePicks.save({
      contestEntryId: context.entry.id,
      sportEventId: context.sportEvent.id,
      contestSeasonSlotId: context.entrySlotId,
      ...this.lockedSeason(context),
      at: context.now,
      decide: (locked) => {
        const current = this.withLockedWeek(context, locked);
        const { tiebreakerValue } = input;
        // Submitted already, or by a submit that committed while this one waited: only a tiebreaker sent is left to write.
        if (isEntrySubmittedOn(current.entry, current.entrySlotId)) {
          return tiebreakerValue === undefined ? null : { saves: [], clearedMatchIds: [], slotStatus: null, tiebreakerValue };
        }
        const issue = this.findWeekIssues(current, current.predictions, tiebreakerValue ?? contestEntrySlotTiebreaker(current.entry, current.entrySlotId)).at(0);
        if (issue) {
          this.deps.logger?.warn(
            { action: 'prediction.submit.refused', data: { entryId: current.entry.id, issue: issue.kind } },
            'Refused to submit a week its picks do not pass',
          );
          throw this.weekIssueError(current, issue);
        }
        return { saves: [], clearedMatchIds: [], slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), tiebreakerValue, jobs: followUps.jobs };
      },
    });
    const submitted = await this.withEntryName(this.withLockedWeek(context, week), input.entryName);
    const view = await this.buildView(submitted);
    if (written?.slotStatus == null) return view;
    this.deps.logger?.info(
      { action: 'prediction.submit.submitted', data: { contestId: context.contest.id, entryId: context.entry.id, sportEventId: context.sportEvent.id, contestSeasonSlotId: context.entrySlotId } },
      'Submitted a contest entry\'s game picks for one event',
    );
    followUps.queued();
    // The receipt is sent from the week already loaded, not read again (#1201).
    await this.deps.receipts?.gamePicksSubmitted(view, { contest: submitted.contest, entry: submitted.entry, sportEvent: submitted.sportEvent, squadMemberships: submitted.squadMemberships });
    return view;
  }

  /**
   * Voids the picks on the event's games the feed postponed or moved to another slot (#2016), in
   * every pool that voids them, in one write with its follow-up jobs and one
   * `REOPEN_VOIDED_ENTRY_WEEKS` job per contest it voided in (#2916), which sends that contest's
   * weeks the void left short back to DRAFT. The void job's handler: a pick already voided is left
   * alone, so running it again voids nothing and queues nothing. A fixed number of statements,
   * however many contests the games' picks are in.
   */
  async voidUnplayedGamePicks(sportEventId: string): Promise<{ voidedCount: number; contestCount: number }> {
    const voids = (await this.deps.eventGames.gamesOutOfSlot(sportEventId)).map(({ sportEventRoundMatchId, reason }) => ({ sportEventRoundMatchId, reason }));
    if (voids.length === 0) return { voidedCount: 0, contestCount: 0 };
    const contestIds = await this.deps.predictions.findContestsToVoid(voids.map((each) => each.sportEventRoundMatchId), this.deps.contestTypeDefinitions.allDefinitions().filter((definition) => definition.voidsPicksOfUnplayedGames).map((definition) => definition.code));
    if (contestIds.length === 0) return { voidedCount: 0, contestCount: 0 };
    // The event's row before the void's first write: a void ends by moving its results version (#3113).
    await this.deps.eventRows.lockForWrite([sportEventId]);
    const reopens = await this.deps.domainEvents.collectEach(
      contestIds.map((contestId) => ({ type: DomainEventType.GAME_PICKS_VOIDED, sportEventId, contestId })),
      (event) => event.contestId,
    );
    const voided = await this.deps.predictions.voidOnMatches(voids, contestIds, this.now(), (voidedContestIds) => reopens.jobsFor(voidedContestIds));
    if (voided.length === 0) return { voidedCount: 0, contestCount: 0 };
    reopens.queued();
    // A void changes what the event's boards count, whether or not a week moves (#2016): a new version of its results.
    await this.deps.eventResults.record([], [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }]);
    const contestCount = new Set(voided.map((pick) => pick.contestId)).size;
    this.deps.logger?.info(
      { action: 'prediction.voided', data: { sportEventId, voidedCount: voided.length, contestCount } },
      'Voided the picks on games postponed or moved to another slot',
    );
    return { voidedCount: voided.length, contestCount };
  }

  /**
   * Sends the contest's submitted weeks a void on the event's games left short back to DRAFT while
   * their picks are open (#2916), so their reminders ask for a new pick. After a week's first
   * kickoff a void leaves it as it is: a voided survivor pick survives it, and uses up no team. The
   * weeks looked at are those of every voided pick of the contest on these games, not only the
   * latest void's, so a run that takes over from one that stopped part way reopens the weeks it did
   * not reach, and a run again reopens nothing.
   */
  async reopenVoidedEntryWeeks(sportEventId: string, contestId: string): Promise<{ reopenedCount: number }> {
    const outOfSlot = await this.deps.eventGames.gamesOutOfSlot(sportEventId);
    if (outOfSlot.length === 0) return { reopenedCount: 0 };
    const reached = await this.deps.predictions.findVoidedOnMatches(outOfSlot.map((each) => each.sportEventRoundMatchId), contestId);
    // Each week a void reached is its own slot's (#2016, 18.A0): one reopen per entry and slot.
    const seasonSlotOfMatch = new Map(outOfSlot.map((game) => [game.sportEventRoundMatchId, game.seasonSlotId]));
    const slotsByEntry = new Map<string, Set<string>>();
    for (const pick of reached) {
      const seasonSlotId = seasonSlotOfMatch.get(pick.sportEventRoundMatchId);
      if (seasonSlotId !== undefined) slotsByEntry.set(pick.contestEntryId, (slotsByEntry.get(pick.contestEntryId) ?? new Set<string>()).add(seasonSlotId));
    }
    let reopenedCount = 0;
    for (const [contestEntryId, seasonSlotIds] of slotsByEntry) {
      for (const seasonSlotId of seasonSlotIds) {
        if (await this.reopenVoidedWeek(contestEntryId, seasonSlotId)) reopenedCount += 1;
      }
    }
    return { reopenedCount };
  }

  /**
   * Sends the entry's submitted week on the Season slot back to DRAFT when its voided picks leave
   * it short, before its first kickoff. A contest that does not cover the slot, or ended before it
   * (#4625), has no such week.
   */
  private async reopenVoidedWeek(contestEntryId: string, seasonSlotId: string): Promise<boolean> {
    const entry = await this.deps.entries.findById(contestEntryId);
    const contest = entry === null ? null : await this.deps.contests.findWithCoverageById(entry.contestId);
    const covered = contest === null ? undefined : slotsPlayed(contest.coveredSlots).find((slot) => slot.seasonSlotId === seasonSlotId);
    const contestSeasonSlotId = contest === null || covered === undefined ? null : entrySlotOfCoveredSlot(contest, covered.contestSeasonSlotId);
    if (entry === null || contest === null || contestSeasonSlotId === null) return false;
    // A week not submitted has nothing to reopen, so its games are not read.
    if (!isEntrySubmittedOn(entry, contestSeasonSlotId)) return false;
    const context = await this.weekForReopen(contest, contestSeasonSlotId, entry);
    if (hasSportEventStarted(context.window, context.now)) return false;
    const { returnedToDraft } = await this.writeWeek(context, (current) => ({ after: current.predictions, saves: [], clearedMatchIds: [] }));
    return returnedToDraft;
  }

  /**
   * Writes the change `plan` makes to the week as it stands under the entry's lock (#1268), and
   * the week's status after it; `plan` answers null when there is nothing to write. Before the
   * first kickoff a submitted week whose picks no longer pass goes back to DRAFT; after it, the
   * change must keep the week valid. Answers with the week as the change left it, the change
   * written, and whether it sent the week back to DRAFT: the one place that is decided.
   */
  private async writeWeek<Week extends WeekToWrite>(
    context: Week,
    plan: (current: Week & WeekPicks) => WeekChange | null,
  ): Promise<{ after: Week & WeekPicks; returnedToDraft: boolean; written: ContestEntryRoundMatchPredictionChange | null }> {
    // The one status a change can move a week to is back to DRAFT, so its follow-ups are collected
    // before the write and written only if the week moves.
    const followUps = await this.weekStatusChanged(context, ContestEntryStatus.SUBMITTED, ContestEntryStatus.DRAFT);
    const { written, week } = await this.deps.gamePicks.save({
      contestEntryId: context.entry.id,
      sportEventId: context.sportEvent.id,
      contestSeasonSlotId: context.entrySlotId,
      ...this.lockedSeason(context),
      at: context.now,
      decide: (locked) => {
        const current = this.withLockedWeek(context, locked);
        const change = plan(current);
        if (change === null) return null;
        const submitted = isEntrySubmittedOn(current.entry, current.entrySlotId);
        const tiebreakerValue = change.tiebreakerValue === undefined ? contestEntrySlotTiebreaker(current.entry, current.entrySlotId) : change.tiebreakerValue;
        const issue = this.findWeekIssues(current, change.after, tiebreakerValue).at(0);
        let slotStatus: ContestEntryStatusMove | null = null;
        if (submitted && issue) {
          if (hasSportEventStarted(current.window, current.now)) {
            throw this.weekIssueError(current, issue);
          }
          slotStatus = contestEntryStatusMoveTo(ContestEntryStatus.DRAFT);
        }
        return { saves: change.saves, clearedMatchIds: change.clearedMatchIds, slotStatus, tiebreakerValue: change.tiebreakerValue, jobs: slotStatus ? followUps.jobs : [] };
      },
    });
    const returnedToDraft = written?.slotStatus?.to === ContestEntryStatus.DRAFT;
    if (returnedToDraft) {
      this.deps.logger?.info(
        { action: 'prediction.returnedToDraft', data: { entryId: context.entry.id, sportEventId: context.sportEvent.id, contestSeasonSlotId: context.entrySlotId } },
        'Sent a submitted week back to draft after a change it no longer passes',
      );
    }
    if (written?.slotStatus) followUps.queued();
    return { after: this.withLockedWeek(context, week), returnedToDraft, written };
  }

  /**
   * The follow-ups of the week's status moving `from` → `to`, for its write to carry (#1946). This
   * is collected on every pick save, before the write knows whether the week moves, so the
   * handlers of `CONTEST_ENTRY_SLOT_STATUS_CHANGED` must stay read-free: a read there would run
   * on every save a member makes.
   */
  private weekStatusChanged(context: Pick<WeekToWrite, 'contest' | 'entry' | 'entrySlotId'>, from: ContestEntryStatus, to: ContestEntryStatus): Promise<JobsForWrite> {
    return this.deps.domainEvents.collect({
      type: DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED,
      contestEntrySlot: { contestId: context.contest.id, contestEntryId: context.entry.id, contestSeasonSlotId: context.entrySlotId },
      from,
      to,
    });
  }

  /** A survivor week's season events, for the lock to read its other weeks too (#1326); none in the other pools. */
  private lockedSeason(context: Pick<WeekToWrite, 'seasonFrame'>): Pick<ContestEntryRoundMatchPredictionSave, 'season'> {
    return context.seasonFrame === null ? {} : { season: context.seasonFrame };
  }

  /** The week loaded, with the entry's picks and its row for the slot as read under its lock. */
  private withLockedWeek<Week extends WeekToWrite>(context: Week, week: LockedPredictionWeek): Week & WeekPicks {
    // A season read under the lock holds every slot of the entry's; else only the week's is new.
    const otherSlots = (week.season?.slots ?? context.entry.slots).filter((slot) => slot.contestSeasonSlotId !== context.entrySlotId);
    const entry = { ...context.entry, slots: week.slot === null ? otherSlots : [...otherSlots, week.slot] };
    return {
      ...context,
      entry,
      // The entry's other weeks as they stand under the lock (#1326): a week saved or submitted
      // while this change waited is counted, so the two never both use one team.
      season: context.seasonFrame === null || week.season === null ? context.season : seasonOf(context.seasonFrame, entry, week.season.predictions),
      // The lock reads the entry's picks on the whole event: the week's are those on its own games.
      ...weekPicksOf(context, week.predictions),
    };
  }

  /**
   * The week with the entry's new name, saved by its owner (#4313) once the week's own write holds
   * the entry's lock; as it was when no name was sent.
   */
  private async withEntryName<Week extends Pick<PickPageWeek, 'contest' | 'entry'>>(week: Week, name: string | undefined): Promise<Week> {
    const renamed = await saveEntryDetails(this.deps.entryDetails, week.contest, week.entry.id, { name });
    return renamed === null ? week : { ...week, entry: { ...week.entry, name: renamed.name } };
  }

  /**
   * Refuses a guess the week cannot take (#2018): one `tiebreakerRefusal` gives a reason against, or
   * one outside the range. A null sent to a contest with no tiebreaker clears nothing, so it stands.
   */
  private assertTiebreakerTaken(context: PickWindowWeek, guess: number | null): void {
    const tiebreaker = context.configuration?.tiebreaker ?? null;
    const issue = tiebreakerGuessIssue(tiebreaker, guess);
    switch (this.tiebreakerRefusal(context)) {
      case TiebreakerGuessRefusal.NO_TIEBREAKER:
        if (issue === 'NOT_TAKEN') throw selectionErrors.tiebreakerNotTaken(context.entry.id);
        return;
      case TiebreakerGuessRefusal.PICKS_CLOSED:
        // The week's own refusal says more than the tiebreaker's.
        this.assertWeekTakesChanges(context);
        return;
      case TiebreakerGuessRefusal.GAME_NOT_SET:
        throw selectionErrors.tiebreakerGameNotSet(context.entry.id);
      case TiebreakerGuessRefusal.LOCKED:
        throw selectionErrors.tiebreakerLocked(context.entry.id);
      case null:
        if (issue === 'OUT_OF_RANGE' && tiebreaker !== null) throw selectionErrors.tiebreakerOutOfRange(context.entry.id, tiebreaker);
    }
  }

  /** The refusal for the first thing stopping a week's picks from passing. */
  private weekIssueError(context: WeekRefusalFacts, issue: PredictionIssue): CodedError {
    switch (issue.kind) {
      case PredictionIssueKind.WEEK_INCOMPLETE:
        return selectionErrors.weekIncomplete(context.entry.id, issue.pickedCount, issue.gameCount);
      case PredictionIssueKind.CONFIDENCE_MISSING:
      case PredictionIssueKind.CONFIDENCE_INVALID:
        return selectionErrors.confidenceInvalid(
          `Entry ${context.entry.id}'s confidence values must be 1 to ${String(context.confidenceGames.length)}, each used once, a value a voided pick keeps included`,
        );
      case PredictionIssueKind.TIEBREAKER_MISSING:
        return selectionErrors.tiebreakerMissing(context.entry.id);
      case PredictionIssueKind.ONE_PICK_REQUIRED:
        return selectionErrors.onePickRequired(context.entry.id, issue.pickedCount);
      case PredictionIssueKind.TEAM_ALREADY_USED:
        return selectionErrors.teamAlreadyUsed(context.entry.id, issue.sportEventParticipantId);
      case PredictionIssueKind.ENTRY_ELIMINATED:
        return selectionErrors.entryEliminated(context.entry.id, eliminatedWeekName(context.season));
    }
  }

  /**
   * Everything stopping the week being submitted: the engine's issues, and a missing guess when
   * the contest has a tiebreaker (#2018), whatever the contest type.
   */
  private findWeekIssues(context: WeekChecks, predictions: readonly WeekPrediction[], tiebreakerValue: number | null): PredictionIssue[] {
    const issues = this.findPickIssues(context, predictions);
    const tiebreaker = context.configuration?.tiebreaker ?? null;
    return tiebreaker !== null && tiebreakerValue === null
      ? [...issues, { kind: PredictionIssueKind.TIEBREAKER_MISSING }]
      : issues;
  }

  /** The confidence values a pick of the week may carry, largest first: without those voided picks keep, nor those `lockedConfidences` names. */
  private confidenceValues(context: WeekChecks, lockedConfidences: readonly number[] = []): number[] {
    return context.engine.confidenceValues({
      configuration: context.configuration?.rules,
      confidenceCount: context.confidenceGames.length,
      heldConfidences: [...heldConfidences(context), ...lockedConfidences],
    });
  }

  /** What stops the week's picks being submitted, by the engine's rules: never the tiebreaker, which the submit can carry. */
  private findPickIssues(context: WeekChecks, predictions: readonly WeekPrediction[]): PickIssue[] {
    return context.engine.findWeekIssues({
      configuration: context.configuration?.rules,
      gameMatchIds: context.games.map((game) => game.id),
      predictions,
      confidenceCount: context.confidenceGames.length,
      heldConfidences: heldConfidences(context),
      season: context.season,
    });
  }

  /**
   * A survivor pick names a team the entry has not picked in another week it submitted, nor in
   * another round of this event (#785) among the picks that stand after the change.
   */
  private assertTeamUnused(context: Pick<PickPageWeek, 'entry' | 'season' | 'withdrawn'>, pick: WeekPrediction, standing: readonly WeekPrediction[]): void {
    // A seat pick is a bracket's only (`assertFedSidePickedBySeat`); survivor reads teams.
    const { sportEventParticipantId } = pick;
    if (context.season === null || sportEventParticipantId === null) return;
    const usedInAnotherRound = standing.some((other) => other.sportEventRoundMatchId !== pick.sportEventRoundMatchId
      && other.sportEventParticipantId === sportEventParticipantId);
    if (usedInAnotherRound || teamPickRefusal(context, sportEventParticipantId) === GameSidePickRefusal.TEAM_USED) {
      throw selectionErrors.teamAlreadyUsed(context.entry.id, sportEventParticipantId);
    }
  }

  /**
   * A side a play-in feeds is picked as its seat (10h.2f.2), before and after the play-in, so a
   * pick never changes meaning: a seat pick names one of the bracket's fed seats (422
   * PICK_SEAT_NOT_FED otherwise, and always outside a bracket, whose fed seats are none), and a
   * team that came through a play-in is refused (422 PICK_FED_SIDE_BY_SEAT). The fed seats are
   * the event's own, so a seat of another Season competition is never one. Whether the seat is in
   * the game, on the side picked, is the bracket rule's (`resolveBracketPicks`).
   */
  private assertFedSidePickedBySeat(context: Pick<WeekSetup, 'fedSeats' | 'games'>, pick: Omit<WeekPrediction, 'confidence'>): void {
    const holder = holderOf(pick);
    if (holder.kind === PickHolderKind.FED_SEAT) {
      if (!context.fedSeats.some((seat) => seat.seasonSeatId === holder.seasonSeatId)) throw selectionErrors.seatNotFed(holder.seasonSeatId, pick.sportEventRoundMatchId);
      return;
    }
    const team = holder.participantId;
    if (context.fedSeats.some((seat) => pickedTeamOf({ kind: PickHolderKind.FED_SEAT, seasonSeatId: seat.seasonSeatId }, context.games, context.fedSeats) === team)) {
      throw selectionErrors.fedSideByTeam(team, pick.sportEventRoundMatchId);
    }
  }

  /**
   * Why the caller cannot give or change the week's tiebreaker guess now (#4613), or null when they
   * can: the one answer the pick screen shows and every save of a guess refuses by. The guess can
   * change while its game's pick can: until a week's last game locks, until a bracket starts.
   */
  private tiebreakerRefusal(context: PickWindowWeek): TiebreakerGuessRefusal | null {
    const { pickWindow, contest, window, tiebreakerGame: game, now } = context;
    if (context.configuration?.tiebreaker == null) return TiebreakerGuessRefusal.NO_TIEBREAKER;
    if (this.weekClosedError(context) !== null) return TiebreakerGuessRefusal.PICKS_CLOSED;
    if (game !== null && areMatchPicksOpen(pickWindow, contest, window, game, now)) return null;
    const hasLock = game !== null && matchPickLocksAt(pickWindow, window, game) !== null;
    // A finished event sets no lock any more, so its guess is over rather than still to open.
    return hasLock || isSportEventStatusFinished(window.status) ? TiebreakerGuessRefusal.LOCKED : TiebreakerGuessRefusal.GAME_NOT_SET;
  }

  /** Another team's tiebreaker shows once its game's picks are revealed. */
  private isTiebreakerRevealed(context: TiebreakerWindow): boolean {
    const game = context.tiebreakerGame;
    return game !== null && areMatchPicksRevealed(context.pickWindow, context.contest, context.window, game, context.now);
  }

  /**
   * Why a game the entry may not pick was refused: a ranked week awaiting its poll picks nothing
   * (409 PREDICTION_SLATE_NOT_SET), a week game outside the slate is not in play (422
   * PREDICTION_GAME_NOT_IN_SLATE, #2165), and any other is not the week's (404).
   */
  private gameNotPickedError(context: Pick<WeekRules, 'slate' | 'weekGames' | 'sportEvent'>, sportEventRoundMatchId: string): CodedError {
    const { slate } = context;
    if (slate !== null && context.weekGames.some((game) => game.id === sportEventRoundMatchId)) {
      return slate.waiting ? selectionErrors.slateNotSet(context.sportEvent.id) : selectionErrors.gameNotInSlate(sportEventRoundMatchId, slate.rankedTopN);
    }
    return selectionErrors.gameNotFound(sportEventRoundMatchId, context.sportEvent.id);
  }

  private resolvePicks<Pick extends WeekPrediction>(context: PickedGames, predictions: readonly Pick[]) {
    return context.engine.resolvePicks({ games: context.games, predictions, seedOf: context.seedOf, withdrawn: context.withdrawn, fedSeats: context.fedSeats, reseedByes: context.reseedByes });
  }

  private assertOwner(context: Pick<PickPageWeek, 'ownEntry'>, actorUserId: string | undefined): void {
    if (!actorUserId) throw selectionErrors.authSessionRequired();
    if (!context.ownEntry) throw selectionErrors.entryAccessDenied();
  }

  /** The owner may change the week's picks only while `weekPicksRefusal` lets them. */
  private assertCanChange(context: PickWindowWeek, actorUserId: string | undefined): void {
    if (!actorUserId) throw selectionErrors.authSessionRequired();
    this.assertWeekTakesChanges(context);
  }

  /**
   * Whether the viewer may change the entry's picks for the week, and why not (`slotPicksRefusal`,
   * the one rule every read and save asks), from the facts the week was loaded with.
   */
  private weekPicksRefusal(context: PickWindowWeek): SlotPicksRefusal | null {
    const { contest, pickWindow, window, weekGames, season, now } = context;
    const slate = { games: context.games, waiting: context.slate?.waiting === true };
    const tiebreakerGame = context.configuration?.tiebreaker == null ? null : context.tiebreakerGame;
    return slotPicksRefusal(
      contest,
      window,
      pickWindow === PickWindow.UNTIL_MATCH_START
        ? { pickWindow, gameToLock: hasGameToLock(gamesTakingChanges(weekGames, slate, tiebreakerGame), now) }
        : { pickWindow },
      {
        own: context.ownEntry,
        submitted: isEntrySubmittedOn(context.entry, context.entrySlotId),
        out: season?.isOut === true,
        onlyPickLocked: this.lockedOnlyPick(context) !== null,
      },
      now,
    );
  }

  /** The week's one pick once its game has locked; null while it can change, and in a pool that picks every game. */
  private lockedOnlyPick({ contest, window, weekGames, predictions, now }: PickWindowWeek): WeekPrediction | null {
    return contest.typeDefinition.onePickPerRound ? lockedOnlyPick(contest, window, weekGames, predictions, now) : null;
  }

  /**
   * Why the caller cannot submit the week now: the rules `submitGamePicks` refuses by, in one
   * answer for the pick screen (#4323). Null when they can. A missing tiebreaker guess stops it only
   * when none can be given now (#4753): a guess that can is the submit's own to carry.
   */
  private submitRefusal(context: PickPageWeek): PicksSubmitRefusal | null {
    if (this.weekClosedError(context) !== null) return PicksSubmitRefusal.PICKS_CLOSED;
    if (isEntrySubmittedOn(context.entry, context.entrySlotId)) return PicksSubmitRefusal.ALREADY_SUBMITTED;
    if (context.slate?.waiting === true) return PicksSubmitRefusal.SLATE_NOT_SET;
    const issue = this.findPickIssues(context, context.predictions).at(0);
    return issue === undefined ? this.closedGuessRefusal(context) : SUBMIT_REFUSAL_OF_ISSUE[issue.kind];
  }

  /** Why picks that are complete cannot be submitted for want of a guess the entry has not saved and cannot give (`tiebreakerRefusal`); null when it has one, can give one or needs none. */
  private closedGuessRefusal(context: PickPageWeek): PicksSubmitRefusal | null {
    if (contestEntrySlotTiebreaker(context.entry, context.entrySlotId) !== null) return null;
    const refusal = this.tiebreakerRefusal(context);
    return refusal === null ? null : SUBMIT_REFUSAL_OF_CLOSED_GUESS[refusal];
  }

  /** Refuses a week the entry cannot change at all (`weekClosedError`). */
  private assertWeekTakesChanges(context: PickWindowWeek): void {
    const closed = this.weekClosedError(context);
    if (closed !== null) throw closed;
  }

  /**
   * The refusal's own error for a week the entry cannot change at all, or null. One whose games
   * have locked is refused by the game asked for, once it is known to be the week's
   * (`assertGameOpen`), so the answer names it.
   */
  private weekClosedError(context: PickWindowWeek): CodedError | null {
    const { contest, entry, season } = context;
    const refusal = this.weekPicksRefusal(context);
    switch (refusal) {
      case SlotPicksRefusal.NOT_OWN_ENTRY:
        return selectionErrors.entryAccessDenied();
      case SlotPicksRefusal.LEAGUE_READ_ONLY:
        return selectionErrors.leagueReadOnly();
      case SlotPicksRefusal.CONTEST_NOT_PICKING:
      case SlotPicksRefusal.DRAWN:
        return selectionErrors.weekLocked(contest.id, contest.status);
      case SlotPicksRefusal.ENTRY_OUT:
        return selectionErrors.entryEliminated(entry.id, eliminatedWeekName(season));
      case SlotPicksRefusal.NOT_SUBMITTED_IN_TIME:
        return selectionErrors.weekNotSubmittedInTime(entry.id, context.sportEvent.id);
      case SlotPicksRefusal.LOCKED:
      case SlotPicksRefusal.NO_LOCK_YET:
      case SlotPicksRefusal.PICK_LOCKED:
      case null:
        return null;
    }
  }

  private assertGameOpen(context: Pick<PickPageWeek, 'pickWindow' | 'contest' | 'window' | 'now' | 'entry'>, game: SportEventRoundMatchSchedule): void {
    if (!areMatchPicksOpen(context.pickWindow, context.contest, context.window, game, context.now)) {
      this.deps.logger?.warn(
        { action: 'prediction.gameStarted', data: { entryId: context.entry.id, sportEventRoundMatchId: game.id } },
        'Refused a pick change on a game that has started',
      );
      throw selectionErrors.gameStarted(game.id);
    }
  }

  private now(): Date {
    return this.deps.now();
  }

  /**
   * The week as its pick screen shows it, to any member of its league: for `getGamePicks`. Another
   * team's entry that has not entered is refused as unknown, as the entry list leaves it out (#4263).
   * Don't use for: a change to it (`weekForSave`, `weekForSubmit`), or a week no screen shows
   * (`weekForReopen`).
   */
  private async weekForPickPage(input: GamePicksInput): Promise<PickPageWeek> {
    const week = await this.addressedWeekOf(input);
    const entry = this.entryOfContest(await this.deps.entries.findById(input.entryId), input);
    const [shown, ownEntry] = await Promise.all([this.shownWeekOf(week, entry), this.ownsEntry(entry, input.actorUserId)]);
    // A squares contest has no game picks, so no entry here enters by a box.
    if (!ownEntry && !hasEntered(week.contest.typeDefinition, { slots: entry.slots, holdsABox: false })) throw selectionErrors.entryNotFound(entry.id, input.contestId);
    return { ...shown, entry, ownEntry };
  }

  /**
   * The week a pick save changes: for `saveGamePicks`, which answers with the pick screen, so it
   * reads what the screen shows and what the change is judged by under the lock.
   * Don't use for: only showing the week (`weekForPickPage`), or a submit, whose receipt names the
   * team and goes to its every owner (`weekForSubmit`).
   */
  private async weekForSave(input: GamePicksInput): Promise<SaveWeek> {
    const week = await this.addressedWeekOf(input);
    const entry = this.entryOfContest(await this.deps.entries.findById(input.entryId), input);
    const [shown, ownEntry] = await Promise.all([this.shownWeekOf(week, entry), this.ownsEntry(entry, input.actorUserId)]);
    return { ...shown, entry, ownEntry };
  }

  /**
   * The week an entry submits: for `submitGamePicks`, which answers with the pick screen. It reads
   * the entry's team's name and its every owner, each of whom gets the receipt; the viewer is one
   * of them or may not submit.
   * Don't use for: a pick save, which sends no receipt (`weekForSave`).
   */
  private async weekForSubmit(input: GamePicksInput): Promise<SubmitWeek> {
    const week = await this.addressedWeekOf(input);
    const entry = this.entryOfContest(await this.deps.entries.findById(input.entryId), input);
    const [shown, squad] = await Promise.all([this.shownWeekOf(week, entry), this.deps.squads.findNameWithOwners(entry.squadId)]);
    if (squad === null) throw selectionErrors.entryNotFound(input.entryId, input.contestId);
    const squadMemberships = squad.owners;
    return { ...shown, entry: { ...entry, squadName: squad.name }, squadMemberships, ownEntry: squadMemberships.some((membership) => membership.userId === input.actorUserId) };
  }

  /**
   * The week a void may send back to draft: for `reopenVoidedWeek`, which holds its contest and
   * entry. Only what the week's check reads: no viewer, no seeds or play-ins, none of the entry's
   * picks (the lock reads them), no scoring, and the field only where a survivor's used teams are
   * told by it.
   * Don't use for: an owner's change, which answers with the pick screen (`weekForSave`).
   */
  private async weekForReopen(contest: ContestWithCoverage, contestSeasonSlotId: string, entry: ContestEntry): Promise<WeekToWrite> {
    const { typeDefinition, scope } = this.contestWeekOf(contest, contestSeasonSlotId);
    const [sportEvent, configuration, matches] = await Promise.all([
      this.deps.sportEvents.findRowById(scope.sportEventId),
      this.deps.configurations.findGamePickRulesByContest(contest.id),
      this.weekSchedules(typeDefinition, scope),
    ]);
    if (sportEvent === null) throw selectionErrors.eventNotInContest(scope.sportEventId, contest.id);
    const rules = this.gameRulesOf(contest.id, typeDefinition.code, configuration);
    const week = this.weekRules(typeDefinition, rules, scope, sportEvent, matches, await this.pollsFor(rules, sportEvent.id));
    const now = this.now();
    const loaded = typeDefinition.readsEarlierWeeks
      ? await this.loadSeason(contest, entry, contestSeasonSlotId, { matches }, await this.deps.field.findBySportEvent(sportEvent.id), rules, now)
      : null;
    return {
      ...week,
      contest,
      entrySlotId: contestSeasonSlotId,
      configuration,
      entry,
      weekMatchIds: weekMatchIdsOf(scope, matches),
      season: loaded?.season ?? null,
      seasonFrame: loaded?.frame ?? null,
      now,
    };
  }

  /** The contest and week a request's address names, each refused when it is not there. */
  private async addressedWeekOf({ contestId, contestSeasonSlotId }: GamePicksInput): Promise<AddressedWeek> {
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (!contest) throw selectionErrors.contestNotFound(contestId);
    return { contest, slot: this.contestWeekOf(contest, contestSeasonSlotId) };
  }

  /** The entry a request's address names, as its action read it; refused when it is not there or not this contest's. */
  private entryOfContest<Entry extends ContestEntry>(entry: Entry | null, { entryId, contestId }: Pick<GamePicksInput, 'entryId' | 'contestId'>): Entry {
    if (!entry || entry.contestId !== contestId) throw selectionErrors.entryNotFound(entryId, contestId);
    return entry;
  }

  /** The contest's week on one covered slot; refused for a contest that picks no games, or a slot it does not cover. */
  private contestWeekOf(contest: ContestWithCoverage, contestSeasonSlotId: string): ContestWeek {
    const { typeDefinition } = contest;
    if (typeDefinition.entryMethod === ContestEntryMethod.BOXES) {
      throw selectionErrors.contestTakesSquares(contest.id);
    }
    if (!isPredictionContestType(typeDefinition)) {
      throw selectionErrors.contestTakesRosterPicks(contest.id);
    }
    // A pick'em or survivor week is its covered slot, on its own games and window, whatever event
    // plays it (#2016, 18.A0); a bracket's one entry slot stands for every covered slot.
    const scope = entrySlotScope(contest, contestSeasonSlotId);
    // A week after the one the contest ended on is no week of it (#4625).
    const coveredSlot = slotsPlayed(contest.coveredSlots).find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId);
    if (scope === null || coveredSlot === undefined) throw selectionErrors.slotNotInContest(contestSeasonSlotId, contest.id);
    return { typeDefinition, scope, coveredSlot };
  }

  /** Whether the user is an active owner of the entry's team. */
  private async ownsEntry(entry: Pick<ContestEntry, 'squadId'>, userId: string | undefined): Promise<boolean> {
    return userId !== undefined && isActiveSquadMembership(await this.deps.squadMemberships.findBySquadAndUser(entry.squadId, userId));
  }

  private async contestEventOf(contestId: string, sportEventId: string): Promise<SportEvent> {
    const sportEvent = (await this.deps.sportEvents.findContestEvents([sportEventId])).at(0);
    if (!sportEvent) throw selectionErrors.eventNotInContest(sportEventId, contestId);
    return sportEvent;
  }

  private gameRulesOf(contestId: string, contestType: PredictionContestType, configuration: ContestGamePickRules | null): GameRules {
    const rules = configuration?.rules;
    if (rules?.contestType !== contestType) throw selectionErrors.selectionConfigBroken(contestId);
    return rules;
  }

  /**
   * Everything a pick screen shows of the week but whose it is, with what a change to it is judged
   * by: what the pick page, a save and a submit each read, since a change answers with the screen.
   * Don't use for: a change that answers with no screen (`weekForReopen`).
   */
  private async shownWeekOf({ contest, slot: { typeDefinition, scope, coveredSlot } }: AddressedWeek, entry: ContestEntry): Promise<Omit<SubmitWeek, 'entry' | 'ownEntry' | 'squadMemberships'>> {
    const { sportEventId } = scope;
    const { contestSeasonSlotId } = coveredSlot;
    // A survivor week's own picks are among its season's, read below.
    const inSeason = typeDefinition.readsEarlierWeeks;
    const [sportEvent, configuration, matches, weekPredictions, field, fedPlaces] = await Promise.all([
      this.contestEventOf(contest.id, sportEventId),
      this.deps.configurations.findScoringSetupByContest(contest.id),
      this.weekSchedules(typeDefinition, scope),
      inSeason ? [] : this.deps.predictions.findByEntryAndEvent(entry.id, sportEventId),
      this.deps.field.findBySportEvent(sportEventId),
      this.fedPlacesFor(typeDefinition, sportEventId),
    ]);
    const rules = this.gameRulesOf(contest.id, typeDefinition.code, configuration);
    const setup = this.weekSetup(typeDefinition, rules, weekPickBasis(contest.id, rules, configuration?.scoring ?? null), scope, sportEvent, matches, field, fedPlaces, await this.pollsFor(rules, sportEventId));
    const now = this.now();
    const weekMatchIds = weekMatchIdsOf(scope, matches);
    const loaded = inSeason
      ? await this.loadSeason(contest, entry, contestSeasonSlotId, { sportEvent, matches }, field, rules, now)
      : null;
    const predictions = loaded === null ? weekPredictions : picksOfEvent(loaded.frame.picksRead, sportEventId);
    return {
      ...setup,
      sportEvent,
      contest,
      entrySlotId: contestSeasonSlotId,
      coveredSlot,
      // Read with the contest, before the picks: a week that settles in between still reads as being
      // played, and no pick reads as settled without what its settlement saved.
      settled: coveredSlot.gamesSettled,
      configuration,
      weekMatchIds,
      ...weekPicksOf({ weekMatchIds, confidenceRange: setup.confidenceRange }, predictions),
      season: loaded?.season ?? null,
      seasonFrame: loaded?.frame ?? null,
      now,
    };
  }

  /**
   * The games a pick sheet works with. A weekly pool's are its week's slots' alone. A bracket reads
   * its whole event: a play-in the contest leaves out still names the teams of the seats it feeds,
   * and a team's games decide whether it is out.
   */
  private weekSchedules({ entryMethod }: Pick<ContestTypeDefinition, 'entryMethod'>, { sportEventId, coveredSlots }: Pick<EntrySlotScope, 'sportEventId' | 'coveredSlots'>): Promise<SportEventRoundMatchSchedule[]> {
    return entryMethod === ContestEntryMethod.BRACKET
      ? this.deps.eventGames.gameSchedules([sportEventId])
      : this.deps.eventGames.slotSchedules([sportEventId], coveredSlots.map((slot) => slot.seasonSlotId));
  }

  /** The event's stored polls (#2165): read for a ranked pick'em only, which sets its slate from them. */
  private async pollsFor(rules: GameRules, sportEventId: string): Promise<ReadonlyMap<string, SeasonSlotPoll>> {
    return rankedTopNOf(rules) === null ? new Map() : pollsBySeasonSlot(await this.deps.polls.findForEvents([sportEventId]));
  }

  /** A bracket's seats and play-in links, for its play-in-fed seats (10h.2f.2): read for a bracket, never for a weekly pool, whose picks are teams. */
  private async fedPlacesFor({ entryMethod }: Pick<ContestTypeDefinition, 'entryMethod'>, sportEventId: string): Promise<EventBracketSeats | null> {
    return entryMethod === ContestEntryMethod.BRACKET ? this.deps.seats.findForEvent(sportEventId) : null;
  }

  /**
   * What a contest's rules make of a week with none of its field: the games an entry picks (never
   * a cancelled game, and only its covered slots', #2014, #2016), the mode, the window the picks
   * close on, and the slate. A reopened week is judged by this alone; `weekSetup` adds the rest.
   */
  private weekRules(
    typeDefinition: PredictionContestTypeDefinition,
    rules: GameRules,
    { coverage, coveredSlots }: Pick<EntrySlotScope, 'coverage' | 'coveredSlots'>,
    sportEvent: WeekRules['sportEvent'],
    matches: SportEventRoundMatchSchedule[],
    polls: ReadonlyMap<string, SeasonSlotPoll>,
  ): WeekRules {
    // Every contest type picks only its covered slots' games (#2014, #2016): a survivor pick on a
    // play-in the template leaves out would count toward no week and still use its team up. A
    // weekly pool's game postponed or moved away is no pick of the week either.
    const weekGames = contestPickedGames(typeDefinition, matches, coverage);
    // A ranked pick'em picks, scores and gives confidence values to its slate only (#2165).
    const rankedTopN = rankedTopNOf(rules);
    const slate = rankedSlate(weekGames, polls, rankedTopN);
    const mode = rules.contestType === ContestType.PICK_EM ? rules.mode : null;
    return {
      engine: getPredictionEngine(rules.contestType),
      pickWindow: typeDefinition.pickWindow,
      contestType: rules.contestType,
      mode,
      sportEvent,
      // The week's own covered slots close it (#2016, 18.A0): a later week of an event under way is still open.
      window: cutoffTiming(contestCutoff({ typeDefinition, squaresGame: undefined, coveredSlots }), sportEvent, []),
      weekGames,
      games: slate.games,
      confidenceRange: {
        games: rankedSlate(contestConfidenceGames(matches, coverage), polls, rankedTopN).games,
        cancelled: mode === PickEmMode.CONFIDENCE ? matches.filter((match) => match.status === MatchStatus.CANCELLED) : [],
      },
      slate: rankedTopN === null ? null : { rankedTopN, setAt: slate.setAt, waiting: slate.waiting, polls },
    };
  }

  /**
   * What a game setup's rules make of an event: `weekRules`, with the spread, the seeds and
   * withdrawals a bracket resolves with, and the tiebreaker game. A saved week and a setup's
   * preview both start here.
   */
  private weekSetup(
    typeDefinition: PredictionContestTypeDefinition,
    rules: GameRules,
    pickBasis: GamePickBasis,
    scope: Pick<EntrySlotScope, 'coverage' | 'coveredSlots'>,
    sportEvent: WeekSetup['sportEvent'],
    matches: SportEventRoundMatchSchedule[],
    field: SportEventParticipant[],
    fedPlaces: EventBracketSeats | null,
    polls: ReadonlyMap<string, SeasonSlotPoll>,
  ): WeekSetup {
    const week = this.weekRules(typeDefinition, rules, scope, sportEvent, matches, polls);
    return {
      ...week,
      againstTheSpread: pickBasis === GamePickBasis.AGAINST_THE_SPREAD,
      field,
      seedOf: knockoutSeeds(field),
      withdrawn: withdrawnRowIds(field, matches),
      fedSeats: fedSeatsOf(fedPlaces, matches),
      reseedByes: reseedByesOf(fedPlaces, field),
      // The slot's tiebreaker game is every contest's on the slot, in this one's slate or not (#2048, #2165).
      tiebreakerGame: week.engine.tiebreakerGame({ games: week.weekGames }),
    };
  }

  /**
   * The entry's season as a survivor week reads it: the week that put it out, if any (its last
   * life lost, #1754: a week that cost a life it stays in with puts it out of nothing), and the
   * teams it picked in the other weeks it submitted, earlier or later (a later week can be picked
   * ahead), so no team is picked twice. In a playoff (#785) the event's rounds are weeks of their
   * own: a round after the one that put the entry out takes no pick. When teams can be picked
   * again once every team is used (#787), only the week's own cycle counts, and a cycle holds
   * every team in any of the contest's weeks (#836): a week missing a postponed game's teams does
   * not end a cycle early. The week's games already loaded are not read again: only the other
   * weeks' are (#1201), nor is its event when the caller holds it as a contest shows it; a caller
   * that does not leaves it out, and it is read with the other weeks' events.
   */
  private async loadSeason(
    contest: ContestWithCoverage,
    entry: ContestEntry,
    contestSeasonSlotId: string,
    week: { sportEvent?: SportEvent; matches: readonly SportEventRoundMatchSchedule[] },
    field: readonly SportEventParticipant[],
    rules: GameRules,
    now: Date,
  ): Promise<{ frame: SeasonFrame; season: PredictionSeason }> {
    const reuseTeamsOnceAllUsed = rules.contestType !== ContestType.SURVIVOR || rules.reuseTeamsOnceAllUsed;
    const lives = survivorLivesOf(rules);
    // The other weeks still open are read by slot, another round of this event among them; this week's games are already loaded.
    const loadedSlotId = contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.seasonSlotId;
    const readOpenGames = async (open: readonly OpenSurvivorWeek[]): Promise<SportEventRoundMatchStructure[]> => {
      const others = open.filter((slot) => slot.seasonSlotId !== loadedSlotId);
      return [...week.matches, ...(others.length === 0 ? [] : await openWeekShapes(this.deps.eventGames)(others))];
    };
    const [records, teamCount] = await Promise.all([
      loadSurvivorRecords(this.deps, contest, [entry.id], now, readOpenGames, { sportEvent: week.sportEvent }),
      reuseTeamsOnceAllUsed ? this.deps.field.countDistinctParticipants(contest.sportEventIds) : Promise.resolve(null),
    ]);
    const frame: SeasonFrame = { coveredSlots: contest.coveredSlots, weeks: records.weeks, savedByEntry: records.savedByEntry, contestSeasonSlotId, field, lives, teamCount, sportEventIds: contest.sportEventIds, picksRead: records.predictions };
    return { frame, season: seasonOf(frame, entry, records.predictions) };
  }

  /** The entry's voided picks, each moved game's with the slot it moved to, in one read; its own team's only. */
  private async voidedPicksView(context: Pick<PickPageWeek, 'ownEntry' | 'voidedPredictions'>, teams: TeamLookup): Promise<VoidedGamePickView[]> {
    if (!context.ownEntry) return [];
    const moved = context.voidedPredictions.filter((prediction) => prediction.void?.reason === PredictionVoidReason.GAME_MOVED);
    const movedTo = moved.length === 0 ? new Map<string, SportEventRoundSlot>() : await this.deps.eventGames.movedToSlots(moved.map((prediction) => prediction.sportEventRoundMatchId));
    return context.voidedPredictions.flatMap((prediction) => {
      if (prediction.void === null) return [];
      const slot = movedTo.get(prediction.sportEventRoundMatchId);
      return [{
        sportEventRoundMatchId: prediction.sportEventRoundMatchId,
        team: teams.byField(prediction.sportEventParticipantId),
        reason: prediction.void.reason,
        movedToSlotName: slot === undefined ? null : slotLabel(slot),
      }];
    });
  }

  private async buildView(context: PickPageWeek): Promise<GamePicksView> {
    const { contest, engine, pickWindow, sportEvent, window, entry, games, weekGames, now, ownEntry, field } = context;
    const teams = await this.teamLookup(field);
    const predictionByMatchId = new Map(context.predictions.map((prediction) => [prediction.sportEventRoundMatchId, prediction]));
    const resolved = this.resolvePicks(context, context.predictions);
    const score = context.settled ? this.savedScore(context, resolved.kept) : await this.scorePicks(context, resolved.kept);

    const status = contestEntrySlotStatus(entry, context.entrySlotId);
    // A ranked pick'em shows the whole week, each game marked in or out of its slate (#2165).
    // In the order the screen lists them (#3140): the engine's, by place or by kickoff.
    const canEdit = this.weekPicksRefusal(context) === null;
    const viewGames = weekGames.map((match): GamePickGame => {
      const revealed = areMatchPicksRevealed(pickWindow, contest, window, match, now);
      const shown = ownEntry || revealed;
      const prediction = shown ? predictionByMatchId.get(match.id) ?? null : null;
      // Another team's predicted sides would show its picks, so until they are revealed it sees the game's own.
      const row = gameRow(context, contest, teams, match, shown ? resolved.sides.get(match.id) : undefined, { takesChanges: canEdit, season: context.season }, now);
      // A pick has an outcome to show only once it can no longer change.
      const marked = prediction !== null && row.locked;
      return {
        ...row,
        revealed,
        pick: prediction,
        pickScore: marked ? score?.picks.get(match.id) ?? null : null,
        survivorOutcome: marked ? context.season?.outcome ?? null : null,
      };
    }).sort(engine.compareGames);
    const everyPickShown = viewGames.every((game) => ownEntry || game.revealed);
    // Of the picks shown only: another team's hidden pick is not told by the value it holds.
    const lockedConfidences = viewGames.flatMap((game) => (game.locked && game.pick !== null && game.pick.confidence !== null ? [game.pick.confidence] : []));
    const missedWeek = ownEntry && hasMissedCoveredSlot(contest, entry, context.coveredSlot, context.season?.eliminatedInSlotId ?? null, now);

    return {
      contestId: contest.id,
      entryId: entry.id,
      entryName: entry.name,
      sportEventId: sportEvent.id,
      contestSeasonSlotId: context.entrySlotId,
      contestType: context.contestType,
      mode: context.mode,
      againstTheSpread: context.againstTheSpread,
      slate: slateView(context.slate),
      survivor: context.season === null ? null : {
        eliminatedInSlotId: this.eliminatedInSlotShown(context.season),
        slotWeeks: [...context.season.slotWeeks],
      },
      bracket: bracketViewOf(contest.typeDefinition, viewGames),
      status,
      submittedAt: entry.slots.find((slot) => slot.contestSeasonSlotId === context.entrySlotId)?.submittedAt ?? null,
      picksCloseAt: window.startDate,
      ownEntry,
      submitRefusal: this.submitRefusal(context),
      missedWeek,
      canEdit,
      pickedCount: viewGames.filter((game) => game.pick !== null).length,
      gameCount: games.length,
      confidenceCount: context.mode === PickEmMode.CONFIDENCE ? context.confidenceGames.length : null,
      confidenceValues: this.confidenceValues(context, lockedConfidences),
      tiebreaker: context.configuration?.tiebreaker ?? null,
      tiebreakerRefusal: this.tiebreakerRefusal(context),
      tiebreakerMatchId: context.tiebreakerGame?.id ?? null,
      tiebreakerSeriesFormat: context.tiebreakerGame?.slot.seriesFormat ?? null,
      tiebreakerValue: ownEntry || this.isTiebreakerRevealed(context) ? contestEntrySlotTiebreaker(entry, context.entrySlotId) : null,
      points: everyPickShown ? score?.points ?? null : null,
      maxPossiblePoints: everyPickShown ? score?.maxPossiblePoints ?? null : null,
      games: viewGames,
      voidedPicks: await this.voidedPicksView(context, teams),
      times: picksCheckTimesOf({
        contestStatus: contest.status,
        closesAt: window.startDate,
        settled: context.settled,
        othersChangeIt: false,
        shownTimes: viewGames.flatMap((game) => [game.locksAt, game.kickoff]),
      }, now),
    };
  }

  /**
   * A game setup's pick screen before the contest is saved (#1612): the event's games as the
   * setup's rules have an entry pick them, with the commissioner's trial picks on them. Each
   * game's lock is the one it would have once the contest opens. It resolves the trial picks as a
   * week resolves an entry's (a bracket's later games hold the teams the earlier picks put there,
   * and a pick that no longer follows is dropped), and writes nothing. 404 for an unknown event,
   * or a trial pick on a game the setup does not pick.
   */
  async previewGames(input: PreviewGamesInput): Promise<GamesPreview> {
    const sportEvent = await this.deps.sportEvents.findRowById(input.sportEventId);
    if (!sportEvent || !isEventVisibleTo(sportEvent, input.viewer)) throw selectionErrors.sportEventNotFound(input.sportEventId);
    const { rules } = input;
    const typeDefinition = this.deps.contestTypeDefinitions.definitionOf(rules.contestType);
    if (!isPredictionContestType(typeDefinition)) throw new Error(`Contest type ${typeDefinition.code} has game rules but picks no games.`);
    const [matches, field, fedPlaces, polls] = await Promise.all([
      this.deps.eventGames.gameSchedules([sportEvent.id]),
      this.deps.field.findBySportEvent(sportEvent.id),
      this.fedPlacesFor(typeDefinition, sportEvent.id),
      this.pollsFor(rules, sportEvent.id),
    ]);
    const teams = await this.teamLookup(field);
    // A setup's preview names no template yet, so it previews every game of the event.
    const setup = this.weekSetup(typeDefinition, rules, input.pickBasis ?? GamePickBasis.STRAIGHT_UP, { coverage: { slotDefinitionIds: matches.map((match) => match.slot.slotDefinitionId) }, coveredSlots: [] }, sportEvent, matches, field, fedPlaces, polls);
    const { engine, pickWindow, games, weekGames } = setup;
    // A trial pick on a game outside a ranked setup's slate is dropped, as one the setup can't take is.
    const weekGameIds = new Set(weekGames.map((game) => game.id));
    const now = this.now();
    const gamesById = new Map(games.map((game) => [game.id, game]));
    // A setup has no entry yet, so no voided pick keeps a value.
    const confidenceValues = engine.confidenceValues({ configuration: rules, confidenceCount: setup.confidenceRange.games.length, heldConfidences: [] });
    const changed = changedPicks(input.change === undefined ? [] : [input.change], input.picks, {
      confidenceValues,
      canGiveUp: (matchId) => {
        const game = gamesById.get(matchId);
        return game !== undefined && areMatchPicksOpen(pickWindow, OPENED_CONTEST, setup.window, game, now);
      },
    });
    const changedIds = new Set(changed.map((pick) => pick.sportEventRoundMatchId));
    // The change last: a week that holds one pick keeps the latest.
    const picks = [...input.picks.filter((pick) => !changedIds.has(pick.sportEventRoundMatchId)), ...changed];
    const unknown = picks.find((pick) => !weekGameIds.has(pick.sportEventRoundMatchId));
    if (unknown) throw selectionErrors.gameNotFound(unknown.sportEventRoundMatchId, sportEvent.id);

    // A saved pick with a confidence value the pool does not take is refused; a trial one is
    // dropped, as a tie pick the sport does not offer is, so the screen shows what would stand.
    const resolved = engine.resolvePicks({
      games,
      predictions: picks.filter((pick) => gamesById.has(pick.sportEventRoundMatchId)).map((pick) => ({
        ...pick,
        confidence: engine.acceptsConfidence({ configuration: rules, confidence: pick.confidence, confidenceCount: setup.confidenceRange.games.length })
          ? pick.confidence
          : null,
      })),
      seedOf: setup.seedOf,
      withdrawn: setup.withdrawn,
      fedSeats: setup.fedSeats,
      reseedByes: setup.reseedByes,
    });
    const pickByMatchId = new Map(resolved.kept.map((pick) => [pick.sportEventRoundMatchId, pick]));
    // In the order the pick screen lists them (#3140), as an entry's week is.
    const previewed = weekGames.map((match): GamePreview => ({
      ...gameRow(setup, OPENED_CONTEST, teams, match, resolved.sides.get(match.id), { takesChanges: true, season: null }, now),
      // A setup's trial picks are shown to no league.
      revealed: false,
      pick: pickByMatchId.get(match.id) ?? null,
    })).sort(engine.compareGames);

    return {
      sportEventId: sportEvent.id,
      contestType: setup.contestType,
      entryMethod: typeDefinition.entryMethod,
      onePickPerRound: typeDefinition.onePickPerRound,
      ownEntry: true,
      mode: setup.mode,
      againstTheSpread: setup.againstTheSpread,
      slate: slateView(setup.slate),
      pickedCount: pickByMatchId.size,
      gameCount: games.length,
      confidenceCount: setup.mode === PickEmMode.CONFIDENCE ? setup.confidenceRange.games.length : null,
      confidenceValues,
      tiebreakerMatchId: setup.tiebreakerGame?.id ?? null,
      tiebreakerSeriesFormat: setup.tiebreakerGame?.slot.seriesFormat ?? null,
      bracket: bracketViewOf(typeDefinition, previewed),
      games: previewed,
    };
  }

  /** Each field row as a game names its team, by row id: null for a side still to be decided. */
  private async teamLookup(field: readonly SportEventParticipant[]): Promise<TeamLookup> {
    const participants = await this.deps.participants.findByIds(field.map((row) => row.participantId));
    const participantById = new Map(participants.map((participant) => [participant.id, participant]));
    const teamOf = (row: SportEventParticipant): GamePickTeam => gamePickTeamOf(row, participantById.get(row.participantId));
    const teamByFieldId = new Map(field.map((row) => [row.id, teamOf(row)]));
    // A play-in team is in the event's field once seated (10h.2d), one row per participant.
    const teamByParticipantId = new Map(field.map((row) => [row.participantId, teamOf(row)]));
    return {
      byField: teamByFieldRow(teamByFieldId),
      byParticipant: (participantId) => teamByParticipantId.get(participantId) ?? null,
    };
  }

  /**
   * The week that put the entry out, as the week's view shows it: only a week before this one, so
   * a week's own loss shows from the next week on. Null when this week is not closed off by it.
   */
  private eliminatedInSlotShown(season: PredictionSeason): string | null {
    return season.isOut ? season.eliminatedInSlotId : null;
  }

  /**
   * How the entry's picks came out in a settled week, as its settlement saved them (#4064): a
   * corrected score changes nothing here until the week is settled again. A week not submitted
   * counted for nothing, so it has none. A submitted pick with nothing saved is still undecided: a
   * root admin can complete a week by hand with a game that has no result.
   */
  private savedScore(context: Pick<PickPageWeek, 'entry' | 'entrySlotId' | 'season'>, kept: readonly ContestEntryRoundMatchPrediction[]): WeekScore | null {
    if (!isEntrySubmittedOn(context.entry, context.entrySlotId)) return null;
    const picks = new Map(kept.map((pick) => [pick.sportEventRoundMatchId, { outcome: pick.settled?.result ?? PickOutcome.PENDING, points: pick.settled?.points ?? null }]));
    // Nothing is added up in a survivor pool, whose picks earn no points.
    const points = context.season !== null ? null : kept.reduce((total, pick) => total + (pick.settled?.points ?? 0), 0);
    return { points, maxPossiblePoints: points, picks };
  }

  /** The entry's standing picks scored against the results so far, under the contest's scoring: a week still being played. */
  private async scorePicks(context: PickPageWeek, predictions: readonly WeekPrediction[]): Promise<WeekScore | null> {
    return context.engine.scorePicks({
      configuration: context.configuration?.rules,
      games: context.games,
      predictions,
      seedOf: context.seedOf,
      withdrawn: context.withdrawn,
      fedSeats: context.fedSeats,
      scoring: context.configuration?.scoring ?? null,
      spreadResults: await this.spreadResults(context),
    });
  }

  /** The week's games with their scores, by match id: read only against the spread, and only once one of them is over. */
  private async spreadResults(context: Pick<PickPageWeek, 'againstTheSpread' | 'games' | 'sportEvent' | 'coveredSlot'>): Promise<ReadonlyMap<string, SportEventRoundMatchResults>> {
    if (!context.againstTheSpread || !context.games.some((game) => game.status === MatchStatus.COMPLETED)) return new Map();
    const results = await this.deps.gameResults.slotResults(context.sportEvent.id, context.coveredSlot.seasonSlotId);
    return new Map(results.map((match) => [match.id, match]));
  }
}
