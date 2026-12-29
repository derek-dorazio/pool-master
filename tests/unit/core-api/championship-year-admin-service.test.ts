/**
 * The root admin's championship years (#2666): every year newest first, each with its settle date
 * from the one settle date computation, and an open year with the contests that still hold it.
 * Its readers are in-memory stand-ins; they are tested against Postgres.
 */
import type { ChampionshipYearUnfinishedContest } from '@poolmaster/shared/db';
import { ChampionshipYearStatus, ContestStatus } from '@poolmaster/shared/domain';
import { buildLeague } from '../../factories';
import { ChampionshipYearAdminService, type ChampionshipYearAdminServiceDeps } from '../../../packages/core-api/src/modules/championship/year-admin-service';

const NOW = new Date('2027-02-20T12:00:00.000Z');
const ENDED = new Date('2027-02-15T04:00:00.000Z');
const SETTLED_AT = new Date('2026-02-20T13:00:00.000Z');

const live: ChampionshipYearUnfinishedContest = {
  id: 'pool-1', championshipYear: 2026, name: 'Super Bowl squares', status: ContestStatus.ACTIVE, leagueId: 'league-1', sportLeagueSeasonId: 'nfl-2026',
};
/** A contest of a league deleted between the two reads. */
const gone: ChampionshipYearUnfinishedContest = { ...live, id: 'pool-2', leagueId: 'league-gone' };
const leagues: ChampionshipYearAdminServiceDeps['leagues'] = { findNames: async (ids) => ids.filter((id) => id === 'league-1').map((id) => buildLeague({ id, name: 'Office League' })) };

describe('ChampionshipYearAdminService (#2666)', () => {
  it('lists every year newest first, a year not SETTLED, CLOSING included, with its settle date and the contests holding it, a settled one with when, an undated year with no settle date, and no contest of a league deleted meanwhile', async () => {
    const asked: { seasons: number[][]; unfinished: number[][] } = { seasons: [], unfinished: [] };
    const years: ChampionshipYearAdminServiceDeps['years'] = {
      findAll: async () => [
        { year: 2027, status: ChampionshipYearStatus.OPEN, settledAt: null },
        { year: 2026, status: ChampionshipYearStatus.CLOSING, settledAt: null },
        { year: 2025, status: ChampionshipYearStatus.SETTLED, settledAt: SETTLED_AT },
      ],
    };
    const settleSeasons: ChampionshipYearAdminServiceDeps['settleSeasons'] = {
      readSettleSeasons: async (requested) => {
        asked.seasons.push([...requested]);
        return new Map([
          [2026, [{ sportLeagueId: 'nfl', sportLeagueSeasonId: 'nfl-2026', slotCount: 1, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 }]],
          // A 2027 slot with no end date yet: the year has no settle date.
          [2027, [{ sportLeagueId: 'nba', sportLeagueSeasonId: 'nba-2027', slotCount: 2, datedSlotCount: 1, latestEndsAt: ENDED, statCorrectionHours: 48 }]],
        ]);
      },
    };
    const contestYears: ChampionshipYearAdminServiceDeps['contestYears'] = {
      findUnfinishedOfYears: async (requested, now) => {
        asked.unfinished.push([...requested]);
        expect(now).toEqual(NOW);
        return [live, gone];
      },
    };

    const listed = await new ChampionshipYearAdminService({ years, settleSeasons, contestYears, leagues, now: () => NOW }).listYears();

    expect(listed).toEqual([
      { year: 2027, status: ChampionshipYearStatus.OPEN, settledAt: null, settlesAt: null, waitingOn: [] },
      { year: 2026, status: ChampionshipYearStatus.CLOSING, settledAt: null, settlesAt: new Date('2027-02-17T04:00:00.000Z'), waitingOn: [{ id: 'pool-1', name: 'Super Bowl squares', status: ContestStatus.ACTIVE, leagueId: 'league-1', leagueName: 'Office League' }] },
      { year: 2025, status: ChampionshipYearStatus.SETTLED, settledAt: SETTLED_AT, settlesAt: null, waitingOn: [] },
    ]);
    // One read of each kind, the contests asked for the years not SETTLED only.
    expect(asked).toEqual({ seasons: [[2027, 2026, 2025]], unfinished: [[2027, 2026]] });
  });

  it('asks for the contests not final as of the current time when no clock is given', async () => {
    let askedAt: Date | null = null;
    const before = Date.now();
    const service = new ChampionshipYearAdminService({
      now: () => new Date(),
      years: {
        findAll: async () => [{ year: 2026, status: ChampionshipYearStatus.OPEN, settledAt: null }],
      },
      settleSeasons: { readSettleSeasons: async () => new Map() },
      contestYears: { findUnfinishedOfYears: async (_years, now) => { askedAt = now; return []; } },
      leagues,
    });

    await expect(service.listYears()).resolves.toEqual([{ year: 2026, status: ChampionshipYearStatus.OPEN, settledAt: null, settlesAt: null, waitingOn: [] }]);
    expect(askedAt).not.toBeNull();
    expect((askedAt as Date | null)?.getTime()).toBeGreaterThanOrEqual(before);
  });
});
