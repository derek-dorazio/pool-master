/**
 * A league's contests as its cups read them (#3998): the contests owner's rows joined, by the ids
 * of the Season slots they cover, to the slot definitions the counting rule reads
 * (`contestCountsInCup`) and to when their events start.
 */
import type { ChampionshipEventReader, ChampionshipSeasonReader, CountableCupContest, CupContestReader, CupContestRow, CupRepository, LeagueCupContest, OpenCupContest } from '@poolmaster/shared/db';
import { contestCountsInCup, type CupDefinition } from '@poolmaster/shared/domain';

export interface CupContestsDeps {
  contests: CupContestReader;
  /** Which slot definition each covered Season slot plays. */
  seasons: Pick<ChampionshipSeasonReader, 'findSlotDefinitionIds'>;
  /** When the events on the covered slots start. */
  events: Pick<ChampionshipEventReader, 'findStartsOnSlots'>;
  /** What each of the league's cups counts, for which contests are cup contests. */
  cups: Pick<CupRepository, 'findCountingRules'>;
}

export class CupContests {
  constructor(private readonly deps: CupContestsDeps) {}

  /**
   * One contest in any status, a draft too, as a cup counts it; null when it is gone or has no
   * event yet: which cups it counts in, to make them or crown them.
   * Don't use for: a league's cup contests (`findCountable`, `findListed`).
   */
  async findContest(contestId: string): Promise<LeagueCupContest | null> {
    const row = await this.deps.contests.findContest(contestId);
    if (row === null) return null;
    return { ...countableOf(row, await this.deps.seasons.findSlotDefinitionIds(row.seasonSlotIds)), leagueId: row.leagueId };
  }

  /**
   * The league's contests of the Seasons named as a cup counts them, drafts left out, in no order:
   * what the places of an open cup, one squad's points in it and what holds its crowning are worked out from.
   * Don't use for: a list that shows or orders them by when they start (`findListed`).
   */
  async findCountable(leagueId: string, sportLeagueSeasonIds: readonly string[]): Promise<CountableCupContest[]> {
    const rows = await this.deps.contests.findOfSeasons(leagueId, sportLeagueSeasonIds);
    const definitionIds = await this.deps.seasons.findSlotDefinitionIds(slotIdsOf(rows));
    return rows.map((row) => countableOf(row, definitionIds));
  }

  /**
   * The league's contests of the Seasons named, drafts left out, each with when its first event
   * starts, the earliest first and level ones by id: an open cup's page, its projection and its crowning.
   * Don't use for: a cup's places alone (`findCountable`), or a crowned cup's contests (`CrownedCupReader`).
   */
  async findListed(leagueId: string, sportLeagueSeasonIds: readonly string[]): Promise<OpenCupContest[]> {
    const rows = await this.deps.contests.findOfSeasons(leagueId, sportLeagueSeasonIds);
    const slotIds = slotIdsOf(rows);
    const [definitionIds, starts] = await Promise.all([this.deps.seasons.findSlotDefinitionIds(slotIds), this.deps.events.findStartsOnSlots(slotIds)]);
    return rows
      .flatMap((row): OpenCupContest[] => {
        const times = row.seasonSlotIds.flatMap((slotId) => starts.get(slotId)?.getTime() ?? []);
        // Its last event can be taken off between the two reads: it then has no start, and no cup lists it.
        return times.length === 0 ? [] : [{ ...countableOf(row, definitionIds), firstEventStartsAt: new Date(Math.min(...times)) }];
      })
      .sort((left, right) => left.firstEventStartsAt.getTime() - right.firstEventStartsAt.getTime() || left.id.localeCompare(right.id));
  }

  /**
   * Which of the league's contests of these championship years one of its cups counts, open or
   * crowned (#2035): what a championship on Cup contests counts, and each contest's cup mark as its
   * year closes. Drafts are left out, as in every cup.
   */
  async findIdsCountedInCups(leagueId: string, championshipYears: readonly number[]): Promise<ReadonlySet<string>> {
    const rules = await this.deps.cups.findCountingRules(leagueId, championshipYears);
    if (rules.length === 0) return new Set();
    const definitions = new Map<string, CupDefinition[]>();
    for (const { sportLeagueSeasonId, definition } of rules) definitions.set(sportLeagueSeasonId, [...(definitions.get(sportLeagueSeasonId) ?? []), definition]);
    const contests = await this.findCountable(leagueId, [...definitions.keys()]);
    return new Set(contests
      .filter((contest) => definitions.get(contest.sportLeagueSeasonId)?.some((definition) => contestCountsInCup(contest, definition)))
      .map((contest) => contest.id));
  }
}

function slotIdsOf(rows: readonly CupContestRow[]): string[] {
  return [...new Set(rows.flatMap((row) => row.seasonSlotIds))];
}

function countableOf(row: CupContestRow, definitionIds: ReadonlyMap<string, string>): CountableCupContest {
  return {
    id: row.id,
    sportLeagueSeasonId: row.sportLeagueSeasonId,
    name: row.name,
    status: row.status,
    contestType: row.contestType,
    countsInCups: row.countsInCups,
    slotDefinitionIds: row.seasonSlotIds.map((slotId) => {
      const definitionId = definitionIds.get(slotId);
      // A contest's slot is never deleted while it covers it, and every slot plays a definition.
      if (definitionId === undefined) throw new Error(`Season slot ${slotId} of contest ${row.id} was not found.`);
      return definitionId;
    }),
    completedAt: row.completedAt,
  };
}
