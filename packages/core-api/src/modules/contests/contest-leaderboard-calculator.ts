/**
 * The contest leaderboard's arithmetic (#248: cross-sport names, since nothing here is golf's).
 * An entry's standing is its best N picks' scores summed, ranked by the contest's participant
 * scoring definition. Picks point at event field rows; a field row's score is read once, into a
 * `ParticipantScore`, and every entry joins to it.
 */
import {
  compareScores,
  getTieredRosterSize,
  PARTICIPANT_SCORING_DEFINITIONS,
  rankSortedStandings,
  compareTieOrders,
  tiebreakerDistance,
  ContestType,
  RosterPickResult,
  ScoringDefinition,
  isParticipantScoring,
  type ContestRoundCoverage,
  type ContestScoring,
  type ContestScoringSettings,
  type ContestRules,
  type ContestTiebreaker,
  type Contest,
  type ParticipantScoringDefinition,
  type ParticipantScoringDefinitionId,
  type ScoreDirection,
  type ScoringFamily,
  type SportStat,
  itemAt,
} from '@poolmaster/shared/domain';
import type { RosterPickPool, SettledSlotPick, SportEventParticipantView } from '@poolmaster/shared/db';
import type {
  ContestEntryStandingRow,
  ScoredContestEntryPickRow,
} from '../../mappers/contests.mapper';
import type { KnockoutTeamRecord } from '../scoring-families/head-to-head/score-team';

export interface ContestCountingRule {
  type: 'BEST_N';
  count: number;
}

/** The counting rule as the leaderboard states it: N, and the M picks a full entry holds. */
export interface ContestLeaderboardCountingRule extends ContestCountingRule {
  pickCount: number | null;
}

/** What the leaderboard reads off a contest's configuration: its counting inputs and its scoring. */
export interface ContestScoringConfigurationRow {
  /** The contest's typed rules; every contest type's carry `countedScores` (#93). */
  rules: ContestRules | null;
  /** The rounds the contest covers (#2014), from its template's listed slots. */
  coverage: ContestRoundCoverage;
  /** The contest's tiebreaker (#368, #2018); null when it has none. */
  tiebreaker: ContestTiebreaker | null;
  /** How the contest scores (#2018), from its scoring configuration. */
  scoring: ContestScoring;
  /** Which table holds its entries' roster picks (`rosterPickPoolOf`): what its settled pick results are of (#3970). */
  rosterPickPool: RosterPickPool;
}

/** A contest entry with its picks, as the leaderboard ranks it. */
export interface ContestLeaderboardEntryInput {
  id: string;
  entryNumber: number;
  name: string;
  squadId: string;
  squad: { name: string };
  /** The entry's tiebreaker guess for the event (#368), from its slot row; null when none. */
  tiebreakerValue: number | null;
  picks: Array<{
    id: string;
    sportEventParticipantId: string;
    pickedAt: Date;
  }>;
}

/** One stat of a Clutch Card player's line (#2030): its summed value and the points it earned. */
export interface CompositeStatLine {
  stat: SportStat;
  value: number;
  points: number;
}

/**
 * What a scoring family adds to a participant's score beyond the number, keyed by the family
 * that scored it. One arm per family; the leaderboard mapper reads it into the family's pick
 * detail block.
 */
export type ParticipantScoreDetail =
  | {
    scoringFamily: typeof ScoringFamily.STROKE_PLAY;
    /** Rounds scored as a fixed 80 strokes because the golfer did not play them (#478). */
    unplayedRoundNumbers: number[];
  }
  | {
    /** Finish position: the score is the runner's points, so there is nothing to add. */
    scoringFamily: typeof ScoringFamily.FINISH_POSITION;
  }
  | {
    /** Head to head (#699): how the team's knockout points came about. */
    scoringFamily: typeof ScoringFamily.HEAD_TO_HEAD;
  } & KnockoutTeamRecord
  | {
    /**
     * A composite total (#2030): a player's stored Game scores summed, whatever their sport's family,
     * so it is keyed by the definition. How many of the covered Games scored them, and their stat
     * line over those Games.
     */
    scoringDefinition: typeof ScoringDefinition.COMPOSITE_TOTAL;
    gameCount: number;
    stats: CompositeStatLine[];
  };

/**
 * A score's detail as the arm of the family that scored it. A contest's scores all come from its
 * own sport's family, so another family's arm is a broken invariant and throws.
 */
