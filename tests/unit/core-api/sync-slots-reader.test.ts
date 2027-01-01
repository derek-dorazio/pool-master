import { SyncSlotsReader } from '../../../packages/core-api/src/modules/events/sync-slots-reader';
import type { SlotPlacement, SyncSlotRow, TestSyncSlotRow } from '@poolmaster/shared/db';
import { EventGrouping, MatchFormat, ProviderSeasonType, seasonPlace, SeasonSlotStatus, SlotKind, SlotWindowStatus, vendorPlace } from '@poolmaster/shared/domain';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

const WINDOW = { startsAt: new Date('2026-12-13T10:00:00.000Z'), endsAt: new Date('2027-01-26T12:00:00.000Z'), status: SlotWindowStatus.CONFIRMED };
const WEEK = { weekNumber: 1, startsAt: new Date('2026-10-19T04:00:00.000Z'), endsAt: new Date('2026-10-26T04:00:00.000Z') };

const testRow = (id: string): TestSyncSlotRow => ({
  seasonSlotId: id, sportLeagueId: 'league', slotDefinitionId: `definition-${id}`, key: id.toUpperCase(), slotKind: SlotKind.WEEK, slotName: null, matchFormat: MatchFormat.HEAD_TO_HEAD,
  status: SeasonSlotStatus.SCHEDULED, startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null,
  seasonCompetitionId: 'competition-1', competitionName: 'Regular season', competitionGrouping: EventGrouping.EVENT_PER_SLOT,
});
/** A slot holding a window and a week, whichever way its definition is placed. */
const row = (id: string, conferenceTeamIds: string[] | null = null): SyncSlotRow => ({ ...testRow(id), linkedCode: null, confirmedGameIds: new Set(), window: WINDOW, calendarWeek: WEEK, conferenceTeamIds });
const placed = (over: Partial<SlotPlacement>): SlotPlacement => ({ place: null, byWindow: false, byConfirmedGames: false, byCalendarWeek: false, ...over });

function build(rows: SyncSlotRow[], placements: Record<string, SlotPlacement> = {}) {
  const deps = {
    seasons: {
      findSyncSlotRows: jest.fn(async () => rows),
      findTestSyncSlotRows: jest.fn(async () => rows.map((each) => testRow(each.seasonSlotId))),
      findTimedStartSlotRows: jest.fn(async () => rows.map(({ slotDefinitionId, status, startsAt, startsAtPrecision, linkedCode }) => ({ slotDefinitionId, status, startsAt, startsAtPrecision, linkedCode }))),
      findWeekPollSlotRows: jest.fn(async () => rows.flatMap(({ seasonSlotId, slotDefinitionId, slotKind, status, startsAt }) => [{ seasonSlotId, slotDefinitionId, kindDefinition: kindDefinitionOf(slotKind), status, startsAt, testSlot: false }, { seasonSlotId: `test-${seasonSlotId}`, slotDefinitionId, kindDefinition: kindDefinitionOf(slotKind), status, startsAt, testSlot: true }])),
    },
    slotPlays: { findSlotsDatedByGames: jest.fn(async (_ids: readonly string[]) => new Map([['first', { sportEventId: 'event-1', datedByGames: true }]])) },
    definitionMappings: { findSlotPlacements: jest.fn(async () => new Map(Object.entries(placements).map(([id, placement]) => [`definition-${id}`, placement] as const))) },
    participantMappings: { findEveryTeamFeedId: jest.fn(async (_teamIds: readonly string[], _mappingId: string) => [{ participantId: 'team-a', externalId: '9' }, { participantId: 'team-a', externalId: '3' }, { participantId: 'team-b', externalId: '5' }]) },
    templates: { findSlotDefinitionIdsOfSetups: jest.fn(async (_sportLeagueId: string, _ids: readonly string[]) => new Set(['definition-first'])) },
  };
  return { deps, reader: new SyncSlotsReader(deps) };
}

describe('SyncSlotsReader.findSyncSlots', () => {
  it('gives each slot the event on it, whether its games date it and whether a contest setup lists it, and none of them for a free slot', async () => {
    const { deps, reader } = build([row('first'), row('second')]);

    const slots = await reader.findSyncSlots('season-2026', 'mapping-1');

    expect(slots.map(({ seasonSlotId, sportEventId, datedByGames, coveredByTemplate, testSlot, eventGrouping }) => ({ seasonSlotId, sportEventId, datedByGames, coveredByTemplate, testSlot, eventGrouping }))).toEqual([
      { seasonSlotId: 'first', sportEventId: 'event-1', datedByGames: true, coveredByTemplate: true, testSlot: false, eventGrouping: EventGrouping.EVENT_PER_SLOT },
      { seasonSlotId: 'second', sportEventId: null, datedByGames: false, coveredByTemplate: false, testSlot: false, eventGrouping: EventGrouping.EVENT_PER_SLOT },
    ]);
    // Each owner is asked once, for every slot.
    expect(deps.slotPlays.findSlotsDatedByGames.mock.calls).toEqual([[['first', 'second']]]);
    expect(deps.templates.findSlotDefinitionIdsOfSetups.mock.calls).toEqual([['league', ['definition-first', 'definition-second']]]);
    expect(deps.seasons.findSyncSlotRows).toHaveBeenCalledWith('season-2026', 'mapping-1');
  });

  it('gives a slot its window only where the provider places it by window, its week only where it places it by week, and neither where it names its place or confirms its games (#2771)', async () => {
    const { reader } = build([row('window'), row('week'), row('place'), row('confirmed'), row('unmapped')], {
      window: placed({ byWindow: true }), week: placed({ byCalendarWeek: true }), place: placed({ place: seasonPlace(ProviderSeasonType.POSTSEASON, 1) }), confirmed: placed({ byConfirmedGames: true }),
    });

    const slots = await reader.findSyncSlots('season-2026', 'mapping-1');

    expect(slots.map(({ providerPlace, placedByWindow, window, calendarWeek, restOfPhase }) => ({ providerPlace, placedByWindow, window, calendarWeek, restOfPhase }))).toEqual([
      { providerPlace: null, placedByWindow: true, window: WINDOW, calendarWeek: null, restOfPhase: false },
      { providerPlace: null, placedByWindow: false, window: null, calendarWeek: WEEK, restOfPhase: false },
      { providerPlace: seasonPlace(ProviderSeasonType.POSTSEASON, 1), placedByWindow: false, window: null, calendarWeek: null, restOfPhase: false },
      { providerPlace: null, placedByWindow: false, window: null, calendarWeek: null, restOfPhase: true },
      { providerPlace: null, placedByWindow: false, window: null, calendarWeek: null, restOfPhase: false },
    ]);
  });

  it('names a conference\'s teams by every id the feed has for them, with none for a team the feed does not know, and null for a competition with no conference (#2052)', async () => {
    const { deps, reader } = build([row('east', ['team-a', 'team-unknown']), row('west', ['team-b']), row('open')]);

    const slots = await reader.findSyncSlots('season-2026', 'mapping-1');

    expect(slots.map((slot) => slot.conferenceTeams)).toEqual([new Set(['9', '3']), new Set(['5']), null]);
    expect(deps.participantMappings.findEveryTeamFeedId.mock.calls).toEqual([[['team-a', 'team-unknown', 'team-b'], 'mapping-1']]);
  });
});

