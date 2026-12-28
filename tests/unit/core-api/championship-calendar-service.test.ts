/**
 * The championship calendar service (#2021): asks each owner once for what the league's years are
 * worked out from, with the service's own now deciding only which drafts can never open, and
 * answers the calendar the shared rule builds from it.
 */
import { ContestStatus, LeaguePhase, PlanFeature, SlotKind } from '@poolmaster/shared/domain';
import { toChampionshipCalendarResponse } from '../../../packages/core-api/src/mappers/championship.mapper';
import { ChampionshipCalendarService, type ChampionshipCalendarServiceDeps } from '../../../packages/core-api/src/modules/championship/calendar-service';
import type { ChampionshipYearUnfinishedContest, ContestYearSeason, ContestYearStatus } from '@poolmaster/shared/db';
import { buildCup } from '../../factories';
import { expectDefined } from '../../support/expect-defined';
import { entitlementsWith } from '../../support/plan-entitlements';

/** A league whose plan has every feature, past years and cup standings included. */
const everyFeature = { forLeague: async () => entitlementsWith(Object.values(PlanFeature)) };

/** What the owners answer of a league's years, nothing unless told, each read a spy. */
function yearReads({ closedYears = [], seasons = [], unfinished = [], statuses = [], currentYears = [], openCupYears = [], crownedYears = [] }: {
  closedYears?: number[];
  seasons?: ContestYearSeason[];
  unfinished?: Array<Pick<ChampionshipYearUnfinishedContest, 'id' | 'name' | 'championshipYear' | 'status'>>;
  statuses?: ContestYearStatus[];
  currentYears?: number[];
  openCupYears?: number[];
  crownedYears?: number[];
} = {}) {
  return {
    closedYears: { findYearNumbers: jest.fn(async (_leagueId: string) => closedYears) },
    contestYears: {
      findOpenYearSeasons: jest.fn(async (_leagueId: string, _closedYears: readonly number[], _now: Date) => seasons),
      findUnfinished: jest.fn(async (_leagueId: string, _closedYears: readonly number[], _now: Date) => unfinished),
      findOpenYearStatuses: jest.fn(async (_leagueId: string, _closedYears: readonly number[], _now: Date) => statuses),
    },
    seasons: { findLastUnfinishedSlots: jest.fn(async () => []), findCurrentYears: jest.fn(async () => currentYears) },
    cups: { findOpenByLeague: jest.fn(async () => [buildCup({ sportLeagueSeasonId: 'open-cup-season' }), buildCup({ sportLeagueSeasonId: 'open-cup-season' })]) },
    cupContests: { findListedYears: jest.fn(async (_leagueId: string, _seasonIds: readonly string[]) => openCupYears) },
    crownedCups: { findYears: jest.fn(async () => crownedYears) },
  } satisfies Partial<ChampionshipCalendarServiceDeps>;
}

