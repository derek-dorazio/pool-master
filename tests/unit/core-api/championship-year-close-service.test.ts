/**
 * The championship year close (#2021): a league's year closes once nothing in it is unfinished,
 * is stored once, and never reopens. The repository is an in-memory stand-in for its port; what
 * the year state counts is tested against Postgres.
 */
import type { ChampionshipYearState, ClosedChampionshipYear, LeagueChampionshipYearKey, LeagueChampionshipYearRepository } from '@poolmaster/shared/db';
import { ChampionshipYearCloseService } from '../../../packages/core-api/src/modules/championship/year-close-service';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from '../../support/points-profiles';

const NOW = new Date('2026-02-10T12:00:00.000Z');
const LATER = new Date('2026-03-01T12:00:00.000Z');
const NFL_2025: LeagueChampionshipYearKey = { leagueId: 'league-1', championshipYear: 2025 };

const OPEN_STATE: ChampionshipYearState = { contestCount: 2, unfinishedContestCount: 0, unfinishedSeasonPhaseCount: 0, uncrownedCupCount: 0 };

/** The port over a few rows: closed years, each year's state, and which contests and Seasons reach which years. */
class InMemoryChampionshipYears implements Omit<LeagueChampionshipYearRepository, 'readCalendarInput'> {
  closed = new Map<string, ClosedChampionshipYear>();
  states = new Map<string, ChampionshipYearState>();
  contestYears = new Map<string, LeagueChampionshipYearKey>();
  seasonYears = new Map<string, LeagueChampionshipYearKey[]>();

  private keyOf({ leagueId, championshipYear }: LeagueChampionshipYearKey): string {
    return `${leagueId}:${String(championshipYear)}`;
  }

  setState(key: LeagueChampionshipYearKey, state: Partial<ChampionshipYearState>): void {
    this.states.set(this.keyOf(key), { ...OPEN_STATE, ...state });
  }

  async findClosedYears(leagueId: string): Promise<ClosedChampionshipYear[]> {
    return [...this.closed].filter(([key]) => key.startsWith(`${leagueId}:`)).map(([, row]) => row);
  }

  async isClosed(key: LeagueChampionshipYearKey): Promise<boolean> {
    return this.closed.has(this.keyOf(key));
  }

  async readYearState(key: LeagueChampionshipYearKey): Promise<ChampionshipYearState> {
    return this.states.get(this.keyOf(key)) ?? { contestCount: 0, unfinishedContestCount: 0, unfinishedSeasonPhaseCount: 0, uncrownedCupCount: 0 };
  }

  async close(key: LeagueChampionshipYearKey, closedAt: Date): Promise<boolean> {
    if (this.closed.has(this.keyOf(key))) return false;
    this.closed.set(this.keyOf(key), { championshipYear: key.championshipYear, closedAt, platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id });
    return true;
  }

  async findContestYear(contestId: string): Promise<LeagueChampionshipYearKey | null> {
    return this.contestYears.get(contestId) ?? null;
  }

  async findLeagueYearsOfSeason(sportLeagueSeasonId: string): Promise<LeagueChampionshipYearKey[]> {
    return this.seasonYears.get(sportLeagueSeasonId) ?? [];
  }
}

function build(now = NOW) {
  const years = new InMemoryChampionshipYears();
  return { years, service: new ChampionshipYearCloseService({ years, now: () => now }) };
}

describe('ChampionshipYearCloseService (#2021)', () => {
  it('closes a year once every contest in it is final and every Season phase of it has completed, stamped with when it closed', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});

    await expect(service.closeYear(NFL_2025)).resolves.toBe(true);
    expect(await years.findClosedYears('league-1')).toEqual([expect.objectContaining({ championshipYear: 2025, closedAt: NOW })]);
  });

  it('keeps a year open while a contest in it is not final, a Season phase of it has not completed, or a cup of it has not crowned', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, { unfinishedContestCount: 1 });
    await expect(service.closeYear(NFL_2025)).resolves.toBe(false);

    years.setState(NFL_2025, { unfinishedSeasonPhaseCount: 1 });
    await expect(service.closeYear(NFL_2025)).resolves.toBe(false);

    years.setState(NFL_2025, { uncrownedCupCount: 1 });
    await expect(service.closeYear(NFL_2025)).resolves.toBe(false);

    expect(await years.findClosedYears('league-1')).toEqual([]);
  });

  it('never closes a year the league ran no contest in', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, { contestCount: 0 });

    await expect(service.closeYear(NFL_2025)).resolves.toBe(false);
  });

  it('never reopens or moves a closed year: a later state that would hold it open changes nothing', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});
    await service.closeYear(NFL_2025);

    years.setState(NFL_2025, { unfinishedContestCount: 1 });
    const later = new ChampionshipYearCloseService({ years, now: () => LATER });

    await expect(later.closeYear(NFL_2025)).resolves.toBe(false);
    expect(await years.findClosedYears('league-1')).toEqual([expect.objectContaining({ championshipYear: 2025, closedAt: NOW })]);
  });

  it('closes the year of a contest gone final, and answers nothing changed for a contest that is gone', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});
    years.contestYears.set('super-bowl-pool', NFL_2025);

    await expect(service.closeContestYear('super-bowl-pool')).resolves.toEqual({ changedCount: 1 });
    await expect(service.closeContestYear('gone')).resolves.toEqual({ changedCount: 0 });
  });

  it('closes a year a job names by its contest or by its league and year, as a cup\'s crowning queues it', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});
    years.contestYears.set('super-bowl-pool', NFL_2025);

    await expect(service.closeJobYear({ leagueId: 'league-1', championshipYear: 2025 })).resolves.toEqual({ changedCount: 1 });
    await expect(service.closeJobYear({ contestId: 'super-bowl-pool' })).resolves.toEqual({ changedCount: 0 });
  });

  it('closes the year of each league with a contest in the Season that nothing holds open, leaving the others open', async () => {
    const { years, service } = build();
    const otherLeague = { leagueId: 'league-2', championshipYear: 2025 };
    years.setState(NFL_2025, {});
    years.setState(otherLeague, { unfinishedContestCount: 1 });
    years.seasonYears.set('nfl-2025', [NFL_2025, otherLeague]);

    await expect(service.closeSeasonYears('nfl-2025')).resolves.toEqual({ changedCount: 1 });
    expect(await years.isClosed(NFL_2025)).toBe(true);
    expect(await years.isClosed(otherLeague)).toBe(false);
  });
});
