/**
 * A league's final contests with what names and keys their perpetual trophy (#1996, #3998): the
 * contests owner's rows joined, by id, to their Season, the slot definitions they cover, their
 * event's name and their finishes. One join for the open years' trophies and record book and for
 * the year's close, so the trophy key a close saves is built from the same parts the open year shows.
 * Don't use for: a closed year's trophies, which are read from what the close saved (`ClosedHistoryReader`).
 */
import type {
  ChampionshipEventReader,
  ChampionshipSeasonReader,
  ContestFinishRepository,
  FinalContestReader,
  FinalContestSetup,
  HistoryContest,
  HistoryContestTrophy,
  LeagueChampionshipYearKey,
  SeasonIdentity,
  SquadTrophyRun,
  TrophyRun,
  TrophySlotDefinition,
  YearCloseContest,
} from '@poolmaster/shared/db';
import { compareCoveredSlots, type ContestSquadFinish, type EventNameFields, soleItem, trophyKeyOf } from '@poolmaster/shared/domain';

export interface TrophyContestsDeps {
  contests: Pick<FinalContestReader, 'findSetupsOfOpenYears' | 'findSetupsWithEntriesOfYear'>;
  seasons: Pick<ChampionshipSeasonReader, 'findIdentities' | 'findPreviousIds' | 'findTrophyDefinitions'>;
  events: Pick<ChampionshipEventReader, 'findNamesOnSlots'>;
  finishes: Pick<ContestFinishRepository, 'findOfContests' | 'findWinnersAndSquadFinishes'>;
}

/** What a contest's own rows do not hold of its trophy and its Season. */
interface TrophyContestParts {
  season: SeasonIdentity;
  /** The definitions of the Season slots it covers, each once, in play order. */
  slotDefinitions: TrophySlotDefinition[];
  /** The name of the event on its covered slots when there is exactly one; else null. */
  event: EventNameFields | null;
}

export class TrophyContests {
  constructor(private readonly deps: TrophyContestsDeps) {}

  /**
   * The league's final contests of its open years with every squad's finish, squares aside, in the
   * order they settled: the record book.
   * Don't use for: who won each trophy (`readTrophyRuns`), or one squad's place in each run
   * (`readSquadTrophyRuns`).
   */
  async readHistoryContests(leagueId: string, closedYears: readonly number[]): Promise<HistoryContest[]> {
    const contests = await this.deps.contests.findSetupsOfOpenYears(leagueId, closedYears);
    const [partsOf, previousSeasons, finishes] = await Promise.all([
      this.readParts(contests),
      this.deps.seasons.findPreviousIds(seasonIdsOf(contests)),
      this.deps.finishes.findOfContests(contests.map((contest) => contest.id)),
    ]);
    const finishesOf = byContest(finishes);
    return contests.map((contest): HistoryContest => {
      const parts = partsOf(contest);
      const placed = finishesOf.get(contest.id) ?? [];
      return {
        ...runOf(contest, parts),
        contestId: contest.id,
        previousSeasonId: previousSeasons.get(contest.sportLeagueSeasonId) ?? null,
        rankedEntryCount: placed.at(0)?.rankedEntryCount ?? 0,
        trophy: trophyOf(contest, parts),
        finishes: placed.map(({ squadId, place, tiedCount }) => ({ squadId, place, tiedCount })),
      };
    });
  }

  /**
   * The league's final contests of its open years that are a run of a perpetual trophy, each with
   * who won it, in the order they settled: the trophies page.
   * Don't use for: the record book, which reads every finish (`readHistoryContests`), or one
   * squad's plates and places (`readSquadTrophyRuns`).
   */
  async readTrophyRuns(leagueId: string, closedYears: readonly number[]): Promise<TrophyRun[]> {
    const runs = await this.readOpenRuns(leagueId, closedYears);
    const winnersOf = byContest(await this.deps.finishes.findWinnersAndSquadFinishes(runs.map((run) => run.id), null));
    return runs.map((run) => ({ ...run, winnerSquadIds: (winnersOf.get(run.id) ?? []).map((finish) => finish.squadId) }));
  }

  /**
   * The league's final contests of its open years that are a run of a perpetual trophy, each with
   * who won it, the squad's finish in it and how many entries it ranked, in the order they settled:
   * a squad's plates and recurring contests.
   * Don't use for: the trophies page (`readTrophyRuns`), or every squad's finish (`readHistoryContests`).
   */
  async readSquadTrophyRuns(leagueId: string, squadId: string, closedYears: readonly number[]): Promise<SquadTrophyRun[]> {
    const runs = await this.readOpenRuns(leagueId, closedYears);
    // Every finish of a contest carries how many entries it ranked, so a 1st place's says it where the squad has none.
    const finishesOf = byContest(await this.deps.finishes.findWinnersAndSquadFinishes(runs.map((run) => run.id), squadId));
    return runs.map((run) => {
      const finishes = finishesOf.get(run.id) ?? [];
      const own = finishes.find((finish) => finish.squadId === squadId);
      return {
        ...run,
        contestId: run.id,
        winnerSquadIds: finishes.filter((finish) => finish.place === 1).map((finish) => finish.squadId),
        rankedEntryCount: finishes.at(0)?.rankedEntryCount ?? 0,
        squadFinish: own === undefined ? null : { place: own.place, tiedCount: own.tiedCount },
      };
    });
  }