describe('SyncSlotsReader.findTestSyncSlots', () => {
  it('places each test slot by its own id alone, as an event of its own, with the event on it (#3290)', async () => {
    const { deps, reader } = build([row('first')]);

    const slots = await reader.findTestSyncSlots('season-2026', 'mapping-1');

    // The league is what the reader asks by, never part of the answer.
    expect(slots.map((slot) => ({ ...slot, sportLeagueId: 'league' }))).toEqual([{
      ...testRow('first'), sportEventId: 'event-1', datedByGames: true, coveredByTemplate: true,
      testSlot: true, eventGrouping: EventGrouping.EVENT_PER_SLOT, providerPlace: vendorPlace('first'), linkedCode: null, placedByWindow: false, restOfPhase: false,
      window: null, calendarWeek: null, conferenceTeams: null, confirmedGameIds: new Set(),
    }]);
    expect(deps.seasons.findTestSyncSlotRows).toHaveBeenCalledWith('season-2026', 'mapping-1');
    expect(deps.definitionMappings.findSlotPlacements).not.toHaveBeenCalled();
  });
});

describe('SyncSlotsReader.findTimedStartSlots', () => {
  it('gives each slot the place the provider names it by and the code it was linked to by, null for a slot it does not name, asking nothing of its event, its setups or its teams (#2781)', async () => {
    const at = { status: SeasonSlotStatus.SCHEDULED, startsAt: null, startsAtPrecision: null };
    const { deps, reader } = build([{ ...row('named'), linkedCode: 'R7' }, row('window')], { named: placed({ place: vendorPlace('40') }), window: placed({ byWindow: true }) });

    await expect(reader.findTimedStartSlots('season-2026', 'mapping-1')).resolves.toEqual([
      { ...at, linkedCode: 'R7', providerPlace: vendorPlace('40') },
      { ...at, linkedCode: null, providerPlace: null },
    ]);
    expect(deps.seasons.findTimedStartSlotRows).toHaveBeenCalledWith('season-2026', 'mapping-1');
    for (const read of [deps.slotPlays.findSlotsDatedByGames, deps.templates.findSlotDefinitionIdsOfSetups, deps.participantMappings.findEveryTeamFeedId]) expect(read).not.toHaveBeenCalled();
  });
});

describe('SyncSlotsReader.findWeekPollSlots', () => {
  it('gives each week slot the event on it and the place the provider names it by, a test slot its own id as its place, asking nothing of its setups or its teams (#2165, #3290)', async () => {
    const week = { kindDefinition: kindDefinitionOf(SlotKind.WEEK), status: SeasonSlotStatus.SCHEDULED, startsAt: null };
    const free = { sportEventId: null, datedByGames: false };
    const place = seasonPlace(ProviderSeasonType.WHOLE_SEASON, 1);
    const { deps, reader } = build([row('first'), row('unnamed')], { first: placed({ place }) });

    await expect(reader.findWeekPollSlots('season-2026', 'mapping-1')).resolves.toEqual([
      { seasonSlotId: 'first', ...week, providerPlace: place, sportEventId: 'event-1', datedByGames: true },
      { seasonSlotId: 'test-first', ...week, ...free, providerPlace: vendorPlace('test-first') },
      { seasonSlotId: 'unnamed', ...week, ...free, providerPlace: null },
      { seasonSlotId: 'test-unnamed', ...week, ...free, providerPlace: vendorPlace('test-unnamed') },
    ]);
    expect(deps.seasons.findWeekPollSlotRows).toHaveBeenCalledWith('season-2026', 'mapping-1');
    expect(deps.slotPlays.findSlotsDatedByGames.mock.calls).toEqual([[['first', 'test-first', 'unnamed', 'test-unnamed']]]);
    for (const read of [deps.templates.findSlotDefinitionIdsOfSetups, deps.participantMappings.findEveryTeamFeedId]) expect(read).not.toHaveBeenCalled();
  });
});