export function participantScoreDetailFor<Family extends ScoringFamily>(
  scoringFamily: Family,
  detail: ParticipantScoreDetail,
): Extract<ParticipantScoreDetail, { scoringFamily: Family }> {
  if (!('scoringFamily' in detail) || detail.scoringFamily !== scoringFamily) {
    throw new Error(`Expected ${scoringFamily} score detail, got ${'scoringFamily' in detail ? detail.scoringFamily : detail.scoringDefinition}`);
  }
  return detail as Extract<ParticipantScoreDetail, { scoringFamily: Family }>;
}

/** One field row's score under the contest's scoring definition, or null while unscored. */
export interface ParticipantScore {
  sportEventParticipantId: string;
  name: string;
  score: number | null;
  detail: ParticipantScoreDetail;
  asOf: Date | null;
}

/**
 * How many picks a full entry holds under the contest's rules (#1740), so the leaderboard can say
 * "best 4 of 6" once: a budget roster's size, a draw's picks per entry, or a tiered entry's tiers
 * in play times its picks per tier. A released event has no empty tier, so its tier count is the
 * tiers its field is placed in. Null for a contest with no lineup, or a tiered event not yet tiered.
 */
export function resolveLineupSize(
  rules: ContestRules | null | undefined,
  field: readonly Pick<SportEventParticipantView, 'valuation'>[],
): number | null {
  switch (rules?.contestType) {
    case ContestType.BUDGET_PICK:
      return rules.rosterSize;
    case ContestType.RANDOM_DRAW:
      return rules.picksPerEntry;
    case ContestType.TIERED:
    case ContestType.CLUTCH_CARD: {
      const tierCount = new Set(field.flatMap((row) => (row.valuation?.sportEventSlotTierId ? [row.valuation.sportEventSlotTierId] : []))).size;
      return tierCount === 0 ? null : getTieredRosterSize(tierCount, rules.picksPerTier);
    }
    // Game-pick contests hold no lineup, so there is no "of M" to state.
    case ContestType.PICK_EM:
    case ContestType.BRACKET:
    case ContestType.SURVIVOR:
    case ContestType.SQUARES:
    case undefined:
      return null;
  }
}

/**
 * Whether a contest scores an upset bonus (#1748): a knockout round-points contest with a bonus
 * per seed above 0. Every other scoring definition has no upset bonus to show.
 */
export function hasUpsetBonus(scoring: ContestScoringSettings): boolean {
  return scoring.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS
    && scoring.settings.upsetBonusPerSeed > 0;
}

/**
 * A contest's best-N counting rule from its configuration, or null when every pick counts (a
 * prediction contest).
 */
export function resolveContestCountingRule(
  configuration: ContestScoringConfigurationRow | null,
): ContestCountingRule | null {
  const rules = configuration?.rules;
  // A prediction contest scores its game picks, not its best N field members (#716).
  const countedScores = rules == null || !('countedScores' in rules)
    ? undefined
    : rules.countedScores;

  if (!countedScores) {
    return null;
  }

  return {
    type: 'BEST_N',
    count: countedScores,
  };
}

/**
 * The participant scoring definition a leaderboard ranks by, with its settings, read from the
 * contest's scoring configuration (#2018). There is no fallback (#246): a contest with no
 * configuration is `CONFIGURATION_MISSING`, and one scored by a correct pick or a squares box,
 * which no field leaderboard ranks, is `NOT_PARTICIPANT_SCORED`.
 */
export type ContestScoringResolution =
  | {
    ok: true;
    id: ParticipantScoringDefinitionId;
    definition: ParticipantScoringDefinition;
    scoring: ContestScoringSettings;
    /** The rounds the contest covers (#2014): only their results score. */
    coverage: ContestRoundCoverage;
    /** Which table holds its entries' roster picks (#3970), which settlement saves their results beside. */
    rosterPickPool: RosterPickPool;
  }
  | { ok: false; reason: ContestScoringResolutionFailure };

export type ContestScoringResolutionFailure = 'CONFIGURATION_MISSING' | 'NOT_PARTICIPANT_SCORED';

/**
 * The participant scoring definition a roster contest uses, with the rounds it covers and the
 * table its picks are in.
 * Don't use for: a bracket, whose board holds only its scoring (`resolveParticipantScoring`).
 */
