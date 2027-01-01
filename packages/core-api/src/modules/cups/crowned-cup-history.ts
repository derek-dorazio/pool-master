/**
 * A league's crowned cups, from the rows each crowning saved and nothing else (#3971). Its
 * dependencies carry no in-season read, so a contest, finish, definition or points profile cannot be
 * read for a crowned cup here (rules/domain-model-concepts.md §1 *A closed year is read from its own
 * record*). Only the squads' names are read as they are now, and the caller hands them in.
 */
import type { Clock } from '../../core/clock';
import type { CrownedCup, CrownedCupReader, CrownedCupRecord, CrownedCupResults, CrownedCupSquadRow, CrownedCupStandings } from '@poolmaster/shared/db';
import { CupContestCount, CupStatus, isCupRecentlyCrowned, markSharedPlaces, type Squad, withPodium } from '@poolmaster/shared/domain';
import { byName, type CrownedCupStandingsView, type CupChampionsView, type CupContestView, type CupIdentityView, type CupPlaceView, type CupSquadPointsView, type CupStandingView, type CupView, type SquadCupView } from './cup-views';

export interface CrownedCupHistoryDeps {
  crownedCups: Pick<CrownedCupReader, 'findCupsOfYear' | 'findStandingsOfYear' | 'findChampions' | 'findSquadCupsOfYear' | 'findSquadCups' | 'findSquadPoints' | 'findYearOf' | 'findCrowningResults'>;
  /** Only decides whether a cup was crowned in the last few days (`isCupRecentlyCrowned`). */
  now: Clock;
}

export class CrownedCupHistory {
  constructor(private readonly deps: CrownedCupHistoryDeps) {}

  /** The championship year of a crowned cup. */
  async yearOf(cupId: string): Promise<number | null> {
    return this.deps.crownedCups.findYearOf(cupId);
  }

  /** What a crowned cup's standings were worked out from, as its crowning saved it (`CupService.contestsCrowningDifferently`); null for an open cup. */
  async readCrowningResults(cupId: string): Promise<CrownedCupResults | null> {
    return this.deps.crownedCups.findCrowningResults(cupId);
  }

  /**
   * The league's crowned cups of one season with their standings and contests: the Cups page.
   * Don't use for: an open cup (`OpenCupReader.readCups`), or places without the contests (`readStandingsOfYear`).
   */
  async readCupsOfYear(leagueId: string, championshipYear: number, leagueSquads: readonly Squad[]): Promise<CupView[]> {
    return crownedCupViews(leagueId, await this.deps.crownedCups.findCupsOfYear(leagueId, championshipYear), leagueSquads, this.deps.now());
  }

  /** The final places of the league's crowned cups of one season: the year in review. */
  async readStandingsOfYear(leagueId: string, championshipYear: number, leagueSquads: readonly Squad[]): Promise<CrownedCupStandingsView[]> {
    return (await this.deps.crownedCups.findStandingsOfYear(leagueId, championshipYear)).map((row) => ({
      cup: crownedIdentity(row.cup),
      isShown: row.contestsCounted > 0,
      contestsCounted: row.contestsCounted,
      standings: crownedPlaces(row.standings, leagueSquads),
    }));
  }

  /**
   * Every crowned cup of the league with its champions: the crowned part of the All years summary.
   * Don't use for: an open cup's leaders (`OpenCupReader.readLeaders`).
   */
  async readChampions(leagueId: string, leagueSquads: readonly Squad[]): Promise<CupChampionsView[]> {
    return (await this.deps.crownedCups.findChampions(leagueId)).map((row) => ({
      cup: crownedIdentity(row.cup),
      isShown: row.contestsCounted > 0,
      contestsCounted: row.contestsCounted,
      winners: byName(leagueSquads.filter((squad) => row.championSquadIds.includes(squad.id))),
    }));
  }

  /** One squad's row of each crowned cup of one season: a year on its squad page. */
  async readSquadCupsOfYear(leagueId: string, squad: Squad, championshipYear: number): Promise<SquadCupView[]> {
    return (await this.deps.crownedCups.findSquadCupsOfYear(leagueId, squad.id, championshipYear)).map((row) => squadRowView(row, squad));
  }

