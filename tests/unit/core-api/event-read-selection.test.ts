import { EventGrouping, ProviderSeasonType, SlotProviderMatchType, type ProviderEventScope, type ProviderPlace } from '@poolmaster/shared/domain';
import { eventReadSelectionOf, type EventReadCapabilities } from '../../../packages/core-api/src/modules/ingestion/core/event-read-selection';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';

// How an event's games are picked out of its league's (#3282): one decision for every adapter.

const EVERY_WAY: EventReadCapabilities = { weeks: true, slotPlaces: true, season: true };
const ROUND_ONE: ProviderPlace = { matchType: SlotProviderMatchType.SEASON_PLACE, seasonType: ProviderSeasonType.POSTSEASON, place: 1 };
const WEEK = { weekNumber: 3, startsAt: new Date('2026-09-21T04:00:00.000Z'), endsAt: new Date('2026-09-28T04:00:00.000Z') };
const SPAN = { startsAt: new Date('2026-06-11T00:00:00.000Z'), endsAt: new Date('2026-06-28T00:00:00.000Z') };

function scope(overrides: Partial<ProviderEventScope> = {}): ProviderEventScope {
  return {
    providerLeague: balldontlieLeague('league'),
    providerSeasonId: '2026',
    slotPlaces: [],
    seasonTypes: [ProviderSeasonType.POSTSEASON],
    weeks: [],
    windows: [],
    eventGrouping: EventGrouping.ONE_EVENT,
    dateWindow: null, gameExternalIds: [],
    ...overrides,
  };
}

describe('eventReadSelectionOf', () => {
  it('picks a week event\'s games by its calendar weeks, when it has weeks and no slot names a place', () => {
    expect(eventReadSelectionOf(scope({ weeks: [{ seasonSlotId: 'slot-1', week: WEEK }] }), EVERY_WAY)).toEqual({ by: 'WEEKS', providerSeasonId: '2026', weeks: [WEEK] });
  });

  it('picks by the slots\' places, with the date windows\' span for games no place names, even when the event also has weeks', () => {
    const picked = eventReadSelectionOf(scope({ slotPlaces: [{ seasonSlotId: 'slot-1', place: ROUND_ONE }], weeks: [{ seasonSlotId: 'slot-2', week: WEEK }], dateWindow: { span: SPAN } }), EVERY_WAY);

    expect(picked).toEqual({ by: 'SLOT_PLACES', providerSeasonId: '2026', places: [ROUND_ONE], seasonTypes: [ProviderSeasonType.POSTSEASON], span: SPAN });
  });

  it('picks the whole Season for an event with neither weeks nor places, carrying its date window', () => {
    expect(eventReadSelectionOf(scope({ dateWindow: { span: null } }), EVERY_WAY)).toEqual({ by: 'SEASON', providerSeasonId: '2026', seasonTypes: [ProviderSeasonType.POSTSEASON], dateWindow: { span: null } });
  });

  it('picks by the provider\'s own id for an event with no Season provider id, whatever its slots name', () => {
    expect(eventReadSelectionOf(scope({ providerSeasonId: null, slotPlaces: [{ seasonSlotId: 'slot-1', place: ROUND_ONE }] }), EVERY_WAY)).toEqual({ by: 'OWN_ID' });
  });

  it('skips a pick the league\'s reads cannot make, falling to the next that applies', () => {
    const placed = scope({ slotPlaces: [{ seasonSlotId: 'slot-1', place: ROUND_ONE }] });
    const weekly = scope({ weeks: [{ seasonSlotId: 'slot-1', week: WEEK }] });

    expect(eventReadSelectionOf(placed, { weeks: true, slotPlaces: false, season: true }).by).toBe('SEASON');
    expect(eventReadSelectionOf(weekly, { weeks: false, slotPlaces: true, season: true }).by).toBe('SEASON');
    expect(eventReadSelectionOf(placed, { weeks: false, slotPlaces: false, season: false })).toEqual({ by: 'OWN_ID' });
  });
});