export function resolveContestScoringDefinition(
  configuration: ContestScoringConfigurationRow | null,
): ContestScoringResolution {
  if (configuration === null) return { ok: false, reason: 'CONFIGURATION_MISSING' };
  const resolved = resolveParticipantScoring(configuration);
  return resolved.ok ? { ...resolved, coverage: configuration.coverage, rosterPickPool: configuration.rosterPickPool } : resolved;
}

/** The participant scoring definition a contest's scoring names, with its settings; the one resolver. */
export function resolveParticipantScoring(
  configuration: Pick<ContestScoringConfigurationRow, 'scoring'> | null,
): Omit<Extract<ContestScoringResolution, { ok: true }>, 'coverage' | 'rosterPickPool'> | Extract<ContestScoringResolution, { ok: false }> {
  if (configuration === null) return { ok: false, reason: 'CONFIGURATION_MISSING' };
  const { scoring } = configuration;
  if (!isParticipantScoring(scoring)) {
    return { ok: false, reason: 'NOT_PARTICIPANT_SCORED' };
  }
  const id = scoring.scoringDefinition;
  return { ok: true, id, definition: PARTICIPANT_SCORING_DEFINITIONS[id], scoring };
}

/**
 * One entry's standing (its score and counted picks) under the contest's rule; the one computation.
 */
export function buildContestEntryStanding(
  entry: ContestLeaderboardEntryInput,
  scoreById: Map<string, ParticipantScore>,
  countingRule: ContestCountingRule,
  direction: ScoreDirection,
): ContestEntryStandingRow {
  const scoredPicks = entry.picks
    .map((pick) => ({
      pick,
      participant: scoreById.get(pick.sportEventParticipantId) ?? null,
    }))
    .filter((row): row is {
      pick: ContestLeaderboardEntryInput['picks'][number];
      participant: ParticipantScore;
    } => row.participant !== null && row.participant.score !== null)
    .sort((left, right) =>
      compareScores(direction, left.participant.score, right.participant.score)
      || left.participant.name.localeCompare(right.participant.name)
      || left.pick.id.localeCompare(right.pick.id),
    );
  const countingPickIds = new Set(
    scoredPicks.slice(0, countingRule.count).map((row) => row.pick.id),
  );
  const picks: ScoredContestEntryPickRow[] = entry.picks
    .map((pick) => {
      const participant = scoreById.get(pick.sportEventParticipantId);
      if (!participant) {
        return null;
      }
      const isCounting = countingPickIds.has(pick.id);
      return {
        pickId: pick.id,
        sportEventParticipantId: pick.sportEventParticipantId,
        pickedAt: pick.pickedAt,
        isCounting,
        isDropped: participant.score !== null && !isCounting,
        participant,
      };
    })
    .filter((pick): pick is ScoredContestEntryPickRow => pick !== null)
    .sort((left, right) => compareScoredContestEntryPicks(direction, left, right));
  const countingScores: number[] = [];
  for (const pick of picks) {
    if (pick.isCounting && pick.participant.score !== null) {
      countingScores.push(pick.participant.score);
    }
  }

  return {
    entryId: entry.id,
    entryName: entry.name,
    entryNumber: entry.entryNumber,
    squadId: entry.squadId,
    squadName: entry.squad.name,
    score: countingScores.length > 0
      ? countingScores.reduce((sum, score) => sum + score, 0)
      : null,
    tiebreakerValue: entry.tiebreakerValue,
    position: null,
    displayPosition: null,
    scoredPickCount: scoredPicks.length,
    picks,
  };
}

/**
 * Ranks a contest's entry standings by score; entries tied on score are ordered by how close
 * their tiebreaker guess is to the event's actual value (#368, `tiebreakerDistance`), and those
 * still level share a place (`rankSortedStandings`). `tiebreakerActual` is null while the value
 * is not known or the contest has no tiebreaker. Every leaderboard reads this order.
 */
export function rankContestEntryStandings(
  entries: ContestEntryStandingRow[],
  direction: ScoreDirection,
  tiebreakerActual: number | null,
): ContestEntryStandingRow[] {
  const withDistance = entries.map((entry) => ({ entry, distance: tiebreakerDistance(entry.tiebreakerValue, tiebreakerActual) }));
  const sorted = withDistance.sort((left, right) =>
    compareScores(direction, left.entry.score, right.entry.score)
    || compareTieOrders(left.distance, right.distance)
    || left.entry.entryNumber - right.entry.entryNumber
    || left.entry.entryName.localeCompare(right.entry.entryName)
    || left.entry.entryId.localeCompare(right.entry.entryId),
  );
  const ranks = rankSortedStandings(sorted.map(({ entry, distance }) => ({ score: entry.score, tieOrder: distance })));
  return sorted.map(({ entry }, index) => ({ ...entry, ...ranks[index] }));
}

