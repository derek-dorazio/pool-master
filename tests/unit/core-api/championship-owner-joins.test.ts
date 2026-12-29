/**
 * The joins that ask two owners and answer one question (#3998): a championship year's settle
 * Seasons with their provider's correction window, and the frozen ones of a list's places.
 */
import type { SettleSeasonSlots } from '@poolmaster/shared/db';
import { FrozenPlaces } from '../../../packages/core-api/src/modules/championship/frozen-places';
import { SettleSeasons } from '../../../packages/core-api/src/modules/championship/settle-seasons';

function settleSlots(sportLeagueSeasonId: string, championshipYear: number, scoresProviderLeagueId: string | null): SettleSeasonSlots {
  return {
    sportLeagueSeasonId,
    championshipYear,
    sportLeagueId: `league-of-${sportLeagueSeasonId}`,
    scoresProviderLeagueId,
    slotCount: 2,
    datedSlotCount: 1,
    latestEndsAt: new Date('2026-06-01T00:00:00.000Z'),
  };
}

function settleSeasonsOver(rows: SettleSeasonSlots[], hours: ReadonlyMap<string, number>) {
  const findStatCorrectionHours = jest.fn(async () => hours);
  const settleSeasons = new SettleSeasons({ seasons: { findSettleSlots: async () => rows }, providers: { findStatCorrectionHours } });
  return { settleSeasons, findStatCorrectionHours };
}

describe('the Seasons a championship year settles from', () => {
  it('are grouped by year, each with the correction window of the provider league its scores come from', async () => {
    const { settleSeasons } = settleSeasonsOver(
      [settleSlots('nfl-2026', 2026, 'provider-nfl'), settleSlots('nba-2026', 2026, 'provider-nba'), settleSlots('nfl-2027', 2027, 'provider-nfl')],
      new Map([['provider-nfl', 72], ['provider-nba', 24]]),
    );

    const byYear = await settleSeasons.readSettleSeasons([2026, 2027, 2028]);

    expect([...byYear].map(([year, seasons]) => [year, seasons.map((season) => [season.sportLeagueSeasonId, season.statCorrectionHours])])).toEqual([
      [2026, [['nfl-2026', 72], ['nba-2026', 24]]],
      [2027, [['nfl-2027', 72]]],
    ]);
    expect(byYear.get(2027)).toEqual([{
      sportLeagueSeasonId: 'nfl-2027',
      sportLeagueId: 'league-of-nfl-2027',
      slotCount: 2,
      datedSlotCount: 1,
      latestEndsAt: new Date('2026-06-01T00:00:00.000Z'),
      statCorrectionHours: 72,
    }]);
  });

  it('wait no hours for corrections in a sport league no provider syncs, or whose provider league is gone', async () => {
    const { settleSeasons } = settleSeasonsOver([settleSlots('test-league', 2026, null), settleSlots('removed-provider', 2026, 'provider-gone')], new Map());

    const byYear = await settleSeasons.readSettleSeasons([2026]);

    expect(byYear.get(2026)?.map((season) => season.statCorrectionHours)).toEqual([0, 0]);
  });

  it('ask for each provider league once, however many of its Seasons are read', async () => {
    const { settleSeasons, findStatCorrectionHours } = settleSeasonsOver(
      [settleSlots('nfl-2026', 2026, 'provider-nfl'), settleSlots('nfl-2027', 2027, 'provider-nfl'), settleSlots('test-league', 2027, null)],
      new Map([['provider-nfl', 72]]),
    );

    await settleSeasons.readSettleSeasons([2026, 2027]);

    expect(findStatCorrectionHours.mock.calls).toEqual([[['provider-nfl']]]);
  });
});

describe('the frozen places of a list', () => {
  it('are the frozen events, slots and Seasons, each asked of its own owner by the ids of its own kind', async () => {
    const findFrozenEvents = jest.fn(async () => new Set(['event-1']));
    const findFrozenSeasons = jest.fn(async () => ({ seasonSlotIds: new Set(['slot-2']), sportLeagueSeasonIds: new Set(['season-3']) }));
    const frozenPlaces = new FrozenPlaces({ events: { findFrozen: findFrozenEvents }, seasons: { findFrozen: findFrozenSeasons } });

    const frozen = await frozenPlaces.findFrozenPlaces({
      sportEventIds: ['event-1', 'event-2'],
      seasonSlotIds: ['slot-1', 'slot-2'],
      sportLeagueSeasonIds: ['season-3', 'season-4'],
    });

    expect(frozen).toEqual({ sportEventIds: new Set(['event-1']), seasonSlotIds: new Set(['slot-2']), sportLeagueSeasonIds: new Set(['season-3']) });
    expect(findFrozenEvents).toHaveBeenCalledWith(['event-1', 'event-2']);
    expect(findFrozenSeasons).toHaveBeenCalledWith({ seasonSlotIds: ['slot-1', 'slot-2'], sportLeagueSeasonIds: ['season-3', 'season-4'] });
  });
});
