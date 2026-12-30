/**
 * Players' composite totals in one contest (#2030), joined from their owners (#3993): the contest's
 * profile and slots, the profile's weights, the scores and the box score stats.
 */
import type { GamePlayerScoreRepository, GamePlayerStatRepository, PlatformScoringProfileRepository, PlayerPickContestReader, ScoringProfileWeight } from '@poolmaster/shared/db';
import type { SportStat } from '@poolmaster/shared/domain';

/** One stat of a player's line over a contest's covered Games: a stat the contest's profile weights, with that weight, and its stored values summed. */
export interface CompositeStat {
  weight: ScoringProfileWeight;
  value: number;
}

/**
 * One player's composite total over a contest's covered Games (#2030): the sum of their stored Game
 * scores under one profile, the Games scored, when the latest of them was written, and their stat
 * line, each stored box-score stat the profile weights summed over the same Games, in the profile's
 * order.
 */
export interface CompositeTotal {
  participantId: string;
  total: number;
  gameCount: number;
  asOf: Date;
  stats: CompositeStat[];
}

/** What a caller of the reader holds. */
export type CompositeTotalsReads = Pick<CompositeTotalsReader, 'findCompositeTotals'>;

export interface CompositeTotalsReaderDeps {
  readonly contests: Pick<PlayerPickContestReader, 'findCompositeScope'>;
  readonly profiles: Pick<PlatformScoringProfileRepository, 'findWeights'>;
  readonly scores: Pick<GamePlayerScoreRepository, 'sumScores'>;
  readonly stats: Pick<GamePlayerStatRepository, 'sumStats'>;
}

export class CompositeTotalsReader {
  constructor(private readonly deps: CompositeTotalsReaderDeps) {}

  /**
   * The players' composite totals in one contest: their stored Game scores under the contest's
   * scoring profile, in the event's Games of the Season slots the contest covers, summed per player,
   * with their stat line over the same Games. A player with no scored Game is left out, and a
   * contest with no profile scores none. Four reads, however many players or Games.
   * Called by: a player-pick contest's board and its settlement (`scoreContestField`).
   * Don't use for: a rating window's scores (`GamePlayerScoreRepository.findScoresUnder`).
   */
  async findCompositeTotals({ contestId, sportEventId, participantIds }: { contestId: string; sportEventId: string; participantIds: readonly string[] }): Promise<CompositeTotal[]> {
    if (participantIds.length === 0) return [];
    const scope = await this.deps.contests.findCompositeScope(contestId);
    if (scope === null) return [];
    const { platformScoringProfileId, seasonSlotIds } = scope;
    const covered = { sportEventId, seasonSlotIds };
    const weights = (await this.deps.profiles.findWeights([platformScoringProfileId])).get(platformScoringProfileId) ?? [];
    const [totals, stats] = await Promise.all([
      this.deps.scores.sumScores(platformScoringProfileId, covered, participantIds),
      this.deps.stats.sumStats(covered, participantIds, weights.map((weight) => weight.stat)),
    ]);
    const lines = new Map<string, Map<SportStat, number>>();
    for (const { participantId, stat, value } of stats) lines.set(participantId, (lines.get(participantId) ?? new Map<SportStat, number>()).set(stat, value));
    return totals.map((total) => ({
      ...total,
      // In the profile's order: each weight the player has stored stats for.
      stats: weights.flatMap((weight) => {
        const value = lines.get(total.participantId)?.get(weight.stat);
        return value === undefined ? [] : [{ weight, value }];
      }),
    }));
  }
}
