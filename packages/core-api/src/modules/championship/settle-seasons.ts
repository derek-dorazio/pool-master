/**
 * What a championship year's settle date is worked out from (`championshipYearSettlesAt`, #2666):
 * each of its Seasons' real slots, joined to the stat correction window of the provider league its
 * scores come from, which the provider data's owner holds (#3998).
 */
import type { ChampionshipSeasonReader, ProviderSettingsRepository, SettleSeasonSlots } from '@poolmaster/shared/db';
import type { ChampionshipYearSeasonSlots } from '@poolmaster/shared/domain';

/** One Season of a championship year as its settle date reads it. */
export type SettleSeason = ChampionshipYearSeasonSlots & Pick<SettleSeasonSlots, 'sportLeagueId' | 'sportLeagueSeasonId'>;

export interface SettleSeasonsDeps {
  seasons: Pick<ChampionshipSeasonReader, 'findSettleSlots'>;
  providers: Pick<ProviderSettingsRepository, 'findStatCorrectionHours'>;
}

export class SettleSeasons {
  constructor(private readonly deps: SettleSeasonsDeps) {}

  /**
   * Each championship year's Seasons with their real slots counted, their latest end and their
   * correction window, by year; a year with no Season has no entry. The same few reads however many years.
   */
  async readSettleSeasons(championshipYears: readonly number[]): Promise<ReadonlyMap<number, SettleSeason[]>> {
    const seasons = await this.deps.seasons.findSettleSlots(championshipYears);
    const hours = await this.deps.providers.findStatCorrectionHours([...new Set(seasons.flatMap((season) => season.scoresProviderLeagueId ?? []))]);
    const byYear = new Map<number, SettleSeason[]>();
    for (const { championshipYear, scoresProviderLeagueId, ...season } of seasons) {
      const rows = byYear.get(championshipYear) ?? [];
      // A sport league no provider syncs has nothing corrected.
      rows.push({ ...season, statCorrectionHours: (scoresProviderLeagueId === null ? undefined : hours.get(scoresProviderLeagueId)) ?? 0 });
      byYear.set(championshipYear, rows);
    }
    return byYear;
  }
}