  /**
   * The league's final contests of one championship year, squares too, with their entries and
   * finishes, in the order they settled: what the year's close copies, once.
   * Don't use for: a page (`readHistoryContests`, `readTrophyRuns`).
   */
  async readCloseContests(key: LeagueChampionshipYearKey): Promise<YearCloseContest[]> {
    const contests = await this.deps.contests.findSetupsWithEntriesOfYear(key);
    const [partsOf, previousSeasons, finishes] = await Promise.all([
      this.readParts(contests),
      this.deps.seasons.findPreviousIds(seasonIdsOf(contests)),
      this.deps.finishes.findOfContests(contests.map((contest) => contest.id)),
    ]);
    const finishesOf = byContest(finishes);
    return contests.map(({ sportLeagueSeasonId, seasonSlotIds, ...contest }): YearCloseContest => {
      const { season, slotDefinitions, event } = partsOf({ id: contest.id, sportLeagueSeasonId, seasonSlotIds });
      return {
        ...contest,
        slotDefinitions,
        event,
        sportLeagueId: season.sportLeagueId,
        sportLeagueName: season.sportLeagueName,
        season: { id: season.id, name: season.name },
        previousSeasonId: previousSeasons.get(sportLeagueSeasonId) ?? null,
        finishes: (finishesOf.get(contest.id) ?? []).map(({ squadId, place, tiedCount, rankedEntryCount }) => ({ squadId, place, tiedCount, rankedEntryCount })),
      };
    });
  }

  /** The open years' contests that earn a trophy, before anybody's finish in them. */
  private async readOpenRuns(leagueId: string, closedYears: readonly number[]): Promise<Array<Omit<TrophyRun, 'winnerSquadIds'>>> {
    const contests = await this.deps.contests.findSetupsOfOpenYears(leagueId, closedYears);
    const partsOf = await this.readParts(contests);
    // Whether a contest earns a trophy is `trophyKeyOf`'s to say, so a caller reads finishes only of those that do.
    return contests.flatMap((contest) => {
      const parts = partsOf(contest);
      const trophy = trophyOf(contest, parts);
      return trophy === null ? [] : [{ ...runOf(contest, parts), trophy }];
    });
  }

  /** Each contest's Season, slot definitions and event name, asked of their owners once for them all. */
  private async readParts(contests: readonly FinalContestSetup[]): Promise<(contest: Pick<FinalContestSetup, 'id' | 'sportLeagueSeasonId' | 'seasonSlotIds'>) => TrophyContestParts> {
    const slotIds = [...new Set(contests.flatMap((contest) => contest.seasonSlotIds))];
    const [seasons, definitions, events] = await Promise.all([
      this.deps.seasons.findIdentities(seasonIdsOf(contests)),
      this.deps.seasons.findTrophyDefinitions(slotIds),
      this.deps.events.findNamesOnSlots(slotIds),
    ]);
    return ({ id, sportLeagueSeasonId, seasonSlotIds }) => {
      const season = seasons.get(sportLeagueSeasonId);
      // A Season with a contest is never deleted, so a miss is a broken row.
      if (season === undefined) throw new Error(`Season ${sportLeagueSeasonId} of contest ${id} was not found.`);
      const covered = [...new Map(seasonSlotIds.flatMap((slotId) => {
        const definition = definitions.get(slotId);
        return definition === undefined ? [] : [[definition.id, definition] as const];
      })).values()].sort(compareCoveredSlots);
      // The contest's event, named only when it covers exactly one.
      const onlyEvent = soleItem([...new Map(seasonSlotIds.flatMap((slotId) => {
        const event = events.get(slotId);
        return event === undefined ? [] : [[event.sportEventId, event.name] as const];
      })).values()]);
      return {
        season,
        slotDefinitions: covered.map((definition) => ({ id: definition.id, name: definition.name, awardsTrophy: definition.awardsTrophy })),
        event: onlyEvent ?? null,
      };
    };
  }
}

function seasonIdsOf(contests: readonly FinalContestSetup[]): string[] {
  return [...new Set(contests.map((contest) => contest.sportLeagueSeasonId))];
}

function byContest(finishes: readonly ContestSquadFinish[]): ReadonlyMap<string, ContestSquadFinish[]> {
  const grouped = new Map<string, ContestSquadFinish[]>();
  for (const finish of finishes) {
    const rows = grouped.get(finish.contestId);
    if (rows === undefined) grouped.set(finish.contestId, [finish]);
    else rows.push(finish);
  }
  return grouped;
}

function runOf(contest: FinalContestSetup, { season }: TrophyContestParts): Omit<TrophyRun, 'trophy' | 'winnerSquadIds'> {
  return {
    id: contest.id,
    name: contest.name,
    contestType: contest.contestType,
    sportLeagueId: season.sportLeagueId,
    sportLeagueName: season.sportLeagueName,
    season: { id: season.id, name: season.name, championshipYear: season.championshipYear },
    completedAt: contest.endedAt,
    settledAt: contest.settledAt,
  };
}

/** The perpetual trophy a contest is a run of, by `trophyKeyOf`; null for none, as for a contest made from no setup. */
function trophyOf({ template, typeDefinition }: FinalContestSetup, { slotDefinitions, event }: TrophyContestParts): HistoryContestTrophy | null {
  if (template === null) return null;
  const key = trophyKeyOf({ templateId: template.id, coverageMode: template.coverageMode, typeDefinition, slotDefinitions });
  return key === null ? null : { key, setupName: template.name, soleSlotName: soleItem(slotDefinitions)?.name ?? null, event };
}