/** An entry's score in one event of its contest, live or frozen (#713). */
export interface ContestEntryEventScore {
  entryId: string;
  score: number | null;
  scoredPickCount: number;
}

/** An entry as the contest total ranks it: who it is, its total, and its place by that total. */
export interface ContestEntryTotal {
  entryId: string;
  entryName: string;
  entryNumber: number;
  /** The sum of the entry's scored events; null while none is scored. */
  score: number | null;
  /** Picks scored across its events. */
  scoredPickCount: number;
  position: number | null;
  displayPosition: string | null;
}

/**
 * The contest total (#713): each entry's scores in the events it submitted, summed, and ranked
 * by the contest's scoring direction. An entry with no score in any event is unscored. In a
 * one-event contest the total is that event's score, ranked as the event ranks it: pass the
 * event's places (`oneEventPlaces`, entry id to position) so tied totals keep the order the
 * event's tiebreaker gave them (#368). Over several events a guess belongs to one of them, so
 * pass null and tied totals share their place.
 */
export function rankContestTotals<Entry extends Pick<ContestLeaderboardEntryInput, 'id' | 'entryNumber' | 'name'>>(
  entries: readonly Entry[],
  eventScores: readonly ContestEntryEventScore[],
  direction: ScoreDirection,
  oneEventPlaces: ReadonlyMap<string, number | null> | null,
): Array<ContestEntryTotal & { entry: Entry }> {
  const scoresByEntry = new Map<string, ContestEntryEventScore[]>();
  for (const eventScore of eventScores) {
    scoresByEntry.set(eventScore.entryId, [...(scoresByEntry.get(eventScore.entryId) ?? []), eventScore]);
  }
  const totals = entries.map((entry) => {
    const scores = scoresByEntry.get(entry.id) ?? [];
    const scored = scores.flatMap((eventScore) => (eventScore.score === null ? [] : [eventScore.score]));
    return {
      entry,
      entryId: entry.id,
      entryName: entry.name,
      entryNumber: entry.entryNumber,
      score: scored.length > 0 ? scored.reduce((sum, score) => sum + score, 0) : null,
      scoredPickCount: scores.reduce((sum, eventScore) => sum + eventScore.scoredPickCount, 0),
      tieOrder: oneEventPlaces === null ? 0 : oneEventPlaces.get(entry.id) ?? Number.POSITIVE_INFINITY,
    };
  });
  const sorted = totals.sort((left, right) =>
    compareScores(direction, left.score, right.score)
    || compareTieOrders(left.tieOrder, right.tieOrder)
    || left.entryNumber - right.entryNumber
    || left.entryName.localeCompare(right.entryName)
    || left.entryId.localeCompare(right.entryId),
  );
  const ranks = rankSortedStandings(sorted.map((total) => ({ score: total.score, tieOrder: total.tieOrder })));
  return sorted.map(({ tieOrder: _tieOrder, ...total }, index) => ({ ...total, ...itemAt(ranks, index, 'rank') }));
}

/**
 * The places of a contest's one covered slot, by entry id, for `rankContestTotals`; null when it
 * covers several, whose tied totals share their place (#368).
 */
export function oneSlotPlaces(
  contest: Pick<Contest, 'coveredSlots'>,
  places: readonly { entryId: string; position: number | null }[],
): ReadonlyMap<string, number | null> | null {
  return contest.coveredSlots.length === 1 ? new Map(places.map((place) => [place.entryId, place.position])) : null;
}

/** A settled entry's frozen standing, as settlement wrote it. */
export interface SettledContestEntryStanding {
  contestEntryId: string;
  position: number | null;
  displayPosition: string | null;
  scoredPickCount: number;
  score: number | null;
}

/**
 * A settled event's rows as its settle saved them (#246, #3970, #4052), for the event a roster
 * board shows: each entry's total, place and scored picks from its frozen standing, in the frozen
 * order (unranked last), and each of its picks counting or dropped at the value it was saved with.
 * A provider correction after settlement moves none of it; `scores` give only how a pick's
 * participant did (its rounds, wins or stat line), which the board shows beside the saved value.
 *
 * Don't use for: an event not settled (`rankContestEntryStandings`), or the contest's totals
 * (`applySettledContestTotals`).
 */
