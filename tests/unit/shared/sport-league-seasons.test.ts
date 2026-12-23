/**
 * A sport league's Seasons (#2003): the one current-Season rule every reader goes through, the
 * Seasons the events sync reads, the Seasons' one order with their phases and slots, the daily
 * recompute that writes the current Season, and the DTO the API sends.
 */
import { fakeLogger } from '../../support/fake-logger';
import { expect, jest } from '@jest/globals';
import {
  isSeasonMissing,
  StartPrecision,
  lastProviderMappedSeason,
  currentSeasonOf,
  eventDatesFromSlots,
  isNextSeasonNeeded,
  testEventSlotRefusal,
  LeaguePhase,
  orderSportLeagueSeasons,
  previousSeasonIds,
  SeasonCompetitionStatus,
  SeasonSlotStatus,
  seasonsToSync,
  SeriesFormat,
  SportEventStatus,
  AutoReleaseCheckOutcome,
  SlotKind,
  SlotPairing,
  slotNeedsDates,
  SlotWindowStatus,
  syncSeasonStateOf,
  SyncSeasonState,
  type CurrentSeasonCandidate,
  type SportLeagueSeasonCompetition,
  type SportLeagueSeasonDetail,
  type SportLeagueSeasonPhase,
  type SportLeagueSeasonCompetitionSlot,
} from '@poolmaster/shared/domain';
import type { SportLeagueCurrentSeasonFacts } from '@poolmaster/shared/db';
import { SportLeagueSeasonListResponseSchema } from '@poolmaster/shared/dto/sport-catalog.dto';
import { mapSportLeagueSeasonToDto } from '../../../packages/core-api/src/mappers';
import { CurrentSeasonRecompute } from '../../../packages/core-api/src/modules/sport-catalog/current-season-recompute';

const at = (iso: string) => new Date(iso);

/** The NFL's 2025 and 2026 Seasons, each from September to the Super Bowl in February. */
function nfl(overrides: { s2026HasSyncedEvent?: boolean } = {}): CurrentSeasonCandidate[] {
  return [
    { id: 'nfl-2026', startsAt: at('2026-09-01T00:00:00Z'), endsAt: at('2027-02-28T00:00:00Z'), hasSyncedEvent: overrides.s2026HasSyncedEvent ?? false },
    { id: 'nfl-2025', startsAt: at('2025-09-01T00:00:00Z'), endsAt: at('2026-02-28T00:00:00Z'), hasSyncedEvent: true },
  ];
}

describe('currentSeasonOf', () => {
  it('is the Season whose span holds now, so in January the NFL Season that began the autumn before is still current', () => {
    expect(currentSeasonOf(nfl(), at('2026-01-20T00:00:00Z'))).toBe('nfl-2025');
  });

  it('stays the Season that ended last between Seasons while the next has no synced event', () => {
    expect(currentSeasonOf(nfl(), at('2026-06-01T00:00:00Z'))).toBe('nfl-2025');
  });

  it('moves to the next Season between Seasons once the sync has made an event in it, its schedule being published', () => {
    expect(currentSeasonOf(nfl({ s2026HasSyncedEvent: true }), at('2026-06-01T00:00:00Z'))).toBe('nfl-2026');
  });

  it('is the first Season of a league whose Seasons all lie ahead, and null for a league with none', () => {
    expect(currentSeasonOf(nfl(), at('2025-01-01T00:00:00Z'))).toBe('nfl-2025');
    expect(currentSeasonOf([], at('2026-01-01T00:00:00Z'))).toBeNull();
  });

  it('is the last Season once every one has ended', () => {
    expect(currentSeasonOf(nfl(), at('2028-01-01T00:00:00Z'))).toBe('nfl-2026');
  });
});

describe('seasonsToSync', () => {
  const seasons = [
    { id: 's2027', startsAt: at('2027-01-01T00:00:00Z') },
    { id: 's2025', startsAt: at('2025-01-01T00:00:00Z') },
    { id: 's2026', startsAt: at('2026-01-01T00:00:00Z') },
  ];

  it('reads the current Season and every later one in date order, never an earlier one', () => {
    expect(seasonsToSync(seasons, 's2026').map((season) => season.id)).toEqual(['s2026', 's2027']);
  });

  it('reads nothing for a league with no current Season, or one naming a Season it does not have', () => {
    expect(seasonsToSync(seasons, null)).toEqual([]);
    expect(seasonsToSync(seasons, 'gone')).toEqual([]);
  });
});