  /** One squad's row of every crowned cup of the league: the crowned part of its whole history. */
  async readSquadCups(leagueId: string, squad: Squad): Promise<SquadCupView[]> {
    return (await this.deps.crownedCups.findSquadCups(leagueId, squad.id)).map((row) => squadRowView(row, squad));
  }

  /**
   * One squad's points in one crowned cup, contest by contest, as saved; null when the league has no
   * crowned cup of that id.
   * Don't use for: an open cup (`OpenCupReader.readSquadPoints`).
   */
  async readSquadPoints(leagueId: string, cupId: string, squad: Squad): Promise<CupSquadPointsView | null> {
    const crowned = await this.deps.crownedCups.findSquadPoints({ leagueId, cupId }, squad.id);
    return crowned === null ? null : {
      cup: crownedIdentity(crowned.cup),
      squad,
      points: crowned.points,
      contests: crowned.contests.map((contest) => ({
        id: contest.id,
        contestId: contest.contestId,
        name: contest.contestName,
        completedAt: contest.endedAt,
        finish: contest.finish,
        points: contest.finish?.points ?? 0,
      })),
    };
  }
}

function crownedIdentity(cup: CrownedCup): CupIdentityView {
  return { ...cup, status: CupStatus.CROWNED };
}

function squadRowView({ cup, standing, contestsCounted, squadCount }: CrownedCupSquadRow, squad: Squad): SquadCupView {
  return {
    cup: crownedIdentity(cup),
    isShown: contestsCounted > 0,
    contestsCounted,
    squadCount,
    standing: standing === null ? null : { ...standing, squad, movement: null },
  };
}

/** A crowned cup's places as saved, best first and squads sharing one in name order; every squad's, so a shared place reads as shared. */
function crownedPlaces(standings: CrownedCupStandings['standings'], leagueSquads: readonly Squad[]): CupPlaceView[] {
  const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
  return markSharedPlaces(standings)
    .flatMap(({ squadId, ...row }): CupPlaceView[] => {
      const squad = squadById.get(squadId);
      return squad === undefined ? [] : [{ ...row, squad, movement: null }];
    })
    .sort((left, right) => left.position - right.position || left.squad.name.localeCompare(right.squad.name));
}

/** The crowned cups' views, from what each crowning saved: only the squads' names are read as they are now. */
function crownedCupViews(leagueId: string, records: readonly CrownedCupRecord[], leagueSquads: readonly Squad[], now: Date): CupView[] {
  const squadById = new Map(leagueSquads.map((squad) => [squad.id, squad]));
  return records.map((record): CupView => {
    // The race runs in the order the contests ended, one with no end time first, as the crowning ranked them.
    const counted = record.contests
      .filter((contest) => contest.finishes.length > 0)
      .sort((left, right) => (left.endedAt?.getTime() ?? 0) - (right.endedAt?.getTime() ?? 0) || left.id.localeCompare(right.id));
    return {
      leagueId,
      cup: crownedIdentity(record.cup),
      crownedAt: record.crownedAt,
      standings: withPodium(crownedPlaces(record.standings, leagueSquads)).map((row): CupStandingView => {
        let total = 0;
        return {
          ...row,
          pointsAfter: counted.map((contest) => {
            total += contest.finishes.find((finish) => finish.squadId === row.squad.id)?.points ?? 0;
            return total;
          }),
        };
      }),
      contests: record.contests.map((contest): CupContestView => ({
        id: contest.id,
        contestId: contest.contestId,
        name: contest.contestName,
        contestType: contest.contestType,
        firstEventStartsAt: contest.firstEventStartsAt,
        completedAt: contest.endedAt,
        count: contest.finishes.length > 0 ? CupContestCount.COUNTED : CupContestCount.NO_RESULT,
        winners: contest.finishes.filter((finish) => finish.place === 1).flatMap((finish) => squadById.get(finish.squadId) ?? []),
      })),
      nextContestToCount: null,
      isShown: counted.length > 0,
      isOver: true,
      expectedCrowning: null,
      isRecentlyCrowned: isCupRecentlyCrowned(record.crownedAt, now),
      isProjectionOffered: false,
    };
  });
}
