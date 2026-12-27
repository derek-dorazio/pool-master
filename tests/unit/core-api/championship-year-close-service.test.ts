/**
 * The year-end job (#2021, #2666): a league's year closes once nothing in it is unfinished, is
 * stored once with its whole record (#3971: each squad's final place and tallies, every final
 * contest and each squad's finish in it), and never reopens. The repository is an in-memory stand-in for its port; what
 * the year state counts is tested against Postgres.
 */
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import type { ChampionshipYearState, ClosedChampionshipYear, LeagueChampionshipYearCloseResult, LeagueChampionshipYearKey, LeagueChampionshipYearRecord, LeagueChampionshipYearRepository, YearCloseContest, YearCloseSquad } from '@poolmaster/shared/db';
import { ChampionshipYearCloseService } from '../../../packages/core-api/src/modules/championship/year-close-service';
import { BackgroundJobType, ClosedYearFinishOutcome, ContestResultCount, ContestType, pointsOf, SquadStatus, TemplateCoverageMode, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { testDomainEvents } from '../../support/domain-events';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { buildLeague } from '../../factories';

const NOW = new Date('2026-02-10T12:00:00.000Z');
const LATER = new Date('2026-03-01T12:00:00.000Z');
const NFL_2025: LeagueChampionshipYearKey = { leagueId: 'league-1', championshipYear: 2025 };

const OPEN_STATE: ChampionshipYearState = { contestCount: 2, unfinishedContestCount: 0, uncrownedCupCount: 0 };

/** The port over a few rows: closed years with their standings, and each year's state. */
class InMemoryChampionshipYears implements Omit<LeagueChampionshipYearRepository, 'readCalendarInput'> {
  closed = new Map<string, ClosedChampionshipYear>();
  states = new Map<string, ChampionshipYearState>();
  records = new Map<string, LeagueChampionshipYearRecord>();
  /** The year's final contests, as `readCloseContests` answers them. */
  contests: YearCloseContest[] = [];
  /** The league's squads, as `readCloseSquads` answers them. */
  squads: YearCloseSquad[] = ['Ann', 'Bo', 'Cy'].map((name) => ({ id: name.toLowerCase(), name, status: SquadStatus.ACTIVE }));
  /** The profile ids the league row holds when the close writes; a record scored on others is refused. */
  leagueProfileIds = { platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id };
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

  /** Not asked by a close: the squad delete's question (`squads/service.ts`). */
  async countSavedHistoryOfSquad(): Promise<number> {
    return 0;
  }

  async readCloseContests(): Promise<YearCloseContest[]> {
    return this.contests;
  }

  async readCloseSquads(): Promise<YearCloseSquad[]> {
    return this.squads;
  }

  async close(key: LeagueChampionshipYearKey, closedAt: Date, record: LeagueChampionshipYearRecord, jobs: readonly BackgroundJobRequest[]): Promise<LeagueChampionshipYearCloseResult> {
    if (record.platformPointsProfileId !== this.leagueProfileIds.platformPointsProfileId || record.platformChampionshipProfileId !== this.leagueProfileIds.platformChampionshipProfileId) return 'profilesChanged';
    if (this.closed.has(this.keyOf(key))) return 'alreadyClosed';
    this.jobs.push(...jobs);
    this.records.set(this.keyOf(key), record);
    this.closed.set(this.keyOf(key), { championshipYear: key.championshipYear, closedAt, ...this.leagueProfileIds, standings: record.standings.map(({ placeCounts: _placeCounts, played: _played, ...row }) => row) });
    return 'closed';
  }
}

/** The league's two profiles and the contests its cups count (none), as the close reads them. */
const PROFILES = {
  pointsProfiles: { findByIds: async () => [STANDARD_PROFILE] },
  championshipProfiles: { findByIds: async () => [ALL_CONTESTS_PROFILE] },
  cupContests: { findCupContestIds: async () => new Set<string>() },
};

// The year-end job closes the year (#3414).
function build(now = NOW) {
  const years = new InMemoryChampionshipYears();
  return { years, service: calledVia(new ChampionshipYearCloseService({ years, leagues: LEAGUES, ...PROFILES, domainEvents: testDomainEvents(), now: () => now }), viaJobHandler) };
}

/** The league as its row reads: on the default profiles. */
const LEAGUES = { lockForYearClose: async () => true, findById: async (id: string) => buildLeague({ id, platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id }) };

/** The Masters tiered contest, final, with Ann's team 1st and Bo's entered but not ranked. */
const MASTERS: YearCloseContest = {
  id: 'masters-tiered',
  name: 'Masters Tiered',
  contestType: ContestType.TIERED,
  template: { id: 'tiered', name: 'Tiered Picks', coverageMode: TemplateCoverageMode.ONE_SLOT },
  slotDefinitions: [{ id: 'masters', name: 'Masters', awardsTrophy: true }],
  event: { name: 'Masters Tournament 2025', weekName: null },
  sportLeagueId: 'pga',
  sportLeagueName: 'PGA TOUR',
  season: { id: 'pga-2025', name: '2025' },
  previousSeasonId: 'pga-2024',
  endedAt: new Date('2025-04-13T23:00:00.000Z'),
  settledAt: new Date('2025-04-13T23:00:00.000Z'),
  entryCount: 2,
  enteredSquadIds: ['ann', 'bo'],
  finishes: [{ squadId: 'ann', place: 1, tiedCount: 1, rankedEntryCount: 1 }],
};

describe('ChampionshipYearCloseService (#2021, #2666)', () => {
  it('closes a year once every contest in it is final and every cup crowned, stamped with when it closed and with each squad\'s final place, ranked on the finishes of the contests the close read', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});
    const shared = { place: 2, tiedCount: 2, rankedEntryCount: 3 };
    years.contests = [{ ...MASTERS, finishes: [{ squadId: 'ann', place: 1, tiedCount: 1, rankedEntryCount: 3 }, { squadId: 'cy', ...shared }, { squadId: 'bo', ...shared }] }];

    await expect(service.closeYear(NFL_2025)).resolves.toBe(true);
    expect(await years.findClosedYears('league-1')).toEqual([expect.objectContaining({ championshipYear: 2025, closedAt: NOW })]);
    const second = pointsOf(STANDARD_PROFILE, shared);
    expect(years.records.get('league-1:2025')?.standings).toEqual([
      { squadId: 'ann', position: 1, displayPosition: '1', points: pointsOf(STANDARD_PROFILE, { place: 1, tiedCount: 1, rankedEntryCount: 3 }), placeCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: 'bo', position: 2, displayPosition: 'T2', points: second, placeCounts: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
      { squadId: 'cy', position: 2, displayPosition: 'T2', points: second, placeCounts: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], played: 1 },
    ]);
  });

  it('refuses to close a league whose row names a profile that is gone', async () => {
    const years = new InMemoryChampionshipYears();
    years.setState(NFL_2025, {});
    const service = calledVia(new ChampionshipYearCloseService({ years, leagues: LEAGUES, ...PROFILES, pointsProfiles: { findByIds: async () => [] }, domainEvents: testDomainEvents(), now: () => NOW }), viaJobHandler);

    await expect(service.closeYear(NFL_2025)).rejects.toThrow(/profile that was not found/);
    expect(await years.findClosedYears('league-1')).toEqual([]);
  });

  it('writes with the close each final contest of the year as it stands: its names, how it counted, its trophy key and each squad that entered, scored on the profiles the close freezes', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});
    years.contests = [MASTERS];

    await service.closeYear(NFL_2025);

    expect(years.records.get('league-1:2025')).toMatchObject({
      platformPointsProfileId: STANDARD_PROFILE.id,
      platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id,
      contests: [{
        contestId: 'masters-tiered',
        contestName: 'Masters Tiered',
        setupName: 'Tiered Picks',
        trophyTemplateId: 'tiered',
        trophySlotDefinitionIds: ['masters'],
        sportLeagueName: 'PGA TOUR',
        seasonName: '2025',
        eventName: 'Masters Tournament 2025',
        soleSlotName: 'Masters',
        entryCount: 2,
        rankedEntryCount: 1,
        championshipCount: ContestResultCount.COUNTED,
        finishes: [
          { squadId: 'ann', outcome: ClosedYearFinishOutcome.PLACED, place: 1, tiedCount: 1, points: 1000 },
          { squadId: 'bo', outcome: ClosedYearFinishOutcome.ENTERED_NOT_PLACED },
        ],
      }],
    });
  });

  it('writes nothing and leaves the year open when the league\'s profiles changed between the scoring and the write, so the frozen ids never disagree with the frozen points', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});
    years.leagueProfileIds = { ...years.leagueProfileIds, platformPointsProfileId: TOP_TEN_PROFILE.id };

    await expect(service.closeYear(NFL_2025)).resolves.toBe(false);
    expect(await years.findClosedYears('league-1')).toEqual([]);
    expect(years.jobs).toEqual([]);
  });

  it('leaves the year open when its league is gone', async () => {
    const years = new InMemoryChampionshipYears();
    years.setState(NFL_2025, {});
    const service = calledVia(new ChampionshipYearCloseService({ years, leagues: { lockForYearClose: async () => false, findById: async () => null }, ...PROFILES, domainEvents: testDomainEvents(), now: () => NOW }), viaJobHandler);

    await expect(service.closeYear(NFL_2025)).resolves.toBe(false);
    expect(await years.findClosedYears('league-1')).toEqual([]);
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
    const later = calledVia(new ChampionshipYearCloseService({ years, leagues: LEAGUES, ...PROFILES, domainEvents: testDomainEvents(), now: () => LATER }), viaJobHandler);

    await expect(later.closeYear(NFL_2025)).resolves.toBe(false);
    expect(await years.findClosedYears('league-1')).toEqual([expect.objectContaining({ championshipYear: 2025, closedAt: NOW })]);
  });

  it('closes the year the year-end job names by its league and year', async () => {
    const { years, service } = build();
    years.setState(NFL_2025, {});

    await expect(service.closeJobYear(NFL_2025)).resolves.toEqual({ changedCount: 1 });
    await expect(service.closeJobYear(NFL_2025)).resolves.toEqual({ changedCount: 0 });
  });
});