const NOW = new Date('2027-01-10T18:00:00.000Z');

function slot(key: string, overrides: Partial<SportLeagueSeasonCompetitionSlot> = {}): SportLeagueSeasonCompetitionSlot {
  return {
    id: `slot-${key}`, slotDefinitionId: `def-${key}`, key, slotKind: SlotKind.WEEK, weekNumber: null, name: null,
    startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, locksAt: null, status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1,
    pairing: SlotPairing.FIXED, isTestData: false, label: null, window: null, sportEventId: null, placedByWindow: false, placedByConfirmedGames: false, bracketSeatCount: 0, ...overrides,
  };
}

/** A Season competition of `code` holding `slots`, at `orderIndex` in its phase. */
function competition(code: string, slots: SportLeagueSeasonCompetitionSlot[], orderIndex = 1, id = `c-${code}`, sportLeagueCompetitionId = id): SportLeagueSeasonCompetition {
  return { id, sportLeagueCompetitionId, code, orderIndex, status: SeasonCompetitionStatus.SCHEDULED, championParticipantId: null, championName: null, slots };
}

/** A Season phase with one competition, coded as the phase, holding `slots`; or the competitions given. */
function phaseOf(id: string, phase: LeaguePhase, slots: SportLeagueSeasonCompetitionSlot[], competitions = [competition(phase, slots, 1, `${id}-c`)]): SportLeagueSeasonPhase {
  return { id, phase, isSynced: true, status: SeasonCompetitionStatus.SCHEDULED, competitions };
}

function season(id: string, year: number, overrides: Partial<SportLeagueSeasonDetail> = {}): SportLeagueSeasonDetail {
  return {
    id, sportLeagueId: 'league', name: String(year), championshipYear: year,
    startsAt: at(`${year}-01-01T00:00:00Z`), endsAt: at(`${year}-12-31T00:00:00Z`),
    isCurrent: false, readBySync: false, scheduleState: null, providerMappings: [], phases: [], ...overrides,
  };
}