export function settledContestEntryStandings(input: {
  submitted: readonly ContestLeaderboardEntryInput[];
  standings: readonly SettledContestEntryStanding[];
  settledPicks: readonly SettledSlotPick[];
  scores: readonly ParticipantScore[];
  direction: ScoreDirection;
}): ContestEntryStandingRow[] {
  const entryById = new Map(input.submitted.map((entry) => [entry.id, entry]));
  const savedByPick = new Map(input.settledPicks.map((pick) => [pick.pickId, pick]));
  const participantById = new Map(input.scores.map((score) => [score.sportEventParticipantId, score]));
  return input.standings
    .flatMap((standing) => {
      const entry = entryById.get(standing.contestEntryId);
      if (entry === undefined) return [];
      const picks = entry.picks.flatMap((pick): ScoredContestEntryPickRow[] => {
        const participant = participantById.get(pick.sportEventParticipantId);
        if (participant === undefined) return [];
        const saved = savedByPick.get(pick.id);
        if (saved === undefined) throw new Error(`Pick ${pick.id} of settled entry ${entry.id} has no saved result.`);
        return [{
          pickId: pick.id,
          sportEventParticipantId: pick.sportEventParticipantId,
          pickedAt: pick.pickedAt,
          isCounting: saved.result === RosterPickResult.COUNTED,
          isDropped: saved.result === RosterPickResult.DROPPED,
          participant: { ...participant, score: saved.scoredValue },
        }];
      });
      return [{
        entryId: entry.id,
        entryName: entry.name,
        entryNumber: entry.entryNumber,
        squadId: entry.squadId,
        squadName: entry.squad.name,
        score: standing.score,
        tiebreakerValue: entry.tiebreakerValue,
        position: standing.position,
        displayPosition: standing.displayPosition,
        scoredPickCount: standing.scoredPickCount,
        picks: picks.sort((left, right) => compareScoredContestEntryPicks(input.direction, left, right)),
      }];
    })
    .sort((left, right) =>
      (left.position ?? Number.MAX_SAFE_INTEGER) - (right.position ?? Number.MAX_SAFE_INTEGER)
      || left.entryNumber - right.entryNumber
      || left.entryName.localeCompare(right.entryName)
      || left.entryId.localeCompare(right.entryId));
}

/**
 * A settled contest's totals answer from its frozen standings (#713), as a settled event's
 * standings do (`settledContestEntryStandings`): each entry's total and rank are the frozen
 * ones, in the frozen order, unranked last; an entry with no standing sorts after them all.
 */
export function applySettledContestTotals<Total extends ContestEntryTotal>(
  totals: readonly Total[],
  standings: readonly SettledContestEntryStanding[],
): Total[] {
  const byEntryId = new Map(standings.map((standing) => [standing.contestEntryId, standing]));
  const rank = (total: Total) => {
    const standing = byEntryId.get(total.entryId);
    if (!standing) return Number.MAX_SAFE_INTEGER;
    return standing.position ?? Number.MAX_SAFE_INTEGER - 1;
  };
  return totals
    .map((total) => {
      const standing = byEntryId.get(total.entryId);
      return standing
        ? { ...total, score: standing.score, position: standing.position, displayPosition: standing.displayPosition }
        : total;
    })
    .sort((left, right) =>
      rank(left) - rank(right)
      || left.entryNumber - right.entryNumber
      || left.entryName.localeCompare(right.entryName)
      || left.entryId.localeCompare(right.entryId),
    );
}

/**
 * Picks in display order: scored picks best first, then unscored picks by pick time, then pick
 * id. Not a merit rule for the unscored ones — only a stable order.
 */
function compareScoredContestEntryPicks(
  direction: ScoreDirection,
  left: ScoredContestEntryPickRow,
  right: ScoredContestEntryPickRow,
): number {
  const leftScore = left.participant.score;
  const rightScore = right.participant.score;
  if (leftScore !== null && rightScore !== null) {
    return compareScores(direction, leftScore, rightScore)
      || left.participant.name.localeCompare(right.participant.name)
      || left.pickId.localeCompare(right.pickId);
  }
  if (leftScore !== null) return -1;
  if (rightScore !== null) return 1;

  return left.pickedAt.getTime() - right.pickedAt.getTime()
    || left.pickId.localeCompare(right.pickId);
}

