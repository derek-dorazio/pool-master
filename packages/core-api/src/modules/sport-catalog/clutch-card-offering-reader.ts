/**
 * Which sport leagues offer the Clutch Card (#2030), judged by `offersClutchCard`, the one rule. It
 * joins what three owners hold: a league's profiles and the provider leagues its syncs read (the
 * sport catalog), what those can give (the provider data), and the contests a change would strand
 * (the contests).
 */
import type { ChampionshipSeasonReader, ClutchCardLeagueRepository, ClutchCardLeagueRow, PlayerPickContestReader, ProviderSettingsRepository } from '@poolmaster/shared/db';
import { offersClutchCard, type ClutchCardLeague } from '@poolmaster/shared/domain';

/** A sport league whose box scores sync reads a provider, with how many player-pick contests it has not yet finished (#3536). */
export interface StatsReadingLeague extends ClutchCardLeague {
  id: string;
  name: string;
  unfinishedCount: number;
}

/**
 * Player-pick contests not yet finished (#3557): the first `STRANDED_CLUTCH_CARDS_NAMED` by name,
 * how many more there are past them, and how many in all.
 */
export interface UnfinishedPlayerPickContests {
  contests: UnfinishedPlayerPickContest[];
  more: number;
  total: number;
}

/** One of them, with the sport league it is on. */
export interface UnfinishedPlayerPickContest {
  id: string;
  name: string;
  sportLeagueName: string;
}

export interface ClutchCardOfferingReaderDeps {
  leagues: ClutchCardLeagueRepository;
  providers: Pick<ProviderSettingsRepository, 'findPlayerDataOfLeagues' | 'holdProviderOfLeague' | 'holdForStatsEdit'>;
  contests: Pick<PlayerPickContestReader, 'findUnfinished' | 'countUnfinishedBySeason'>;
  /** The sport league of each Season a contest is on: named for the contests listed, its id alone for a count. */
  seasons: Pick<ChampionshipSeasonReader, 'findIdentities' | 'findSportLeagueIds'>;
}

/** A sport league as `offersClutchCard` judges it. */
type JudgedLeague = ClutchCardLeague & Pick<ClutchCardLeagueRow, 'id' | 'name'>;

export class ClutchCardOfferingReader {
  constructor(private readonly deps: ClutchCardOfferingReaderDeps) {}

  /** The ids, of those asked about, of the leagues that offer it, in two reads however many. */
  async findOfferingLeagueIds(sportLeagueIds: readonly string[]): Promise<Set<string>> {
    return new Set((await this.judgedLeagues(sportLeagueIds)).filter(offersClutchCard).map((league) => league.id));
  }

  /**
   * A new player-pick contest's check (#3520): holds the league's row `FOR SHARE` in the caller's
   * unit of work, then answers, when the league offers the Clutch Card, the scoring profile its
   * player picks are scored by (its `platformScoringProfileId`), which the contest copies; else
   * null. The hold keeps a profile edit (`holdUnfinishedPlayerPickContests`) waiting until the
   * contest is in, so the edit sees it.
   */
  async holdOfferedScoringProfileId(sportLeagueId: string): Promise<string | null> {
    await this.deps.leagues.holdForContestCreate(sportLeagueId);
    const league = (await this.judgedLeagues([sportLeagueId])).at(0);
    return league !== undefined && offersClutchCard(league) ? league.platformScoringProfileId : null;
  }

  /**
   * A profile edit's check (#3520): holds the league's row `FOR NO KEY UPDATE` in the caller's unit of
   * work, then answers its unfinished player-pick contests. A player-pick contest being created
   * waits for the edit, and then reads the league as the edit left it.
   */
  async holdUnfinishedPlayerPickContests(sportLeagueId: string): Promise<UnfinishedPlayerPickContests> {
    await this.deps.leagues.holdForProfileEdit([sportLeagueId]);
    return this.findUnfinishedPlayerPickContests([sportLeagueId]);
  }

  /**
   * The leagues' unfinished player-pick contests, read with no hold (#3536): for a preview, which
   * writes nothing, and for a refusal once its leagues are held. A change that writes holds the
   * league first (`holdUnfinishedPlayerPickContests`).
   */
  async findUnfinishedPlayerPickContests(sportLeagueIds: readonly string[]): Promise<UnfinishedPlayerPickContests> {
    const { contests, total } = await this.deps.contests.findUnfinished(sportLeagueIds);
    const seasons = await this.deps.seasons.findIdentities(contests.map((contest) => contest.sportLeagueSeasonId));
    const named = contests.flatMap(({ id, name, sportLeagueSeasonId }) => {
      const season = seasons.get(sportLeagueSeasonId);
      return season === undefined ? [] : [{ id, name, sportLeagueName: season.sportLeagueName }];
    });
    return { contests: named, more: total - named.length, total };
  }

  /**
   * A sync change's hold on the player stats flag of the provider it moves the box scores sync to
   * (#3536): the provider's row `FOR SHARE`, taken before the sport league's
   * (`architecture-rules.md` §5), so a provider's player stats are not turned off between the
   * change reading them and its commit.
   */
  holdStatsProviderOf(providerLeagueId: string): Promise<void> {
    return this.deps.providers.holdProviderOfLeague(providerLeagueId);
  }

  /**
   * Turning a provider's player stats off (#3536): holds the provider's row, then the row of each
   * sport league whose box scores sync reads one of its provider leagues, in id order
   * (`architecture-rules.md` §5), then answers each such league, as the Clutch Card offer judges it,
   * with how many player-pick contests it has not yet finished.
   */
  async holdLeaguesReadingStatsFrom(providerId: string): Promise<StatsReadingLeague[]> {
    await this.deps.providers.holdForStatsEdit(providerId);
    const ids = await this.deps.leagues.findIdsReadingStatsFrom(providerId);
    if (ids.length === 0) return [];
    await this.deps.leagues.holdForProfileEdit(ids);
    const [leagues, unfinished] = await Promise.all([this.judgedLeagues(ids), this.deps.contests.countUnfinishedBySeason(ids)]);
    const leagueIds = await this.deps.seasons.findSportLeagueIds([...unfinished.keys()]);
    const countOf = new Map<string, number>();
    for (const [seasonId, count] of unfinished) {
      const sportLeagueId = leagueIds.get(seasonId);
      if (sportLeagueId !== undefined) countOf.set(sportLeagueId, (countOf.get(sportLeagueId) ?? 0) + count);
    }
    return leagues.map((league) => ({ ...league, unfinishedCount: countOf.get(league.id) ?? 0 }));
  }

  /** The leagues as `offersClutchCard` judges them: their profiles, and what the provider leagues their syncs read can give. */
  private async judgedLeagues(sportLeagueIds: readonly string[]): Promise<JudgedLeague[]> {
    const leagues = await this.deps.leagues.findLeagues(sportLeagueIds);
    const playerData = await this.deps.providers.findPlayerDataOfLeagues(leagues.flatMap((league) => league.syncs.map((sync) => sync.providerLeagueId)));
    return leagues.map(({ syncs, ...league }) => ({
      ...league,
      syncProviders: syncs.flatMap(({ syncKind, providerLeagueId }) => {
        const data = playerData.get(providerLeagueId);
        return data === undefined ? [] : [{ syncKind, mapping: { providerHasPlayerStats: data.hasPlayerStats, providerLeagueListsPlayers: data.listsPlayers } }];
      }),
    }));
  }
}