describe('orderSportLeagueSeasons', () => {
  it('lists Seasons latest first, with each Season\'s provider ids by provider name and its phases in play order', () => {
    const mapping = (providerName: string) => ({
      id: `m-${providerName}`, sportLeagueProviderMappingId: 'lm', providerId: `p-${providerName}`, providerName, providerLeagueId: 'pl-nfl', providerLeagueCode: 'nfl', providerSeasonId: '2026',
    });
    const ordered = orderSportLeagueSeasons([
      season('s2025', 2025),
      season('s2026', 2026, {
        providerMappings: [mapping('Zeta'), mapping('Alpha')],
        phases: [
          phaseOf('post', LeaguePhase.POSTSEASON, []),
          phaseOf('reg', LeaguePhase.REGULAR, []),
        ],
      }),
    ]);

    expect(ordered.map((each) => each.id)).toEqual(['s2026', 's2025']);
    expect(ordered[0]?.providerMappings.map((each) => each.providerName)).toEqual(['Alpha', 'Zeta']);
    expect(ordered[0]?.phases.map((each) => each.phase)).toEqual([LeaguePhase.REGULAR, LeaguePhase.POSTSEASON]);
  });

  it('puts weeks in number order, knockout rounds after them, tournaments by start with undated ones last, and each test slot after its synced slot by label', () => {
    const [ordered] = orderSportLeagueSeasons([season('s', 2026, {
      phases: [phaseOf('p', LeaguePhase.REGULAR, [
          slot('final', { slotKind: SlotKind.FINAL }),
          slot('week-2', { id: 'week-2-test-b', weekNumber: 2, isTestData: true, label: 'B' }),
          slot('week-2', { id: 'week-2', weekNumber: 2 }),
          slot('week-2', { id: 'week-2-test-a', weekNumber: 2, isTestData: true, label: 'A' }),
          slot('week-1', { weekNumber: 1 }),
        ]), phaseOf('t', LeaguePhase.POSTSEASON, [
          slot('undated', { slotKind: SlotKind.TOURNAMENT }),
          slot('june', { slotKind: SlotKind.TOURNAMENT, startsAt: at('2026-06-01T00:00:00Z') }),
          slot('april', { slotKind: SlotKind.TOURNAMENT, startsAt: at('2026-04-01T00:00:00Z') }),
        ])],
    })]);

    expect(ordered.phases[0]?.competitions[0]?.slots.map((each) => each.id)).toEqual(['slot-week-1', 'week-2', 'week-2-test-a', 'week-2-test-b', 'slot-final']);
    expect(ordered.phases[1]?.competitions[0]?.slots.map((each) => each.key)).toEqual(['april', 'june', 'undated']);
  });

  it('orders two undated tournaments by key, and puts an unlabelled test slot before a labelled one', () => {
    const [ordered] = orderSportLeagueSeasons([season('s', 2026, {
      phases: [phaseOf('p', LeaguePhase.REGULAR, [
          slot('zurich', { slotKind: SlotKind.TOURNAMENT }),
          slot('dated', { slotKind: SlotKind.TOURNAMENT, startsAt: at('2026-05-01T00:00:00Z') }),
          slot('augusta', { slotKind: SlotKind.TOURNAMENT }),
          slot('week-3', { id: 'week-3-test-a', weekNumber: 3, isTestData: true, label: 'A' }),
          slot('week-3', { id: 'week-3-test', weekNumber: 3, isTestData: true }),
        ])],
    })]);

    expect(ordered.phases[0]?.competitions[0]?.slots.map((each) => each.id)).toEqual(['week-3-test', 'week-3-test-a', 'slot-dated', 'slot-augusta', 'slot-zurich']);
  });
});

describe('orderSportLeagueSeasons, competitions', () => {
  it('orders a phase\'s competitions by their order index, not by code, and the slots within each', () => {
    const [ordered] = orderSportLeagueSeasons([season('s', 2026, {
      phases: [phaseOf('post', LeaguePhase.POSTSEASON, [], [
        competition('CFP', [slot('FINAL', { slotKind: SlotKind.FINAL }), slot('QUARTERFINAL', { slotKind: SlotKind.QUARTERFINAL })], 2),
        competition('BOWLS', [slot('ROSE', { slotKind: SlotKind.TOURNAMENT }), slot('ORANGE', { slotKind: SlotKind.TOURNAMENT })], 1),
      ])],
    })]);

    expect(ordered.phases[0]?.competitions.map((each) => [each.code, each.slots.map((item) => item.key)])).toEqual([
      ['BOWLS', ['ORANGE', 'ROSE']],
      ['CFP', ['QUARTERFINAL', 'FINAL']],
    ]);
  });
});

describe('CurrentSeasonRecompute', () => {
  function recompute(facts: SportLeagueCurrentSeasonFacts[]) {
    const seasons = {
      findCurrentSeasonFacts: jest.fn(async () => facts),
      setCurrentSeasons: jest.fn(async (_changes: ReadonlyArray<{ sportLeagueId: string; currentSeasonId: string | null }>) => undefined),
    };
    const logger = fakeLogger();
    return { step: new CurrentSeasonRecompute(seasons, logger), seasons, logger };
  }

  it('writes only the leagues whose current Season moved by the one rule, logging each move, and reports how many moved', async () => {
    const { step, seasons, logger } = recompute([
      { sportLeagueId: 'nfl', currentSeasonId: 'nfl-2025', seasons: nfl({ s2026HasSyncedEvent: true }) },
      { sportLeagueId: 'steady', currentSeasonId: 'nfl-2025', seasons: nfl() },
    ]);

    await expect(step.purge(at('2026-06-01T00:00:00Z'))).resolves.toBe(1);

    expect(seasons.setCurrentSeasons).toHaveBeenCalledWith([{ sportLeagueId: 'nfl', currentSeasonId: 'nfl-2026' }]);
    expect(logger.info).toHaveBeenCalledWith(
      { action: 'sportLeague.currentSeason.moved', data: { sportLeagueId: 'nfl', currentSeasonId: 'nfl-2026', previousSeasonId: 'nfl-2025' } },
      expect.any(String),
    );
  });

  it('writes nothing and reports none when every league\'s current Season is already right', async () => {
    const { step, seasons } = recompute([{ sportLeagueId: 'nfl', currentSeasonId: 'nfl-2025', seasons: nfl() }]);

    await expect(step.purge(at('2026-01-20T00:00:00Z'))).resolves.toBe(0);
    expect(seasons.setCurrentSeasons).toHaveBeenCalledWith([]);
  });
});

