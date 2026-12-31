/**
 * The championship calendar service (#2021): asks each owner once for what the league's years are
 * worked out from, with the service's own now deciding only which drafts can never open, and
 * answers the calendar the shared rule builds from it.
 */
import { ContestStatus, LeaguePhase, type LeagueMembership, LeagueRole, SlotKind } from '@poolmaster/shared/domain';
import { toChampionshipCalendarResponse } from '../../../packages/core-api/src/mappers/championship.mapper';
import { ChampionshipCalendarService, type ChampionshipCalendarServiceDeps } from '../../../packages/core-api/src/modules/championship/calendar-service';
import type { ChampionshipYearUnfinishedContest, ContestYearSeason, ContestYearStatus } from '@poolmaster/shared/db';
import { buildMembership } from '../../factories';
import { expectDefined } from '../../support/expect-defined';

const MEMBER = { userId: 'user-1', isRootAdmin: false };

/** What the owners answer of a league's years, nothing unless told, each read a spy. */
function yearReads({ closedYears = [], seasons = [], unfinished = [], statuses = [], currentYears = [], membership = null }: {
  closedYears?: number[];
  seasons?: ContestYearSeason[];
  unfinished?: Array<Pick<ChampionshipYearUnfinishedContest, 'id' | 'name' | 'championshipYear' | 'status'>>;
  statuses?: ContestYearStatus[];
  currentYears?: number[];
  membership?: LeagueMembership | null;
} = {}) {
  return {
    closedYears: { findYearNumbers: jest.fn(async (_leagueId: string) => closedYears) },
    contestYears: {
      findOpenYearSeasons: jest.fn(async (_leagueId: string, _closedYears: readonly number[], _now: Date) => seasons),
      findUnfinished: jest.fn(async (_leagueId: string, _closedYears: readonly number[], _now: Date) => unfinished),
      findOpenYearStatuses: jest.fn(async (_leagueId: string, _closedYears: readonly number[], _now: Date) => statuses),
    },
    seasons: { findLastUnfinishedSlots: jest.fn(async () => []), findCurrentYears: jest.fn(async () => currentYears) },
    memberships: { findByLeagueAndUser: jest.fn(async () => membership) },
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
    const service = new ChampionshipCalendarService({ ...reads, settleSeasons: { readSettleSeasons }, now: () => now });

    const calendar = await service.getCalendar('league-1', MEMBER);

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

describe('a contest in Set up on the championship calendar (#4387)', () => {
  it.each([
    { viewer: 'a member', isRootAdmin: false, role: LeagueRole.MEMBER, named: ['open'] },
    { viewer: 'a commissioner', isRootAdmin: false, role: LeagueRole.COMMISSIONER, named: ['draft', 'open'] },
    { viewer: 'a root admin with no membership', isRootAdmin: true, role: null, named: ['draft', 'open'] },
  ])('names $named among what holds the year open for $viewer, the year itself listed whoever asks', async ({ isRootAdmin, role, named }) => {
    const reads = yearReads({
      seasons: [{ championshipYear: 2026, sportLeagueSeasonId: 'nba-2026' }],
      unfinished: [
        { id: 'draft', name: 'Still in Set up', championshipYear: 2026, status: ContestStatus.DRAFT },
        { id: 'open', name: 'Open pool', championshipYear: 2026, status: ContestStatus.OPEN },
      ],
      membership: role === null ? null : buildMembership({ role }),
    });
    const service = new ChampionshipCalendarService({ ...reads, settleSeasons: { readSettleSeasons: jest.fn().mockResolvedValue(new Map()) }, now: () => new Date('2027-01-01T05:00:00.000Z') });

    const { currentYear, years } = await service.getCalendar('league-1', { userId: 'user-1', isRootAdmin });

    expect(currentYear).toBe(2026);
    expect(years.map((year) => [year.championshipYear, year.unfinishedContests.map((contest) => contest.id)])).toEqual([[2026, named]]);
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
    const service = new ChampionshipCalendarService({ ...reads, settleSeasons: { readSettleSeasons: jest.fn() }, now: () => now });

    await expect(service.getCurrentYear('league-1')).resolves.toBe(2027);

    expect(reads.contestYears.findOpenYearStatuses).toHaveBeenCalledWith('league-1', [2025], now);
    expect(reads.contestYears.findOpenYearSeasons).not.toHaveBeenCalled();
    expect(reads.contestYears.findUnfinished).not.toHaveBeenCalled();
    expect(reads.seasons.findLastUnfinishedSlots).not.toHaveBeenCalled();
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
    });
  });
});

describe('championship calendar service defaults', () => {
  it('reads at the current instant and logs the calendar it answers when given no clock', async () => {
    const before = Date.now();
    const reads = yearReads();
    const debug = jest.fn();

    await expect(new ChampionshipCalendarService({ now: () => new Date(), ...reads, settleSeasons: { readSettleSeasons: jest.fn().mockResolvedValue(new Map()) }, logger: { debug } }).getCalendar('league-1', MEMBER)).resolves.toEqual({ currentYear: null, years: [] });
    const [, , at] = expectDefined(reads.contestYears.findUnfinished.mock.calls[0]);
    expect(at.getTime()).toBeGreaterThanOrEqual(before);
    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ action: 'championship.calendar', data: { leagueId: 'league-1', currentYear: null, yearCount: 0 } }), expect.any(String));
  });
});