describe('championship calendar service', () => {
  it('asks what each open year holds at its now, leaving out the closed years, and answers the earliest open contest year as the current one', async () => {
    const now = new Date('2027-01-01T05:00:00.000Z');
    const reads = yearReads({
      closedYears: [2025],
      seasons: [{ championshipYear: 2026, sportLeagueSeasonId: 'nba-2026' }],
      unfinished: [{ id: 'nba', name: 'NBA pool', championshipYear: 2026, status: ContestStatus.OPEN }],
      currentYears: [2027],
    });
    // The open year's one Season ends with a race on the 20th, its league correcting stats for 48 hours.
    const readSettleSeasons = jest.fn().mockResolvedValue(new Map([
      [2026, [{ sportLeagueId: 'nba', sportLeagueSeasonId: 'nba-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: new Date('2026-12-20T03:00:00.000Z'), statCorrectionHours: 48 }]],
    ]));
    const service = new ChampionshipCalendarService({ ...reads, settleSeasons: { readSettleSeasons }, planEntitlements: everyFeature, now: () => now });

    const calendar = await service.getCalendar('league-1');

    expect(reads.contestYears.findOpenYearSeasons).toHaveBeenCalledWith('league-1', [2025], now);
    expect(reads.contestYears.findUnfinished).toHaveBeenCalledWith('league-1', [2025], now);
    expect(reads.seasons.findLastUnfinishedSlots).toHaveBeenCalledWith({ leagueId: 'league-1', sportLeagueSeasonIds: ['nba-2026'], closedYears: [2025] }, now);
    expect(calendar.currentYear).toBe(2026);
    expect(calendar.years.map((year) => [year.championshipYear, year.isClosed, year.settlesAt])).toEqual([
      [2026, false, new Date('2026-12-22T03:00:00.000Z')],
      // A closed year has settled, so only an open one still waits for its date.
      [2025, true, null],
    ]);
    // One read for every open year, so the calendar's cost does not grow with the years.
    expect(readSettleSeasons).toHaveBeenCalledTimes(1);
    expect(readSettleSeasons).toHaveBeenCalledWith([2026]);
  });
});

describe('current championship year service (#3979)', () => {
  it('answers the live year from the current year\'s own read at the service\'s now, reading no calendar', async () => {
    const now = new Date('2027-01-01T05:00:00.000Z');
    const reads = yearReads({
      closedYears: [2025],
      statuses: [{ championshipYear: 2026, status: ContestStatus.COMPLETED }, { championshipYear: 2027, status: ContestStatus.ACTIVE }],
      currentYears: [2027],
    });
    const service = new ChampionshipCalendarService({ ...reads, settleSeasons: { readSettleSeasons: jest.fn() }, planEntitlements: everyFeature, now: () => now });

    await expect(service.getCurrentYear('league-1')).resolves.toBe(2027);

    expect(reads.contestYears.findOpenYearStatuses).toHaveBeenCalledWith('league-1', [2025], now);
    expect(reads.contestYears.findOpenYearSeasons).not.toHaveBeenCalled();
    expect(reads.contestYears.findUnfinished).not.toHaveBeenCalled();
    expect(reads.seasons.findLastUnfinishedSlots).not.toHaveBeenCalled();
  });
});

describe('championship calendar offered years (#3135)', () => {
  function calendarOf(features: PlanFeature[], { open, crowned }: { open: number[]; crowned: number[] }) {
    const reads = yearReads({ closedYears: [2024], seasons: [{ championshipYear: 2026, sportLeagueSeasonId: 'pga-2026' }], currentYears: [2026], openCupYears: open, crownedYears: crowned });
    const service = new ChampionshipCalendarService({
      ...reads,
      now: () => new Date('2026-06-01T00:00:00.000Z'),
      settleSeasons: { readSettleSeasons: jest.fn().mockResolvedValue(new Map()) },
      planEntitlements: { forLeague: async () => entitlementsWith(features) },
    });
    return { reads, calendar: service.getCalendar('league-1') };
  }

  it('offers every calendar year and every season with an open or crowned cup once, newest first, on a plan with past years and cup standings', async () => {
    const { reads, calendar } = calendarOf([PlanFeature.PAST_YEARS, PlanFeature.CUP_STANDINGS], { open: [2026, 2023], crowned: [2025, 2024] });

    expect((await calendar).offeredYears).toEqual([2026, 2025, 2024, 2023]);
    // Two open cups of one Season ask about it once.
    expect(reads.cupContests.findListedYears).toHaveBeenCalledWith('league-1', ['open-cup-season']);
  });

  it('offers no cup-only season on a plan without cup standings', async () => {
    const { calendar } = calendarOf([PlanFeature.PAST_YEARS], { open: [2023], crowned: [2025] });

    expect((await calendar).offeredYears).toEqual([2026, 2024]);
  });

  it('offers only the open years on a plan without past years, reading no cup season', async () => {
    const { reads, calendar } = calendarOf([PlanFeature.CUP_STANDINGS], { open: [2023], crowned: [2025] });

    expect((await calendar).offeredYears).toEqual([2026]);
    expect(reads.cups.findOpenByLeague).not.toHaveBeenCalled();
    expect(reads.crownedCups.findYears).not.toHaveBeenCalled();
  });
});

describe('championship calendar response', () => {
  it('names a test slot by its kind with its label beside it, gives each slot its dates as ISO strings or null, and names each unfinished contest by its id', () => {
    const slot = {
      id: 'slot-final',
      championshipYear: 2025, sportLeagueId: 'nfl', sportLeagueName: 'NFL', phase: LeaguePhase.POSTSEASON, competitionOrderIndex: 1,
      key: 'FINAL', slotKind: SlotKind.FINAL, weekNumber: null, isTestData: false, label: null,
    };
    const response = toChampionshipCalendarResponse({
      currentYear: 2025,
      years: [{
        championshipYear: 2025,
        isClosed: false,
        settlesAt: new Date('2026-02-11T03:30:00.000Z'),
        closesAfter: [
          { ...slot, name: 'Super Bowl', startsAt: new Date('2026-02-08T23:30:00.000Z'), endsAt: new Date('2026-02-09T03:30:00.000Z'), lastDay: null },
          { ...slot, sportLeagueId: 'qa', name: null, isTestData: true, label: 'QA final', startsAt: new Date('2026-02-08T05:00:00.000Z'), endsAt: null, lastDay: '2026-02-08' },
        ],
        unfinishedContests: [{ id: 'pool', name: 'Super Bowl pool' }],
      }],
      offeredYears: [2025],
    });

    expect(response).toEqual({
      currentYear: 2025,
      years: [{
        championshipYear: 2025,
        isClosed: false,
        settlesAt: '2026-02-11T03:30:00.000Z',
        closesAfter: [
          { sportLeagueId: 'nfl', sportLeagueName: 'NFL', key: 'FINAL', name: 'Super Bowl', slotKind: SlotKind.FINAL, weekNumber: null, startsAt: '2026-02-08T23:30:00.000Z', endsAt: '2026-02-09T03:30:00.000Z', lastDay: null },
          { sportLeagueId: 'qa', sportLeagueName: 'NFL', key: 'FINAL', name: 'Final (QA final)', slotKind: SlotKind.FINAL, weekNumber: null, startsAt: '2026-02-08T05:00:00.000Z', endsAt: null, lastDay: '2026-02-08' },
        ],
        unfinishedContests: [{ contestId: 'pool', name: 'Super Bowl pool' }],
      }],
      offeredYears: [2025],
    });
  });
});

describe('championship calendar service defaults', () => {
  it('reads at the current instant and logs the calendar it answers when given no clock', async () => {
    const before = Date.now();
    const reads = yearReads();
    const debug = jest.fn();

    await expect(new ChampionshipCalendarService({ now: () => new Date(), ...reads, settleSeasons: { readSettleSeasons: jest.fn().mockResolvedValue(new Map()) }, planEntitlements: everyFeature, logger: { debug } }).getCalendar('league-1')).resolves.toEqual({ currentYear: null, years: [], offeredYears: [] });
    const [, , at] = expectDefined(reads.contestYears.findUnfinished.mock.calls[0]);
    expect(at.getTime()).toBeGreaterThanOrEqual(before);
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ action: 'championship.calendar', data: { leagueId: 'league-1', currentYear: null, yearCount: 0 } }), expect.any(String));
  });
});