/** The Season list's counts for a slot mapping: each named event covering a slot, with no contests or findings. */
function slotCounts(eventIds: readonly string[] = [], openFindingsBySlot: ReadonlyMap<string, number> = new Map()) {
  return {
    events: new Map(eventIds.map((id) => [id, { id, name: { name: `Event ${id}`, weekName: null }, status: SportEventStatus.SCHEDULED, autoReleaseOutcome: null, contestCount: 0, openFindingCount: 0 }])),
    openFindingsBySlot,
  };
}

describe('mapSportLeagueSeasonToDto', () => {
  it('sends dates as ISO strings, an undated slot\'s dates as null, and every field the contract declares', () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const dto = mapSportLeagueSeasonToDto(season(id(1), 2026, {
      isCurrent: true,
      providerMappings: [{ id: id(2), sportLeagueProviderMappingId: id(3), providerId: id(4), providerName: 'BALLDONTLIE', providerLeagueId: id(20), providerLeagueCode: 'nfl', providerSeasonId: '2026' }],
      phases: [phaseOf(id(5), LeaguePhase.REGULAR, [], [competition(LeaguePhase.REGULAR, [
          { ...slot('week-1', { weekNumber: 1, startsAt: at('2026-09-10T00:00:00Z'), endsAt: at('2026-09-15T00:00:00Z') }), id: id(6), slotDefinitionId: id(7) },
          { ...slot('week-2', { id: 'week-2', weekNumber: 2 }), id: id(8), slotDefinitionId: id(9) },
        ], 1, id(10))])],
    }), NOW, slotCounts());

    expect(SportLeagueSeasonListResponseSchema.parse({ seasons: [dto] })).toEqual({ seasons: [dto] });
    expect(dto).toMatchObject({
      name: '2026', championshipYear: 2026, startsAt: '2026-01-01T00:00:00.000Z', isCurrent: true,
      providerMappings: [{ providerSeasonId: '2026', providerLeagueId: id(20), providerLeagueCode: 'nfl' }],
      phases: [{ status: SeasonCompetitionStatus.SCHEDULED, competitions: [{ code: LeaguePhase.REGULAR, status: SeasonCompetitionStatus.SCHEDULED, championParticipantId: null, championName: null, slots: [{ startsAt: '2026-09-10T00:00:00.000Z', endsAt: '2026-09-15T00:00:00.000Z' }, { startsAt: null, endsAt: null }] }] }],
    });
  });
});

