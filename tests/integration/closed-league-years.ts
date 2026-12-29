/**
 * Closing a league's seeded years against Postgres: each open cup crowned by the cup owner's write
 * and each year closed by the year-end job's own service, so a test reads the rows those save.
 */
import { CupTrophy, type CupStanding } from '@poolmaster/shared/domain';
import { ChampionshipYearCloseService } from '../../packages/core-api/src/modules/championship/year-close-service';
import { testDomainEvents } from '../support/domain-events';
import { calledVia } from '../support/in-memory-background-jobs';
import { STANDARD_PROFILE } from '../support/points-profiles';
import { asWriteRouteCalls, getPrisma, integrationAdapters, integrationBackgroundJobs, integrationOwners, viaJobUnit } from './helpers';

/** The CLOSE_LEAGUE_CHAMPIONSHIP_YEAR job's close, as the job runs it. */
export function championshipYearCloser(now: () => Date) {
  const adapters = integrationAdapters();
  const { championship, contests, cups } = integrationOwners();
  return calledVia(new ChampionshipYearCloseService({
    years: championship.leagueChampionshipYears,
    contestYears: contests.contestYears,
    cups: cups.cups,
    contests: adapters.trophyContests,
    squads: adapters.squads,
    leagues: adapters.leagues,
    pointsProfiles: adapters.pointsProfiles,
    championshipProfiles: adapters.championshipProfiles,
    cupContests: adapters.cupContests,
    domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }),
    now,
  }), viaJobUnit);
}

/**
 * Crowns each of the league's open cups of the years, counting the league's final contests of the
 * cup's Season with the squads in the order they placed in the first, and closes each year. The
 * crowning rules are not the subject here: `cup-crowning-jobs.integration` covers those.
 */
export async function crownAndCloseYears(leagueId: string, championshipYears: readonly number[]): Promise<void> {
  const prisma = getPrisma();
  const cups = asWriteRouteCalls(integrationOwners().cups.cups);
  const closer = championshipYearCloser(() => new Date());
  for (const championshipYear of championshipYears) {
    const open = await prisma.cup.findMany({ where: { leagueId, status: 'OPEN', sportLeagueSeason: { championshipYear } }, select: { id: true, sportLeagueSeasonId: true, sportLeagueSeason: { select: { sportLeague: { select: { name: true } } } } } });
    for (const cup of open) {
      const contests = await prisma.contest.findMany({
        where: { leagueId, sportLeagueSeasonId: cup.sportLeagueSeasonId, status: 'COMPLETED' },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, contestType: true, endsAt: true, squadFinishes: { orderBy: { place: 'asc' }, select: { squadId: true, place: true, tiedCount: true, rankedEntryCount: true } } },
      });
      const crowned = await cups.crown(cup.id, {
        crownedAt: new Date(),
        pointsProfileId: STANDARD_PROFILE.id,
        championshipYear,
        sportLeagueName: cup.sportLeagueSeason.sportLeague.name,
        standings: (contests.at(0)?.squadFinishes ?? []).map((finish): CupStanding => ({
          cupId: cup.id, squadId: finish.squadId, position: finish.place, displayPosition: String(finish.place), points: 1000 - finish.place,
          wins: 0, podiums: 0, contestsCounted: contests.length, trophy: finish.place === 1 ? CupTrophy.CHAMPION : null,
        })),
        contests: contests.map((contest) => ({
          contestId: contest.id, contestName: contest.name, contestType: contest.contestType, firstEventStartsAt: contest.endsAt ?? new Date(), endedAt: contest.endsAt,
          rankedEntryCount: contest.squadFinishes.length,
          finishes: contest.squadFinishes.map(({ squadId, place, tiedCount }) => ({ squadId, place, tiedCount, points: 1000 - place })),
        })),
      });
      if (crowned.status !== 'crowned') throw new Error(`fixture: cup ${cup.id} was not crowned (${crowned.status})`);
    }
    const { changedCount } = await closer.closeJobYear({ leagueId, championshipYear });
    if (changedCount !== 1) throw new Error(`fixture: the league's ${String(championshipYear)} did not close`);
  }
}
