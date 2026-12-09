/**
 * The year-end job (#2021, #2666): a league's year closes once nothing in it is unfinished, is
 * stored once with each squad's final place, and never reopens. The repository is an in-memory stand-in for its port; what
 * the year state counts is tested against Postgres.
 */
import type { ChampionshipYearState, ClosedChampionshipYear, LeagueChampionshipYearKey, LeagueChampionshipYearRepository, LeagueChampionshipYearStandingRow } from '@poolmaster/shared/db';
import type { ChampionshipService, ChampionshipStandingView } from '../../../packages/core-api/src/modules/championship/service';
import { ChampionshipYearCloseService } from '../../../packages/core-api/src/modules/championship/year-close-service';
import { BackgroundJobType, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { testDomainEvents } from '../../support/domain-events';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from '../../support/points-profiles';
import { buildSquad } from '../../factories';

const NOW = new Date('2026-02-10T12:00:00.000Z');
const LATER = new Date('2026-03-01T12:00:00.000Z');
const NFL_2025: LeagueChampionshipYearKey = { leagueId: 'league-1', championshipYear: 2025 };

const OPEN_STATE: ChampionshipYearState = { contestCount: 2, unfinishedContestCount: 0, uncrownedCupCount: 0 };

/** The port over a few rows: closed years with their standings, and each year's state. */
class InMemoryChampionshipYears implements Omit<LeagueChampionshipYearRepository, 'readCalendarInput'> {
  closed = new Map<string, ClosedChampionshipYear>();
  states = new Map<string, ChampionshipYearState>();
  standings = new Map<string, readonly LeagueChampionshipYearStandingRow[]>();
  /** The follow-up jobs each close wrote with it. */
  jobs: BackgroundJobRequest[] = [];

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
    return this.states.get(this.keyOf(key)) ?? { contestCount: 0, unfinishedContestCount: 0, uncrownedCupCount: 0 };
  }

  async close(key: LeagueChampionshipYearKey, closedAt: Date, standings: readonly LeagueChampionshipYearStandingRow[], jobs: readonly BackgroundJobRequest[]): Promise<boolean> {
    if (this.closed.has(this.keyOf(key))) return false;
    this.jobs.push(...jobs);
    this.standings.set(this.keyOf(key), standings);
    this.closed.set(this.keyOf(key), { championshipYear: key.championshipYear, closedAt, platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, standings: [...standings] });
    return true;
  }

  /** A year closed before the close stored its standings: closed, with none stored. */
  closeWithoutStandings(key: LeagueChampionshipYearKey, closedAt: Date): void {
    this.closed.set(this.keyOf(key), { championshipYear: key.championshipYear, closedAt, platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, standings: [] });
  }

  async storeMissingStandings(key: LeagueChampionshipYearKey, standings: readonly LeagueChampionshipYearStandingRow[]): Promise<boolean> {
    const closed = this.closed.get(this.keyOf(key));
    if (closed === undefined || closed.standings.length > 0 || standings.length === 0) return false;
    this.standings.set(this.keyOf(key), standings);
    this.closed.set(this.keyOf(key), { ...closed, standings: [...standings] });
    return true;
  }
}

/** The year's standings as the championship works them out: Ann's team 1st, two teams sharing 2nd. */
const standing = (squadId: string, position: number, displayPosition: string, points: number): ChampionshipStandingView => ({
  squad: buildSquad({ id: squadId }), position, tied: displayPosition.startsWith('T'), displayPosition, points,
  finishes: [], podiums: 0, medals: { firsts: 0, seconds: 0, thirds: 0, topTens: 0 }, played: 1, movement: null,
});
const STANDINGS: Pick<ChampionshipService, 'getYear'> = {
  getYear: async (leagueId, year) => ({
    leagueId, year, cupName: 'League Championship', isOver: true, contestsCounted: 1, contestsToGo: 0, tiles: [],
    standings: [standing('ann', 1, '1', 250), standing('bo', 2, 'T2', 180), standing('cy', 2, 'T2', 180)],
  }),
};

function build(now = NOW) {
  const years = new InMemoryChampionshipYears();
  return { years, service: new ChampionshipYearCloseService({ years, standings: STANDINGS, domainEvents: testDomainEvents(), now: () => now }) };
}

describe('ChampionshipYearCloseService (#2021, #2666)', () => {
  it('closes a year once every contest in it is final and every cup crowned, stamped with when it closed and with each squad\'s final place', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});

    await expect(service.closeYear(NFL_2025)).resolves.toBe(true);
    expect(await years.findClosedYears('league-1')).toEqual([expect.objectContaining({ championshipYear: 2025, closedAt: NOW })]);
    expect(years.standings.get('league-1:2025')).toEqual([
      { squadId: 'ann', position: 1, displayPosition: '1', points: 250 },
      { squadId: 'bo', position: 2, displayPosition: 'T2', points: 180 },
      { squadId: 'cy', position: 2, displayPosition: 'T2', points: 180 },
    ]);
  });

  it('queues the year in review with the close, once: a second run of a closed year queues nothing (#2666)', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});

    await service.closeYear(NFL_2025);
    await service.closeYear(NFL_2025);

    expect(years.jobs).toEqual([expect.objectContaining({
      type: BackgroundJobType.YEAR_IN_REVIEW_EMAILS,
      payload: { leagueId: 'league-1', championshipYear: 2025 },
      dedupeKey: 'YEAR_IN_REVIEW_EMAILS:league-1:2025',
    })]);
  });

  it('keeps a year open while a contest in it is not final or a cup of it has not crowned', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, { unfinishedContestCount: 1 });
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
    const later = new ChampionshipYearCloseService({ years, standings: STANDINGS, domainEvents: testDomainEvents(), now: () => LATER });

    await expect(later.closeYear(NFL_2025)).resolves.toBe(false);
    expect(await years.findClosedYears('league-1')).toEqual([expect.objectContaining({ championshipYear: 2025, closedAt: NOW })]);
  });

  it('stores the standings of a year closed before the close stored them, keeping its close, and stores them once', async () => {
    const { years, service } = build(LATER);
    years.closeWithoutStandings(NFL_2025, NOW);
    // Something now holds the year open; a closed year stays closed whatever its state says.
    years.setState(NFL_2025, { unfinishedContestCount: 1 });

    await expect(service.closeJobYear(NFL_2025)).resolves.toEqual({ changedCount: 1 });
    expect(years.standings.get('league-1:2025')).toEqual([
      { squadId: 'ann', position: 1, displayPosition: '1', points: 250 },
      { squadId: 'bo', position: 2, displayPosition: 'T2', points: 180 },
      { squadId: 'cy', position: 2, displayPosition: 'T2', points: 180 },
    ]);
    expect(await years.findClosedYears('league-1')).toEqual([expect.objectContaining({ championshipYear: 2025, closedAt: NOW })]);
    await expect(service.closeJobYear(NFL_2025)).resolves.toEqual({ changedCount: 0 });
    // Storing a closed year's missing standings is no close, so it sends no year in review.
    expect(years.jobs).toEqual([]);
  });

  it('closes the year the year-end job names by its league and year', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});

    await expect(service.closeJobYear(NFL_2025)).resolves.toEqual({ changedCount: 1 });
    await expect(service.closeJobYear(NFL_2025)).resolves.toEqual({ changedCount: 0 });
  });
});