describe('the slots that still need dates (#2012, #1924)', () => {
  const window = (status: SlotWindowStatus) => ({ startsAt: at('2026-12-30T10:00:00Z'), endsAt: at('2027-01-02T12:00:00Z'), status });

  it('needs dates for a slot placed by date window with no window, or only a tentative one, and none once its window is confirmed', () => {
    expect(slotNeedsDates({ placedByWindow: true, window: null })).toBe(true);
    expect(slotNeedsDates({ placedByWindow: true, window: window(SlotWindowStatus.TENTATIVE) })).toBe(true);
    expect(slotNeedsDates({ placedByWindow: true, window: window(SlotWindowStatus.CONFIRMED) })).toBe(false);
  });

  it('never needs dates for a slot its provider places by code, window or none', () => {
    expect(slotNeedsDates({ placedByWindow: false, window: null })).toBe(false);
  });

  it('flags each needing slot of a Season the sync reads, with counts per competition and Season, sends its window, and flags none in a Season the sync no longer reads', () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const playoff = (readBySync: boolean) => season(id(1), 2026, {
      readBySync,
      phases: [phaseOf(id(2), LeaguePhase.POSTSEASON, [], [competition(LeaguePhase.POSTSEASON, [
          { ...slot('ROUND_OF_16', { placedByWindow: true, window: window(SlotWindowStatus.TENTATIVE) }), id: id(3), slotDefinitionId: id(4) },
          { ...slot('QUARTERFINAL', { placedByWindow: true, window: window(SlotWindowStatus.CONFIRMED) }), id: id(5), slotDefinitionId: id(6) },
          { ...slot('FINAL', { placedByWindow: true }), id: id(7), slotDefinitionId: id(8) },
        ], 1, id(10))])],
    });

    const open = mapSportLeagueSeasonToDto(playoff(true), NOW, slotCounts());
    expect(SportLeagueSeasonListResponseSchema.parse({ seasons: [open] })).toEqual({ seasons: [open] });
    expect(open.slotsNeedingDates).toBe(2);
    expect(open.phases[0].competitions[0].slotsNeedingDates).toBe(2);
    expect(open.phases[0].competitions[0].slots.map((each) => [each.key, each.needsDates])).toEqual([['ROUND_OF_16', true], ['QUARTERFINAL', false], ['FINAL', true]]);
    expect(open.phases[0].competitions[0].slots[0].window).toEqual({ startsAt: '2026-12-30T10:00:00.000Z', endsAt: '2027-01-02T12:00:00.000Z', status: SlotWindowStatus.TENTATIVE });

    const ended = mapSportLeagueSeasonToDto(playoff(false), NOW, slotCounts());
    expect(ended.slotsNeedingDates).toBe(0);
    expect(ended.phases[0].competitions[0].slots.some((each) => each.needsDates)).toBe(false);
  });
});

describe('the slots that still need dates, across competitions', () => {
  it('counts each competition\'s needing slots on that competition and sums every competition\'s on the Season', () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const needing = (key: string, n: number) => ({ ...slot(key, { placedByWindow: true }), id: id(n), slotDefinitionId: id(n + 50) });
    const dto = mapSportLeagueSeasonToDto(season(id(1), 2026, {
      readBySync: true,
      phases: [phaseOf(id(2), LeaguePhase.POSTSEASON, [], [
        competition('BOWLS', [needing('ROSE', 3)], 1, id(4)),
        competition('CFP', [needing('SEMIFINAL', 5), needing('FINAL', 6)], 2, id(7)),
      ])],
    }), NOW, slotCounts());

    expect(SportLeagueSeasonListResponseSchema.parse({ seasons: [dto] })).toEqual({ seasons: [dto] });
    expect(dto.phases[0].competitions.map((each) => [each.code, each.slotsNeedingDates])).toEqual([['BOWLS', 1], ['CFP', 2]]);
    expect(dto.slotsNeedingDates).toBe(3);
  });
});

describe('eventDatesFromSlots', () => {
  const span = (startsAt: string | null, endsAt: string | null, endsAtPrecision: StartPrecision = StartPrecision.DATE_TIME) => ({
    startsAt: startsAt === null ? null : at(startsAt),
    endsAt: endsAt === null ? null : at(endsAt),
    endsAtPrecision: endsAt === null ? null : endsAtPrecision,
  });
  const timed = (iso: string) => ({ at: at(iso), precision: StartPrecision.DATE_TIME });

  it('takes the earliest start and the latest end of several slots, whatever their order', () => {
    expect(eventDatesFromSlots([
      span('2026-03-20T00:00:00Z', '2026-03-22T00:00:00Z'),
      span('2026-03-13T00:00:00Z', '2026-03-15T00:00:00Z'),
      span('2026-03-27T00:00:00Z', '2026-03-29T00:00:00Z'),
    ])).toEqual({ startDate: at('2026-03-13T00:00:00Z'), end: timed('2026-03-29T00:00:00Z') });
  });

  it('takes the latest end with its precision (#3570): a day-only last day ends the event, and a timed end on that same stored day wins the tie', () => {
    expect(eventDatesFromSlots([
      span('2026-03-13T00:00:00Z', '2026-03-15T00:00:00Z', StartPrecision.DATE),
      span('2026-03-13T00:00:00Z', '2026-03-14T23:00:00Z'),
    ])).toEqual({ startDate: at('2026-03-13T00:00:00Z'), end: { at: at('2026-03-15T00:00:00Z'), precision: StartPrecision.DATE } });
    expect(eventDatesFromSlots([
      span('2026-03-13T00:00:00Z', '2026-03-15T00:00:00Z', StartPrecision.DATE),
      span('2026-03-13T00:00:00Z', '2026-03-15T00:00:00Z'),
    ])?.end).toEqual(timed('2026-03-15T00:00:00Z'));
  });

  it('leaves the end null while any slot has no end, keeping the earliest start', () => {
    expect(eventDatesFromSlots([span('2026-03-13T00:00:00Z', '2026-03-15T00:00:00Z'), span('2026-03-20T00:00:00Z', null)]))
      .toEqual({ startDate: at('2026-03-13T00:00:00Z'), end: null });
  });

  it('starts from the slots that have a start, and is null when none has one yet', () => {
    expect(eventDatesFromSlots([span(null, null), span('2026-03-20T00:00:00Z', '2026-03-22T00:00:00Z')]))
      .toEqual({ startDate: at('2026-03-20T00:00:00Z'), end: null });
    expect(eventDatesFromSlots([span(null, null), span(null, null)])).toBeNull();
  });

  it('is null for an event with no slots, which keeps the feed\'s dates', () => {
    expect(eventDatesFromSlots([])).toBeNull();
  });
});

describe('testEventSlotRefusal', () => {
  it('lets a free test slot of the current Season take a test event while its lock, if any, is still ahead', () => {
    expect(testEventSlotRefusal({ isTestData: true, sportEventId: null, locksAt: null }, true, NOW)).toBeNull();
    expect(testEventSlotRefusal({ isTestData: true, sportEventId: null, locksAt: new Date(NOW.getTime() + 1) }, true, NOW)).toBeNull();
  });

  it('refuses a slot the sync keeps first, then a test slot outside the current Season, then one already taken, then a free one whose lock has passed, at the lock itself too', () => {
    const passed = new Date(NOW.getTime() - 1);
    expect(testEventSlotRefusal({ isTestData: false, sportEventId: 'event-1', locksAt: passed }, false, NOW)).toBe('SEASON_SLOT_NOT_TEST');
    expect(testEventSlotRefusal({ isTestData: true, sportEventId: 'event-1', locksAt: passed }, false, NOW)).toBe('SEASON_SLOT_NOT_CURRENT');
    expect(testEventSlotRefusal({ isTestData: true, sportEventId: 'event-1', locksAt: passed }, true, NOW)).toBe('SEASON_SLOT_TAKEN');
    expect(testEventSlotRefusal({ isTestData: true, sportEventId: null, locksAt: passed }, true, NOW)).toBe('SEASON_SLOT_LOCK_PASSED');
    expect(testEventSlotRefusal({ isTestData: true, sportEventId: null, locksAt: NOW }, true, NOW)).toBe('SEASON_SLOT_LOCK_PASSED');
  });
});

describe('mapSportLeagueSeasonToDto: the event covering each slot (#3409)', () => {
  it('sends an event across two slots alike on both, its counts with it, each slot\'s own findings count, and no event on a free slot', () => {
    const counts = {
      events: new Map([['final', {
        id: 'final', name: { name: 'The Final', weekName: null }, status: SportEventStatus.DRAFT, autoReleaseOutcome: AutoReleaseCheckOutcome.HELD, contestCount: 3, openFindingCount: 2,
      }]]),
      openFindingsBySlot: new Map([['slot-semi', 1]]),
    };
    const dto = mapSportLeagueSeasonToDto(season('s', 2026, {
      isCurrent: true,
      phases: [phaseOf('p', LeaguePhase.POSTSEASON, [slot('semi', { sportEventId: 'final' }), slot('last', { sportEventId: 'final' }), slot('free')])],
    }), NOW, counts);

    const slots = dto.phases.flatMap((phase) => phase.competitions).flatMap((each) => each.slots);
    const covering = { id: 'final', name: 'The Final', weekName: null, status: SportEventStatus.DRAFT, autoReleaseOutcome: AutoReleaseCheckOutcome.HELD, contestCount: 3, openFindingCount: 2 };
    expect(slots.map((each) => [each.key, each.event, each.openFindingCount])).toEqual([['semi', covering, 1], ['last', covering, 0], ['free', null, 0]]);
  });

  it('sends a slot whose covering event was deleted between the list\'s reads as free: no event, no event id, and it takes a test event again', () => {
    const dto = mapSportLeagueSeasonToDto(season('s', 2026, { isCurrent: true, phases: [phaseOf('p', LeaguePhase.REGULAR, [slot('w1', { isTestData: true, label: 'QA', sportEventId: 'gone' })])] }), NOW, slotCounts());

    const [only] = dto.phases.flatMap((phase) => phase.competitions).flatMap((each) => each.slots);
    expect(only).toMatchObject({ sportEventId: null, event: null, takesTestEvent: true });
  });
});

describe('mapSportLeagueSeasonToDto: which slots take a test event', () => {
  it('says a free test slot of the current Season takes one, and a taken, locked, synced or past-Season slot does not', () => {
    const regularOf = (slots: SportLeagueSeasonCompetitionSlot[]) => [phaseOf('p', LeaguePhase.REGULAR, slots)];
    const current = mapSportLeagueSeasonToDto(season('s-now', 2026, {
      isCurrent: true,
      phases: regularOf([
        slot('free', { isTestData: true, label: 'QA 1' }),
        slot('taken', { isTestData: true, label: 'QA 2', sportEventId: 'event-1' }),
        slot('locked', { isTestData: true, label: 'QA 4', locksAt: new Date(NOW.getTime() - 60_000) }),
        slot('synced'),
      ]),
    }), NOW, slotCounts(['event-1']));
    const past = mapSportLeagueSeasonToDto(season('s-past', 2025, { phases: regularOf([slot('old', { isTestData: true, label: 'QA 3' })]) }), NOW, slotCounts());

    expect(current.phases.flatMap((phase) => phase.competitions).flatMap((each) => each.slots).map((each) => [each.key, each.takesTestEvent])).toEqual([
      ['free', true], ['taken', false], ['locked', false], ['synced', false],
    ]);
    expect(past.phases.flatMap((phase) => phase.competitions).flatMap((each) => each.slots).map((each) => each.takesTestEvent)).toEqual([false]);
  });
});

describe('syncSeasonStateOf', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
  const season = (startsAt: string, endsAt: string) => ({ startsAt: day(startsAt), endsAt: day(endsAt) });

  it('is in season while one of the Seasons\' spans holds now, on its first and last day too', () => {
    const nfl = [season('2026-09-01', '2027-02-15'), season('2027-09-01', '2028-02-15')];

    expect(syncSeasonStateOf(nfl, day('2026-11-27'), 0)).toBe(SyncSeasonState.IN_SEASON);
    expect(syncSeasonStateOf(nfl, day('2026-09-01'), 0)).toBe(SyncSeasonState.IN_SEASON);
    expect(syncSeasonStateOf(nfl, day('2027-02-15'), 0)).toBe(SyncSeasonState.IN_SEASON);
  });

  it('is off season between Seasons, before the first and for a league with no Season', () => {
    const nfl = [season('2026-09-01', '2027-02-15'), season('2027-09-01', '2028-02-15')];

    expect(syncSeasonStateOf(nfl, day('2027-05-01'), 0)).toBe(SyncSeasonState.OFFSEASON);
    expect(syncSeasonStateOf(nfl, day('2026-03-01'), 0)).toBe(SyncSeasonState.OFFSEASON);
    expect(syncSeasonStateOf([], day('2026-11-27'), 0)).toBe(SyncSeasonState.OFFSEASON);
  });

  it('is in season from the schedule\'s lead before a Season starts, so the opening slot\'s field (odds, spreads) syncs at the in-season interval before the first game (#2259)', () => {
    const nfl = [season('2026-09-01', '2027-02-15')];

    expect(syncSeasonStateOf(nfl, day('2026-08-22'), 14)).toBe(SyncSeasonState.IN_SEASON);
    expect(syncSeasonStateOf(nfl, day('2026-08-18'), 14)).toBe(SyncSeasonState.IN_SEASON);
    expect(syncSeasonStateOf(nfl, day('2026-08-17'), 14)).toBe(SyncSeasonState.OFFSEASON);
    expect(syncSeasonStateOf(nfl, day('2026-08-22'), 0)).toBe(SyncSeasonState.OFFSEASON);
  });

  it('keeps the end of a Season where it is: the lead moves only the start', () => {
    expect(syncSeasonStateOf([season('2026-09-01', '2027-02-15')], day('2027-02-16'), 14)).toBe(SyncSeasonState.OFFSEASON);
  });
});

describe('previousSeasonIds', () => {
  it("maps each Season to its league's Season with the next lower championship year, whatever order they come in, and leaves out each league's first", () => {
    const seasons = [
      { id: 'pga-2026', sportLeagueId: 'pga', championshipYear: 2026 },
      { id: 'nfl-2025', sportLeagueId: 'nfl', championshipYear: 2025 },
      { id: 'pga-2024', sportLeagueId: 'pga', championshipYear: 2024 },
      { id: 'nfl-2026', sportLeagueId: 'nfl', championshipYear: 2026 },
    ];

    expect(previousSeasonIds(seasons)).toEqual(new Map([['pga-2026', 'pga-2024'], ['nfl-2026', 'nfl-2025']]));
  });
});

describe('isNextSeasonNeeded (#3303)', () => {
  const NOW = new Date('2027-01-15T00:00:00.000Z');
  const DAY = 24 * 60 * 60 * 1000;
  const endingIn = (ms: number) => ({ endsAt: new Date(NOW.getTime() + ms) });

  it('is needed once the only Season still to end ends within the lead, at the boundary too, and not a minute past it', () => {
    expect(isNextSeasonNeeded([endingIn(60 * DAY)], NOW, 60)).toBe(true);
    expect(isNextSeasonNeeded([endingIn(60 * DAY + 60_000)], NOW, 60)).toBe(false);
  });

  it('is not needed when a later Season is already there', () => {
    expect(isNextSeasonNeeded([endingIn(5 * DAY), endingIn(400 * DAY)], NOW, 60)).toBe(false);
  });

  it('is not needed for a league with no Season still to end: SEASON_MISSING holds that one, and one problem holds one finding', () => {
    expect(isNextSeasonNeeded([], NOW, 60)).toBe(false);
  });
});

describe('isSeasonMissing, the SEASON_MISSING setup check (#3303)', () => {
  const NOW = new Date('2027-06-01T00:00:00Z');
  const season = (providerSeasonId: string | null, endsAt: string) => ({ providerSeasonId, endsAt: new Date(endsAt) });

  it('passes while the last Season the provider has an id for has not ended, ending at this moment included', () => {
    expect(isSeasonMissing([season('2026', '2026-12-31T00:00:00Z'), season('2027', '2027-06-01T00:00:00Z')], NOW)).toBe(false);
  });

  it('fails once that Season has ended, even when a later Season the provider has no id for runs on', () => {
    expect(isSeasonMissing([season('2026', '2027-05-31T23:59:59Z'), season(null, '2028-06-01T00:00:00Z')], NOW)).toBe(true);
  });

  it('fails for a league with no Season the provider has an id for, or none at all', () => {
    expect(isSeasonMissing([season(null, '2028-01-01T00:00:00Z')], NOW)).toBe(true);
    expect(isSeasonMissing([], NOW)).toBe(true);
  });
});

describe('lastProviderMappedSeason (#3303)', () => {
  it('names the last Season the provider has an id for, passing over a later one it has none for, and none when no Season has one', () => {
    const seasons = [{ id: 'a', providerSeasonId: '2026' }, { id: 'b', providerSeasonId: '2027' }, { id: 'c', providerSeasonId: null }];
    expect(lastProviderMappedSeason(seasons)?.id).toBe('b');
    expect(lastProviderMappedSeason([{ id: 'c', providerSeasonId: null }])).toBeUndefined();
  });
});
