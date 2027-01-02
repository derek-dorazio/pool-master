/**
 * A league's offerings (#2020): each active template with the Season slots a contest of it would
 * cover now, by its coverage mode, with a label and suggested name from the slots' names, its
 * dates, whether it can open now and its default scoring.
 */
import { expect } from '@jest/globals';
import {
  LineupValue,
  ContestOpening,
  ContestOpeningReason,
  ContestType,
  PickEmMode,
  LeaguePhase,
  ParticipantType,
  ScoringFamily,
  Sport,
  MatchFormat,
  ScoringDefinition,
  SeasonSlotStatus,
  SeriesFormat, PeriodUnit,
  SlotKind,
  SlotPairing,
  SportEventStatus,
  TemplateCoverageMode,
  tieredRosterChoices,
  type ContestConfigTemplate,
  type ContestTemplateSlot,
  type SportEventRoundMatchStructure,
} from '@poolmaster/shared/domain';
import {
  eventLevelOfferingsOf,
  offeringEventsOf,
  type OfferableEvent,
  type OfferableSeasonSlot,
  type ContestOffering,
  type SetUpOffering,
} from '../../../packages/core-api/src/modules/contest-management/offerings';
import { legacyMatch } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';
import { knockoutScoring, PICK_EM_ATS_SCORING } from '../../support/scoring-fixtures';
import { buildContestOffering } from '../../factories';
import { setUpContestTypesOf } from '../../../packages/core-api/src/modules/contest-management/set-up-offerings';
import { ContestOfferingsReader } from '../../../packages/core-api/src/modules/contest-management/offerings-reader';
import { OfferingParticipantsReader } from '../../../packages/core-api/src/modules/contest-management/offering-participants-reader';
import { NoticeOfferingsReader } from '../../../packages/core-api/src/modules/contest-management/notice-offerings-reader';
import type { ContestCreateSportEventState } from '../../../packages/core-api/src/modules/contest-management/service';
import type { ContestSetAsk } from '../../../packages/core-api/src/modules/events/event-set-slot-reader';
import type { ContestSet, SeasonPoolRequest } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { gamesOnEverySlot } from '../../support/event-games';
import { expectDefined } from '../../support/expect-defined';
import { withTypeDefinition } from '../../support/contest-type-definitions';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const LEAGUE = 'league-nfl';
const SEASON = 'season-2026';

function definition(id: string, overrides: Partial<ContestTemplateSlot> = {}): ContestTemplateSlot {
  return {
    id,
    key: id.toUpperCase(),
    name: null,
    slotKind: SlotKind.WEEK,
    weekNumber: null,
    sportLeagueCompetitionId: 'regular',
    competitionCode: 'REGULAR',
    competitionOrderIndex: 0,
    phase: LeaguePhase.REGULAR,
    matchFormat: MatchFormat.HEAD_TO_HEAD,
    seriesFormat: SeriesFormat.SINGLE_GAME, canEndTied: false, periods: null,
    ...overrides,
  };
}

const WEEK_1 = definition('week-1', { weekNumber: 1 });
const WEEK_2 = definition('week-2', { weekNumber: 2 });
const WEEK_3 = definition('week-3', { weekNumber: 3 });
const SUPER_BOWL = definition('super-bowl', {
  name: 'Super Bowl', slotKind: SlotKind.FINAL, sportLeagueCompetitionId: 'playoffs', competitionCode: 'PLAYOFFS', phase: LeaguePhase.POSTSEASON,
});

const PICK_EM_SCORING = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: 'STRAIGHT_UP' } } as const;

function template(id: string, contestType: ContestType, coverageMode: TemplateCoverageMode, slots: ContestTemplateSlot[], overrides: Partial<ContestConfigTemplate> = {}): ContestConfigTemplate {
  return withTypeDefinition({
    id,
    createdAt: NOW,
    updatedAt: NOW,
    sportLeagueId: LEAGUE,
    coverageMode,
    slots,
    contestType,
    templateKey: id,
    name: id,
    description: '',
    sortOrder: 0,
    isDefault: true,
    active: true,
    rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
    maxEntriesPerSquad: 1,
    scoring: PICK_EM_SCORING,
    tiebreaker: null,
    ...overrides,
  });
}

function seasonSlot(slotDefinition: ContestTemplateSlot, sportEventId: string | null, overrides: Partial<OfferableSeasonSlot['slot']> = {}): OfferableSeasonSlot {
  return {
    slot: {
      id: `slot-${slotDefinition.id}`,
      slotDefinitionId: slotDefinition.id,
      key: slotDefinition.key,
      slotKind: slotDefinition.slotKind,
      weekNumber: slotDefinition.weekNumber,
      name: slotDefinition.name,
      startsAt: null, startsAtPrecision: null,
      endsAt: null, endsAtPrecision: null,
      status: SeasonSlotStatus.SCHEDULED,
      statusSetAt: null,
      seriesFormat: SeriesFormat.SINGLE_GAME,
      seriesGames: 1,
      pairing: SlotPairing.FIXED,
      isTestData: false,
      label: null,
      window: null,
      ...overrides,
      // Locked at its start unless the test says otherwise, as a profile with no lead places it.
      locksAt: overrides.locksAt !== undefined ? overrides.locksAt : overrides.startsAt ?? null,
    },
    sportLeagueId: LEAGUE,
    sportLeagueSeasonId: SEASON,
    seasonCompetitionId: `season-${slotDefinition.sportLeagueCompetitionId}`,
    sportEventId,
  };
}

/** A released event with its field loaded, starting `daysAhead` days from now. */
function event(id: string, daysAhead: number, overrides: Partial<OfferableEvent> = {}): OfferableEvent {
  return {
    id,
    status: SportEventStatus.SCHEDULED,
    startDate: new Date(NOW.getTime() + daysAhead * 86_400_000),
    participantCount: 32,
    playsMatches: true,
    ...overrides,
  };
}

const eventsOf = (...events: OfferableEvent[]) => new Map(events.map((each) => [each.id, each]));
describe('eventLevelOfferingsOf', () => {
  it('offers a one-slot template once per listed slot not finished, each covering that slot alone, soonest first', () => {
    const pickEm = template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2, WEEK_3]);
    const offerings = eventLevelOfferingsOf([pickEm], [
      seasonSlot(WEEK_1, 'event-1', { status: SeasonSlotStatus.COMPLETED }),
      seasonSlot(WEEK_3, 'event-3', { startsAt: new Date('2026-12-15T18:00:00.000Z'), endsAt: new Date('2026-12-16T03:00:00.000Z') }),
      seasonSlot(WEEK_2, 'event-2', { startsAt: new Date('2026-12-08T18:00:00.000Z'), endsAt: new Date('2026-12-09T03:00:00.000Z') }),
    ], eventsOf(event('event-1', -7), event('event-2', 7), event('event-3', 14)), NOW);

    expect(offerings.map((offering) => [offering.sportEventId, offering.seasonSlotIds, offering.label, offering.suggestedName])).toEqual([
      ['event-2', ['slot-week-2'], 'Week 2', 'Week 2 Pick’em'],
      ['event-3', ['slot-week-3'], 'Week 3', 'Week 3 Pick’em'],
    ]);
    expect(offerings[0]).toMatchObject({
      templateId: 'pick-em',
      contestType: ContestType.PICK_EM,
      sportLeagueId: LEAGUE,
      sportLeagueSeasonId: SEASON,
      startingSlotId: 'slot-week-2',
      startsAt: new Date('2026-12-08T18:00:00.000Z'),
      endsAt: new Date('2026-12-09T03:00:00.000Z'),
      opening: ContestOpening.OPEN,
    });
  });

  it('says of each offering\'s games what the slots it covers say, never what the template\'s other slots do (#4623)', () => {
    const quarters = { unit: PeriodUnit.QUARTER, count: 4 };
    const halves = { unit: PeriodUnit.HALF, count: 2 };
    const pickEm = template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [{ ...WEEK_2, canEndTied: true, periods: quarters }, { ...WEEK_3, periods: halves }]);

    const offerings = eventLevelOfferingsOf([pickEm], [seasonSlot(WEEK_2, 'event-2'), seasonSlot(WEEK_3, 'event-3')], eventsOf(event('event-2', 7), event('event-3', 14)), NOW);

    expect(Object.fromEntries(offerings.map((offering) => [offering.sportEventId, offering.games]))).toEqual({
      'event-2': { canEndTied: true, periods: quarters },
      'event-3': { canEndTied: false, periods: halves },
    });
  });

  it('offers a from-slot template from each listed slot whose posted start has not passed, covering the rest of its competition, labelled first week to last', () => {
    const survivor = template('survivor', ContestType.SURVIVOR, TemplateCoverageMode.FROM_SLOT, [WEEK_1, WEEK_2, WEEK_3]);
    const offerings = eventLevelOfferingsOf([survivor], [
      seasonSlot(WEEK_1, 'event-1', { startsAt: new Date(NOW.getTime() - 60_000) }),
      seasonSlot(WEEK_2, 'event-2', { startsAt: new Date(NOW.getTime() + 7 * 86_400_000) }),
      seasonSlot(WEEK_3, 'event-3'),
    ], eventsOf(event('event-1', 0), event('event-2', 7), event('event-3', 14)), NOW);

    expect(offerings.map((offering) => [offering.startingSlotId, offering.seasonSlotIds, offering.label])).toEqual([
      ['slot-week-2', ['slot-week-2', 'slot-week-3'], 'Weeks 2–3'],
      ['slot-week-3', ['slot-week-3'], 'Week 3'],
    ]);
  });

  it('still offers a from-slot template from a slot the feed already calls in progress while its posted start is ahead, and not from one the feed still calls scheduled once its posted start has passed', () => {
    const survivor = template('survivor', ContestType.SURVIVOR, TemplateCoverageMode.FROM_SLOT, [WEEK_1, WEEK_2]);
    const offerings = eventLevelOfferingsOf([survivor], [
      seasonSlot(WEEK_1, 'event-1', { status: SeasonSlotStatus.SCHEDULED, startsAt: new Date(NOW.getTime() - 1) }),
      seasonSlot(WEEK_2, 'event-2', { status: SeasonSlotStatus.IN_PROGRESS, startsAt: new Date(NOW.getTime() + 86_400_000) }),
    ], eventsOf(event('event-1', 0), event('event-2', 1)), NOW);

    expect(offerings.map((offering) => offering.startingSlotId)).toEqual(['slot-week-2']);
  });

  it('offers a whole-Season template once, from the Season\'s first listed slot, covering every listed slot across its competitions, one no event holds yet included', () => {
    const sweepstake = template('sweepstake', ContestType.RANDOM_DRAW, TemplateCoverageMode.SEASON, [WEEK_1, WEEK_2, SUPER_BOWL]);
    const offerings = eventLevelOfferingsOf([sweepstake], [
      seasonSlot(SUPER_BOWL, null),
      seasonSlot(WEEK_2, 'event-2', { startsAt: new Date(NOW.getTime() + 8 * 86_400_000) }),
      seasonSlot(WEEK_1, 'event-1', { startsAt: new Date(NOW.getTime() + 86_400_000) }),
    ], eventsOf(event('event-1', 1), event('event-2', 8)), NOW);

    expect(offerings.map((offering) => [offering.sportEventId, offering.startingSlotId, offering.seasonSlotIds, offering.label])).toEqual([
      ['event-1', 'slot-week-1', ['slot-week-1', 'slot-week-2', 'slot-super-bowl'], 'Week 1 to Super Bowl'],
    ]);
  });

  it('offers no whole-Season template once the Season\'s first listed slot has locked, as no entry may be dealt a team after its first game', () => {
    const sweepstake = template('sweepstake', ContestType.RANDOM_DRAW, TemplateCoverageMode.SEASON, [WEEK_1, WEEK_2, SUPER_BOWL]);
    const offerings = eventLevelOfferingsOf([sweepstake], [
      seasonSlot(WEEK_1, 'event-1', { startsAt: new Date(NOW.getTime() - 60_000), status: SeasonSlotStatus.IN_PROGRESS }),
      seasonSlot(WEEK_2, 'event-2', { startsAt: new Date(NOW.getTime() + 7 * 86_400_000) }),
      seasonSlot(SUPER_BOWL, 'event-3'),
    ], eventsOf(event('event-1', 0), event('event-2', 7), event('event-3', 60)), NOW);

    expect(offerings).toEqual([]);
  });

  it('offers an all-listed template once per event, covering every listed slot of it', () => {
    const tiered = template('tiered', ContestType.TIERED, TemplateCoverageMode.ALL_LISTED, [WEEK_1, WEEK_2]);
    const offerings = eventLevelOfferingsOf([tiered], [seasonSlot(WEEK_1, 'event-1'), seasonSlot(WEEK_2, 'event-1')], eventsOf(event('event-1', 5)), NOW);

    expect(offerings.map((offering) => [offering.sportEventId, offering.seasonSlotIds, offering.label])).toEqual([
      ['event-1', ['slot-week-1', 'slot-week-2'], 'Weeks 1–2'],
    ]);
  });

  it('names a slot by the league\'s name for it, and suggests the contest name from it and the contest type', () => {
    const bracket = template('bracket', ContestType.BRACKET, TemplateCoverageMode.ONE_SLOT, [SUPER_BOWL]);
    const [offering] = eventLevelOfferingsOf([bracket], [seasonSlot(SUPER_BOWL, 'event-sb')], eventsOf(event('event-sb', 10)), NOW);

    expect([offering.label, offering.suggestedName]).toEqual(['Super Bowl', 'Super Bowl Bracket']);
  });

  it('says an offering on an event not released yet is not open yet, and leaves out one whose slot has started', () => {
    const pickEm = template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]);
    const offerings = eventLevelOfferingsOf([pickEm], [seasonSlot(WEEK_1, 'event-1', { status: SeasonSlotStatus.IN_PROGRESS, startsAt: new Date(NOW.getTime() - 86_400_000) }), seasonSlot(WEEK_2, 'event-2')], eventsOf(
      event('event-1', -1, { status: SportEventStatus.IN_PROGRESS }),
      event('event-2', 7, { status: SportEventStatus.DRAFT }),
    ), NOW);

    expect(offerings.map((offering) => [offering.sportEventId, offering.opening, offering.openingReason])).toEqual([
      ['event-2', ContestOpening.NOT_YET, ContestOpeningReason.EVENT_NOT_RELEASED],
    ]);
  });

  it('offers a contest on a later slot of an event already under way, judged by that slot, not by the event (#2639)', () => {
    const pickEm = template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]);
    const offerings = eventLevelOfferingsOf([pickEm], [
      seasonSlot(WEEK_1, 'event-1', { status: SeasonSlotStatus.IN_PROGRESS, startsAt: new Date(NOW.getTime() - 86_400_000) }),
      seasonSlot(WEEK_2, 'event-1', { startsAt: new Date(NOW.getTime() + 86_400_000) }),
    ], eventsOf(event('event-1', -1, { status: SportEventStatus.IN_PROGRESS })), NOW);

    expect(offerings.map((offering) => [offering.startingSlotId, offering.opening])).toEqual([[`slot-${WEEK_2.id}`, ContestOpening.OPEN]]);
  });

  it('offers nothing of an inactive template, of a slot no event holds yet, or of another league\'s slot', () => {
    const inactive = template('inactive', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1], { active: false });
    const active = template('active', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]);
    const otherLeagues = { ...seasonSlot(WEEK_1, 'event-1'), sportLeagueId: 'league-other' };

    expect(eventLevelOfferingsOf([inactive, active], [otherLeagues, seasonSlot(WEEK_2, null)], eventsOf(event('event-1', 3)), NOW)).toEqual([]);
  });

  it('keeps the templates\' own order between offerings that start together, and puts undated ones last', () => {
    const first = template('first', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]);
    const second = template('second', ContestType.SURVIVOR, TemplateCoverageMode.ONE_SLOT, [WEEK_1]);
    const offerings = eventLevelOfferingsOf([first, second], [
      seasonSlot(WEEK_1, 'event-1', { startsAt: new Date('2026-12-08T18:00:00.000Z') }),
      seasonSlot(WEEK_2, 'event-2'),
    ], eventsOf(event('event-1', 7), event('event-2', 14)), NOW);

    expect(offerings.map((offering) => [offering.templateId, offering.sportEventId])).toEqual([
      ['first', 'event-1'],
      ['second', 'event-1'],
      ['first', 'event-2'],
    ]);
  });
  it('lists one template\'s offerings on slots that start together in their play order, however the slots were read (#3600)', () => {
    // A playoff event's test slots all start at the event's start, so only play order tells them apart.
    const playoffs = { sportLeagueCompetitionId: 'playoffs', competitionCode: 'PLAYOFFS', phase: LeaguePhase.POSTSEASON };
    const divisional = definition('divisional', { ...playoffs, name: 'Divisional', slotKind: SlotKind.QUARTERFINAL });
    const conference = definition('conference', { ...playoffs, name: 'Conference Championships', slotKind: SlotKind.SEMIFINAL });
    const final = definition('final', { ...playoffs, name: 'Super Bowl', slotKind: SlotKind.FINAL });
    const survivor = template('survivor', ContestType.SURVIVOR, TemplateCoverageMode.FROM_SLOT, [divisional, conference, final]);
    const startsAt = new Date('2026-12-08T12:00:00.000Z');
    const locksAt = new Date('2026-12-09T21:25:00.000Z');

    const offerings = eventLevelOfferingsOf([survivor], [
      seasonSlot(final, 'event-1', { startsAt, locksAt }),
      seasonSlot(divisional, 'event-1', { startsAt, locksAt }),
      seasonSlot(conference, 'event-1', { startsAt, locksAt }),
    ], eventsOf(event('event-1', 7)), NOW);

    expect(offerings.map((offering) => offering.label)).toEqual(['Divisional to Super Bowl', 'Conference Championships to Super Bowl', 'Super Bowl']);
  });
});

describe('offeringEventsOf', () => {
  const DIVISIONAL = definition('divisional', {
    name: 'Divisional round', slotKind: SlotKind.QUARTERFINAL, sportLeagueCompetitionId: 'playoffs', competitionCode: 'PLAYOFFS', phase: LeaguePhase.POSTSEASON,
  });

  it('names each event once, in the offerings\' order, with its next slot still to start', () => {
    const squares = template('squares', ContestType.SQUARES, TemplateCoverageMode.ONE_SLOT, [DIVISIONAL, SUPER_BOWL]);
    const slots = [
      seasonSlot(DIVISIONAL, 'event-po', { status: SeasonSlotStatus.IN_PROGRESS, startsAt: new Date('2026-11-30T18:00:00.000Z') }),
      seasonSlot(SUPER_BOWL, 'event-po', { startsAt: new Date('2026-12-10T23:30:00.000Z') }),
    ];
    const underWay = event('event-po', -1, { status: SportEventStatus.IN_PROGRESS });
    const offerings = eventLevelOfferingsOf([squares], slots, eventsOf(underWay), NOW);

    expect(offerings).toHaveLength(2);
    expect(offeringEventsOf(offerings, new Map([['event-po', slots.map((row) => row.slot)]]), new Map([['event-po', { ...underWay, championshipYear: 2026 }]]), NOW)).toEqual([
      { sportEventId: 'event-po', championshipYear: 2026, nextSlotName: 'Super Bowl', nextSlotLocksAt: new Date('2026-12-10T23:30:00.000Z') },
    ]);
  });

  it('names no next slot once every slot of the event has started', () => {
    const bracket = template('bracket', ContestType.BRACKET, TemplateCoverageMode.ONE_SLOT, [SUPER_BOWL]);
    const slot = seasonSlot(SUPER_BOWL, 'event-sb', { status: SeasonSlotStatus.IN_PROGRESS, startsAt: new Date('2026-11-30T23:30:00.000Z') });
    const underWay = event('event-sb', -1, { status: SportEventStatus.IN_PROGRESS });
    const offerings = eventLevelOfferingsOf([withTypeDefinition({ ...bracket, contestType: ContestType.SQUARES })], [slot], eventsOf(underWay), NOW);

    expect(offeringEventsOf(offerings, new Map([['event-sb', [slot.slot]]]), new Map([['event-sb', { ...underWay, championshipYear: 2026 }]]), NOW)).toEqual([
      { sportEventId: 'event-sb', championshipYear: 2026, nextSlotName: null, nextSlotLocksAt: null },
    ]);
  });
});

describe('an offering\'s label', () => {
  const labelOf = (slotDefinitions: ContestTemplateSlot[], seasonSlots: OfferableSeasonSlot[]) => {
    const tiered = template('tiered', ContestType.TIERED, TemplateCoverageMode.ALL_LISTED, slotDefinitions);
    return eventLevelOfferingsOf([tiered], seasonSlots, eventsOf(event('event-1', 5)), NOW).map((offering) => offering.label);
  };

  it('adds a test slot\'s label to its name, so two test slots of one definition read apart', () => {
    expect(labelOf([SUPER_BOWL], [seasonSlot(SUPER_BOWL, 'event-1', { isTestData: true, label: 'QA 2' })])).toEqual(['Super Bowl (QA 2)']);
  });

  it('names a run of named slots first to last', () => {
    const conference = definition('conference', {
      name: 'Conference Championship', slotKind: SlotKind.SEMIFINAL, sportLeagueCompetitionId: 'playoffs', competitionCode: 'PLAYOFFS', phase: LeaguePhase.POSTSEASON,
    });
    expect(labelOf([conference, SUPER_BOWL], [seasonSlot(conference, 'event-1'), seasonSlot(SUPER_BOWL, 'event-1')])).toEqual(['Conference Championship to Super Bowl']);
  });
});

describe('what Set up can make a contest of on an event, by contest type (#4569)', () => {
  const template = (id: string) => ({ id, templateKey: `${id}-key`, name: `Name ${id}`, description: `About ${id}` });
  const TEMPLATES = [template('tiered-a'), template('tiered-b'), template('draw')];
  const DEFINITIONS = [{ code: ContestType.TIERED }, { code: ContestType.RANDOM_DRAW }, { code: ContestType.BRACKET }];
  const start = (templateId: string, slot: string, overrides: Parameters<typeof buildContestOffering>[0] = {}) => buildContestOffering({ templateId, startingSlotId: slot, isDefault: false, ...overrides });
  const waiting = (reason: ContestOpeningReason) => ({ opening: ContestOpening.NOT_YET, openingReason: reason });
  const draw = { contestType: ContestType.RANDOM_DRAW };
  const typesOf = (...offerings: ReturnType<typeof start>[]) => setUpContestTypesOf(offerings, TEMPLATES, DEFINITIONS);

  it('lists the offered types in their definitions\' order, and leaves out a type the event does not offer', () => {
    expect(typesOf(start('draw', 's1', draw), start('tiered-a', 's1')).map((type) => type.contestType)).toEqual([ContestType.TIERED, ContestType.RANDOM_DRAW]);
  });

  it('gives a type its presets in the templates\' order, each named as its template is, with its starts as the offerings order them and the default marked', () => {
    const [tiered] = typesOf(start('tiered-b', 's1', { isDefault: true }), start('tiered-a', 's1'), start('tiered-b', 's2'));

    expect(tiered.setUpRefusal).toBeNull();
    expect(tiered.presets.map((preset) => ({ ...preset, starts: preset.starts.map((each) => each.startingSlotId) }))).toEqual([
      { templateId: 'tiered-a', templateKey: 'tiered-a-key', name: 'Name tiered-a', description: 'About tiered-a', isDefault: false, starts: ['s1'] },
      { templateId: 'tiered-b', templateKey: 'tiered-b-key', name: 'Name tiered-b', description: 'About tiered-b', isDefault: true, starts: ['s1', 's2'] },
    ]);
  });

  it('refuses a type none of whose offerings can open yet with what its soonest waits for, and gives it no presets', () => {
    const [tiered] = typesOf(start('tiered-a', 's1', waiting(ContestOpeningReason.FIELD_NOT_LOADED)), start('tiered-b', 's2', waiting(ContestOpeningReason.EVENT_NOT_RELEASED)));

    expect([tiered.setUpRefusal, tiered.presets]).toEqual([ContestOpeningReason.FIELD_NOT_LOADED, []]);
  });

  it('leaves a start that waits out of a type another start can open, and its preset too when that was its only one', () => {
    const [tiered] = typesOf(start('tiered-a', 's1', waiting(ContestOpeningReason.FIELD_NOT_LOADED)), start('tiered-b', 's1', waiting(ContestOpeningReason.FIELD_NOT_LOADED)), start('tiered-b', 's2'));

    expect(tiered.setUpRefusal).toBeNull();
    expect(tiered.presets.map((preset) => [preset.templateId, preset.starts.map((each) => each.startingSlotId)])).toEqual([['tiered-b', ['s2']]]);
  });

  it('names the league\'s contest already running any of the type\'s offerings, of a type that waits too, and none for a type it runs no contest of', () => {
    const types = typesOf(start('tiered-a', 's1'), start('tiered-b', 's1', { existingContestId: 'contest-tiered' }), start('draw', 's1', { ...draw, ...waiting(ContestOpeningReason.FIELD_NOT_LOADED), existingContestId: 'contest-draw' }));
    expect(types.map((type) => type.existingContestId)).toEqual(['contest-tiered', 'contest-draw']);
    expect(typesOf(start('tiered-a', 's1')).map((type) => type.existingContestId)).toEqual([null]);
  });

  it('fails on an offering that waits with no reason, rather than refusing the type without one', () => {
    expect(() => typesOf(start('tiered-a', 's1', { opening: ContestOpening.NOT_YET, openingReason: null }))).toThrow('waits with no reason');
  });
});

/**
 * The pool answer for whole-Season tiered and budget offerings (#3075): valued on every event but
 * the ones named, as `seasonPoolValues` answers it for the reader.
 */
function seasonPoolsOf(unvaluedEventIds: readonly string[]) {
  const asked: Array<readonly SeasonPoolRequest[]> = [];
  return {
    asked,
    seasonPoolValues: async <Request extends SeasonPoolRequest>(requests: readonly Request[]) => {
      asked.push(requests);
      return requests.map((request) => ({
        request,
        valued: !unvaluedEventIds.includes(request.sportEventId),
        unvaluedParticipantIds: unvaluedEventIds.includes(request.sportEventId) ? ['team-unvalued'] : [],
        outsideSeasonParticipantIds: [],
      }));
    },
  };
}

/** The sets offerings pick from, as `SportEventTierService.contestSets` answers them, keeping what was asked. */
function setsOf(setOf: (ask: ContestSetAsk) => ContestSet) {
  const asked: ContestSetAsk[][] = [];
  return {
    asked,
    contestSets: async <Ask extends ContestSetAsk>(asks: readonly Ask[]) => {
      asked.push([...asks]);
      return asks.map((ask) => ({ ask, ...setOf(ask) }));
    },
  };
}

/** An event as the offerings reader's event read answers it: the fixture's own facts, an NFL Season's. */
function stateOf(each: OfferableEvent): ContestCreateSportEventState {
  return {
    ...each, name: `Event ${each.id}`, weekName: null, sport: Sport.FOOTBALL, sportLeagueId: LEAGUE, sportLeagueSeasonId: 'season-2026', championshipYear: 2026,
    slotDefinitionIds: [], participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD,
  };
}

describe('ContestOfferingsReader', () => {
  function reader(seasonSlots: OfferableSeasonSlot[], events: OfferableEvent[], now = () => NOW, options: { templates?: ContestConfigTemplate[]; clutchCardLeagueIds?: readonly string[]; unvaluedEventIds?: readonly string[]; bracketProblem?: string; knockoutProblem?: string; games?: { games: number; withoutSpread?: number }; emptySeatSlotId?: string; unpriced?: boolean; setOf?: (ask: ContestSetAsk) => ContestSet } = {}) {
    const pickEm = template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]);
    const templates = options.templates ?? [pickEm];
    // The events' matches as their shape: week 1's one game, both its teams known.
    const shapes: SportEventRoundMatchStructure[] = [legacyMatch({ id: 'match-week-1', sportEventId: 'event-1', slot: roundSlot(SlotKind.WEEK, { seasonSlotId: 'slot-week-1' }), homeSportEventParticipantId: 'team-kc', awaySportEventParticipantId: 'team-buf' })].map(({ games: _games, ...match }) => match);
    const deps = {
      templates: {
        findActiveSetupsOfLeagues: jest.fn(async (_sportLeagueIds: readonly string[]) => templates),
        findDefaultSetupsListing: jest.fn(async (ids: readonly string[]) => templates.filter((each) => each.isDefault && each.slots.some((slot) => ids.includes(slot.id)))),
      },
      seasons: {
        findCurrentSeasonSlots: jest.fn(async (_slotDefinitionIds: readonly string[]) => seasonSlots),
        findDefaultListedSlotsStartingBetween: jest.fn(async (after: Date, by: Date) => seasonSlots.filter((row) => row.slot.startsAt !== null && row.slot.startsAt > after && row.slot.startsAt <= by
          && templates.some((each) => each.active && each.isDefault && each.slots.some((slot) => slot.id === row.slot.slotDefinitionId)))),
        findDefaultListedSlotsOfSportLeaguesStartingBetween: jest.fn(async (sportLeagueIds: readonly string[], after: Date, by: Date) => (sportLeagueIds.includes(LEAGUE) ? seasonSlots : []).filter((row) => row.slot.startsAt !== null && row.slot.startsAt > after && row.slot.startsAt <= by
          && templates.some((each) => each.active && each.isDefault && each.slots.some((slot) => slot.id === row.slot.slotDefinitionId)))),
      },
      slots: {
        findDefinitionIdsOfSlots: jest.fn(async (ids: readonly string[]) => [...new Set(seasonSlots.filter((row) => ids.includes(row.slot.id)).map((row) => row.slot.slotDefinitionId))]),
        // Every week slot in the fake is listed by an active setup: each competition's lowest-numbered one is its first.
        findFirstSetUpWeekSlotIds: jest.fn(async (competitionIds: readonly string[]) => competitionIds.flatMap((competitionId) => {
          const weeks = seasonSlots.filter((row) => row.slot.slotKind === SlotKind.WEEK && row.seasonCompetitionId === competitionId)
            .sort((left, right) => (left.slot.weekNumber ?? 0) - (right.slot.weekNumber ?? 0));
          return weeks.slice(0, 1).map((row) => row.slot.id);
        })),
      },
      sportEvents: {
        findByIds: jest.fn(async (_sportEventIds: readonly string[]) => events.map(stateOf)),
        findSlots: jest.fn(async (_sportEventIds: readonly string[]) => new Map(events.map((each) => [each.id, seasonSlots.filter((row) => row.sportEventId === each.id).map((row) => row.slot)]))),
        findEventShapes: jest.fn(async (_sportEventIds: readonly string[]) => shapes),
        // Every event asked about has the same bracket and knockout answers: none, unless the test gives one.
        findBracketProblems: jest.fn(async (ids: readonly string[], _shapes?: readonly SportEventRoundMatchStructure[]) => new Map(ids.map((id) => [id, options.bracketProblem ?? null]))),
        findKnockoutProblems: jest.fn(async (ids: readonly string[], _shapes?: readonly SportEventRoundMatchStructure[]) => new Map(ids.map((id) => [id, options.knockoutProblem ?? null]))),
        // Every set asked about is priced, unless the test says otherwise.
        areSetsPriced: jest.fn(async (asks: readonly unknown[]) => asks.map(() => options.unpriced !== true)),
        // Every event asked about has games with their spreads, unless the test says otherwise.
        countEventGames: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, gamesOnEverySlot(options.games ?? { games: 1 })]))),
      },
      eventGames: { eventShapes: jest.fn(async (_sportEventIds: readonly string[]) => shapes) },
      // The two teams of week 1's game, and no bracket seat unless the test leaves one empty.
      participants: new OfferingParticipantsReader({
        games: { slotParticipants: jest.fn(async (_season: string, ids: readonly string[]) => ids.filter((id) => id === 'slot-week-1').flatMap((seasonSlotId) => ['team-buf', 'team-kc'].map((participantId) => ({ seasonSlotId, participantId })))) },
        seats: { findSlotSeats: async () => (options.emptySeatSlotId === undefined ? [] : [{ seatId: 'seat-1', slotId: options.emptySeatSlotId, seedGroupId: null, seed: 1, matchNumber: null, startingSideNumber: null, participantId: null, teamSetAt: null }]) },
        participants: { findNamesInOrder: async () => [] },
        field: { findFieldTeams: async () => null },
      }),
      clutchCardOffering: { findOfferingLeagueIds: jest.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => options.clutchCardLeagueIds?.includes(id) ?? true))) },
      seasonPools: seasonPoolsOf(options.unvaluedEventIds ?? []),
      sets: setsOf(options.setOf ?? (() => ({ tierSizes: [2, 2], isPriced: true }))),
      now,
    };
    const offerings = new ContestOfferingsReader(deps);
    /** The offerings Set up shows on one of the events, as of the test's clock. */
    const onEvent = (sportEventId = 'event-1') => offerings.ofEvent(stateOf(expectDefined(events.find((each) => each.id === sportEventId))), NOW);
    return { deps, shapes, offerings, onEvent, notices: new NoticeOfferingsReader(deps) };
  }

  it('reads the event\'s league\'s templates, their current Season slots, the event\'s slots and its matches\' shape once each, and offers each template on the event\'s slots as of the time it is given', async () => {
    const { deps, onEvent } = reader(
      [seasonSlot(WEEK_1, 'event-1', { startsAt: new Date(NOW.getTime() + 86_400_000) }), seasonSlot(WEEK_2, 'event-2')],
      [event('event-1', 1), event('event-2', 8)],
      () => new Date('2000-01-01T00:00:00.000Z'),
    );

    const read = await onEvent();

    expect(deps.templates.findActiveSetupsOfLeagues).toHaveBeenCalledWith([LEAGUE]);
    expect(deps.seasons.findCurrentSeasonSlots).toHaveBeenCalledWith(['week-1', 'week-2']);
    expect(deps.sportEvents.findSlots).toHaveBeenCalledTimes(1);
    expect(deps.sportEvents.findEventShapes).toHaveBeenCalledWith(['event-1']);
    expect(deps.sportEvents.findEventShapes).toHaveBeenCalledTimes(1);
    expect(read.offerings.map((offering) => [offering.startingSlotId, offering.participantCount])).toEqual([
      ['slot-week-1', 2],
    ]);
    expect(read.events.map((each) => each.sportEventId)).toEqual(['event-1']);
    expect(read.templates.map((each) => each.id)).toEqual(['pick-em']);
    expect(read.seasonSlots).toHaveLength(2);
  });

  it.each([
    ['gives no count while a later slot of the event waits for a bye', 'event-1', null],
    ['counts the event\'s teams though a later slot, of another event, still has an empty seat', 'event-2', 2],
  ])('%s', async (_case, laterEventId, participantCount) => {
    const fromWeekOne = template('from-week-1', ContestType.TIERED, TemplateCoverageMode.FROM_SLOT, [WEEK_1, WEEK_2]);
    const { onEvent } = reader(
      [seasonSlot(WEEK_1, 'event-1', { startsAt: new Date(NOW.getTime() + 86_400_000) }), seasonSlot(WEEK_2, laterEventId, { startsAt: new Date(NOW.getTime() + 8 * 86_400_000) })],
      [event('event-1', 1), event('event-2', 8)],
      () => NOW,
      { templates: [fromWeekOne], emptySeatSlotId: 'slot-week-2' },
    );

    const { offerings } = await onEvent();

    expect(offerings.find((offering) => offering.startingSlotId === 'slot-week-1')).toMatchObject({ seasonSlotIds: ['slot-week-1', 'slot-week-2'], participantCount });
  });

  it('offers no Clutch Card template on a sport league that cannot score or tier players, and asks only about the leagues of player-pick templates (#2030)', async () => {
    const pickEm = template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]);
    const clutch = template('clutch', ContestType.CLUTCH_CARD, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]);
    const { deps, onEvent } = reader([seasonSlot(WEEK_1, 'event-1')], [event('event-1', 1)], () => NOW, { templates: [pickEm, clutch], clutchCardLeagueIds: [] });

    const read = await onEvent();

    expect(deps.clutchCardOffering.findOfferingLeagueIds).toHaveBeenCalledWith([LEAGUE]);
    expect(read.templates.map((each) => each.id)).toEqual(['pick-em']);
    expect(new Set(read.offerings.map((offering) => offering.templateId))).toEqual(new Set(['pick-em']));
  });

  it('offers a whole-Season tiered or budget template only on an event whose first covered slot values every Season team, asking once for all of them and not for other templates (#3075)', async () => {
    const pickEm = template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]);
    const tiered = template('tiered-season', ContestType.TIERED, TemplateCoverageMode.SEASON, [WEEK_1, WEEK_2]);
    const budget = template('budget-season', ContestType.BUDGET_PICK, TemplateCoverageMode.SEASON, [WEEK_1, WEEK_2]);
    const valued = reader([seasonSlot(WEEK_1, 'event-1'), seasonSlot(WEEK_2, 'event-2')], [event('event-1', 1), event('event-2', 8)], () => NOW, { templates: [pickEm, tiered, budget] });
    const unvalued = reader([seasonSlot(WEEK_1, 'event-1'), seasonSlot(WEEK_2, 'event-2')], [event('event-1', 1), event('event-2', 8)], () => NOW, { templates: [pickEm, tiered, budget], unvaluedEventIds: ['event-1'] });

    const offered = await valued.onEvent();
    const refused = await unvalued.onEvent();

    expect(new Set(offered.offerings.map((offering) => offering.templateId))).toEqual(new Set(['pick-em', 'tiered-season', 'budget-season']));
    expect(new Set(refused.offerings.map((offering) => offering.templateId))).toEqual(new Set(['pick-em']));
    expect(valued.deps.seasonPools.asked).toHaveLength(1);
    expect(valued.deps.seasonPools.asked[0]?.map((request) => [request.sportEventId, request.coveredSlotDefinitionIds, request.typeDefinition.picksBy])).toEqual(
      expect.arrayContaining([['event-1', ['week-1', 'week-2'], LineupValue.TIER], ['event-1', ['week-1', 'week-2'], LineupValue.PRICE]]),
    );
  });

  it('keeps an open budget offering waiting for its prices, asking by the slot it covers and not the other its template lists, as Create contest asks (#4416), and leaves the tiered one open', async () => {
    const templates = [
      template('budget', ContestType.BUDGET_PICK, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]),
      template('tiered', ContestType.TIERED, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]),
    ];
    const openingsOf = async (unpriced: boolean) => {
      const { deps, onEvent } = reader([seasonSlot(WEEK_1, 'event-1')], [event('event-1', 1)], () => NOW, { templates, unpriced });
      return { deps, openings: (await onEvent()).offerings.map((offering) => [offering.templateId, offering.opening, offering.openingReason]) };
    };

    const waiting = await openingsOf(true);
    expect(waiting.openings).toEqual([['budget', 'NOT_YET', 'FIELD_NOT_PRICED'], ['tiered', 'OPEN', null]]);
    expect(waiting.deps.sportEvents.areSetsPriced.mock.calls).toEqual([[[{ sportEventId: 'event-1', coveredSlotDefinitionIds: ['week-1'] }]]]);
    expect((await openingsOf(false)).openings).toEqual([['budget', 'OPEN', null], ['tiered', 'OPEN', null]]);
  });

  it('asks nothing about prices when no open offering is a budget one', async () => {
    const templates = [template('tiered', ContestType.TIERED, TemplateCoverageMode.ONE_SLOT, [WEEK_1])];
    const { deps, onEvent } = reader([seasonSlot(WEEK_1, 'event-1')], [event('event-1', 1)], () => NOW, { templates });
    await onEvent();
    expect(deps.sportEvents.areSetsPriced).not.toHaveBeenCalled();
  });

  it('gives each tiered offering the tiers of the slots it covers and the picks per tier they allow, reading every set once with the event\'s own beside them, and no tiers to a type that does not pick by tier', async () => {
    const templates = [
      template('tiered', ContestType.TIERED, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]),
      template('budget', ContestType.BUDGET_PICK, TemplateCoverageMode.ONE_SLOT, [WEEK_1]),
    ];
    const { deps, onEvent } = reader([seasonSlot(WEEK_1, 'event-1'), seasonSlot(WEEK_2, 'event-1')], [event('event-1', 1)], () => NOW, {
      templates, setOf: (ask) => ({ tierSizes: ask.coveredSlotDefinitionIds.includes('week-2') ? [3, 1] : [4, 2, 2], isPriced: true }),
    });

    const offered = (await onEvent()).offerings;

    const week1 = { tierCount: 3, tieredRosterChoices: tieredRosterChoices([4, 2, 2]) };
    expect(offered.map((offering) => [offering.templateId, offering.startingSlotId, offering.tierSet])).toEqual(expect.arrayContaining([
      ['tiered', 'slot-week-1', week1],
      ['tiered', 'slot-week-2', { tierCount: 2, tieredRosterChoices: tieredRosterChoices([3, 1]) }],
      ['budget', 'slot-week-1', null],
    ]));
    expect(week1.tieredRosterChoices.map((choice) => choice.picksPerTier)).toEqual([1, 2]);
    expect(deps.sets.asked).toHaveLength(1);
    expect(deps.sets.asked[0]?.map((ask) => ask.coveredSlotDefinitionIds)).toEqual([['week-1'], ['week-2'], []]);
  });

  it('asks for no set when no offering picks from one', async () => {
    const { deps, onEvent } = reader([seasonSlot(WEEK_1, 'event-1')], [event('event-1', 1)]);
    const [pickEm] = (await onEvent()).offerings;
    expect(deps.sets.asked).toEqual([[]]);
    expect([pickEm.tierSet, pickEm.previewRefusal, pickEm.needsGame]).toEqual([null, null, false]);
  });

  it('marks one open offering of each contest type as its default: its default template\'s at the soonest start, its first template\'s that can open when that one cannot, and none for a type nothing opens of', async () => {
    const mainTiered = template('main-tiered', ContestType.TIERED, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2], { isDefault: true });
    const templates = [
      template('other-tiered', ContestType.TIERED, TemplateCoverageMode.ONE_SLOT, [WEEK_1], { isDefault: false }), mainTiered,
      template('budget', ContestType.BUDGET_PICK, TemplateCoverageMode.ONE_SLOT, [WEEK_1]),
    ];
    const starts = [seasonSlot(WEEK_2, 'event-1', { startsAt: new Date(NOW.getTime() + 8 * 86_400_000) }), seasonSlot(WEEK_1, 'event-1', { startsAt: new Date(NOW.getTime() + 86_400_000) })];
    const defaultsOf = async (offered: ContestConfigTemplate[], sportEvent = event('event-1', 1)) => {
      const { onEvent } = reader(starts, [sportEvent], () => NOW, { templates: offered, unpriced: true });
      return (await onEvent()).offerings.filter((offering) => offering.isDefault).map((offering) => [offering.templateId, offering.startingSlotId]);
    };

    expect(await defaultsOf(templates)).toEqual([['main-tiered', 'slot-week-1']]);
    expect(await defaultsOf(templates.filter((each) => each !== mainTiered))).toEqual([['other-tiered', 'slot-week-1']]);
    expect(await defaultsOf(templates, { ...event('event-1', 1), participantCount: 0 })).toEqual([]);
  });

  it('asks nothing about Season pools when no offering is a whole-Season tiered or budget one (#3075)', async () => {
    const { deps, onEvent } = reader([seasonSlot(WEEK_1, 'event-1')], [event('event-1', 1)]);

    await onEvent();

    expect(deps.seasonPools.asked).toEqual([]);
  });

  describe('asked of its events as Create contest asks them', () => {
    const PLAYOFFS = definition('playoffs', { slotKind: SlotKind.FINAL, sportLeagueCompetitionId: 'playoffs', competitionCode: 'PLAYOFFS', phase: LeaguePhase.POSTSEASON });
    const KNOCKOUT_SCORING = knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 });
    const bracket = template('bracket', ContestType.BRACKET, TemplateCoverageMode.ALL_LISTED, [PLAYOFFS], { scoring: KNOCKOUT_SCORING });
    const sweep = template('sweep', ContestType.RANDOM_DRAW, TemplateCoverageMode.ALL_LISTED, [PLAYOFFS], { scoring: KNOCKOUT_SCORING });
    const survivor = template('survivor', ContestType.SURVIVOR, TemplateCoverageMode.ALL_LISTED, [PLAYOFFS], { scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null } });
    const templates = [bracket, sweep, survivor];
    const slots = [seasonSlot(PLAYOFFS, 'event-1')];

    it('keeps an open bracket waiting, not open, on an event whose games do not fill in as a bracket, so it never offers a bracket Create contest refuses, and leaves the other setups open', async () => {
      const { deps, shapes, onEvent } = reader(slots, [event('event-1', 3)], () => NOW, { templates, bracketProblem: 'its final has 0 games, not one' });

      const read = await onEvent();

      expect(read.offerings.map((offering) => [offering.templateId, offering.opening, offering.openingReason])).toEqual([
        ['bracket', ContestOpening.NOT_YET, ContestOpeningReason.BRACKET_NOT_SET],
        ['sweep', ContestOpening.OPEN, null],
        ['survivor', ContestOpening.OPEN, null],
      ]);
      // One check of every open bracket's event, and one knockout check of the knockout-scored setups' events, each
      // answered from the one read of the events' matches (#3953).
      expect(deps.sportEvents.findBracketProblems).toHaveBeenCalledWith(['event-1'], shapes);
      expect(deps.sportEvents.findKnockoutProblems).toHaveBeenCalledWith(['event-1'], shapes);
      expect(deps.sportEvents.findEventShapes).toHaveBeenCalledTimes(1);
    });

    it('offers a bracket open on an event whose games fill in as one', async () => {
      const { onEvent } = reader(slots, [event('event-1', 3)], () => NOW, { templates });

      const read = await onEvent();

      expect(read.offerings.find((offering) => offering.templateId === 'bracket')?.opening).toBe(ContestOpening.OPEN);
    });

    it('leaves out a setup scored by knockout rounds on an event that plays no knockout round, which Create contest never takes there, and keeps the bracket, which asks for its bracket instead', async () => {
      const { onEvent } = reader(slots, [event('event-1', 3)], () => NOW, { templates, knockoutProblem: 'it plays no knockout round' });

      const read = await onEvent();

      expect(read.offerings.map((offering) => offering.templateId)).toEqual(['bracket', 'survivor']);
      expect(read.events.map((each) => each.sportEventId)).toEqual(['event-1']);
    });

    describe('a survivor or pick\'em, which Create contest takes only on an event with games to pick', () => {
      const weekly = template('survivor-weekly', ContestType.SURVIVOR, TemplateCoverageMode.ONE_SLOT, [WEEK_1], { scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null } });
      const straightUp = template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1]);
      const againstTheSpread = template('pick-em-ats', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1], { scoring: PICK_EM_ATS_SCORING });
      const week = [seasonSlot(WEEK_1, 'event-1')];
      const shown = (read: { offerings: ContestOffering[] }) => read.offerings.map((offering) => [offering.templateId, offering.opening, offering.openingReason]);

      it('keeps both waiting, not open, on a released event with its field and no games stated yet', async () => {
        const { onEvent } = reader(week, [event('event-1', 1)], () => NOW, { templates: [weekly, straightUp], games: { games: 0 } });

        expect(shown(await onEvent())).toEqual([
          ['survivor-weekly', ContestOpening.NOT_YET, ContestOpeningReason.GAMES_NOT_SET],
          ['pick-em', ContestOpening.NOT_YET, ContestOpeningReason.GAMES_NOT_SET],
        ]);
      });

      it('opens both once the event\'s games are stated, asking the games of every open one\'s event in one read', async () => {
        const { deps, onEvent } = reader(week, [event('event-1', 1)], () => NOW, { templates: [weekly, straightUp] });

        expect(shown(await onEvent())).toEqual([
          ['survivor-weekly', ContestOpening.OPEN, null],
          ['pick-em', ContestOpening.OPEN, null],
        ]);
        expect(deps.sportEvents.countEventGames).toHaveBeenCalledTimes(1);
        expect(deps.sportEvents.countEventGames).toHaveBeenCalledWith(['event-1']);
      });

      it('keeps a pick\'em against the spread waiting while a game has no spread, and leaves a straight-up one open', async () => {
        const { onEvent } = reader(week, [event('event-1', 1)], () => NOW, { templates: [straightUp, againstTheSpread], games: { games: 3, withoutSpread: 1 } });

        expect(shown(await onEvent())).toEqual([
          ['pick-em', ContestOpening.OPEN, null],
          ['pick-em-ats', ContestOpening.NOT_YET, ContestOpeningReason.SPREADS_NOT_SET],
        ]);
      });

      it('asks no games of one not open yet, which keeps its own wait', async () => {
        const { deps, onEvent } = reader(week, [event('event-1', 1, { status: SportEventStatus.DRAFT })], () => NOW, { templates: [weekly], games: { games: 0 } });

        expect(shown(await onEvent())).toEqual([['survivor-weekly', ContestOpening.NOT_YET, ContestOpeningReason.EVENT_NOT_RELEASED]]);
        expect(deps.sportEvents.countEventGames).not.toHaveBeenCalled();
      });
    });

    it('asks no bracket check of a bracket not open yet, which keeps its own wait, and none at all when no setup needs one', async () => {
      const draft = reader(slots, [event('event-1', 3, { status: SportEventStatus.DRAFT })], () => NOW, { templates: [bracket], bracketProblem: 'its final has 0 games, not one' });
      const read = await draft.onEvent();
      expect(read.offerings.map((offering) => offering.openingReason)).toEqual([ContestOpeningReason.EVENT_NOT_RELEASED]);
      expect(draft.deps.sportEvents.findBracketProblems).not.toHaveBeenCalled();

      const pickEm = reader([seasonSlot(WEEK_1, 'event-1')], [event('event-1', 1)]);
      await pickEm.onEvent();
      expect(pickEm.deps.sportEvents.findBracketProblems).not.toHaveBeenCalled();
      expect(pickEm.deps.sportEvents.findKnockoutProblems).not.toHaveBeenCalled();
    });
  });

  it('offers only the one event it is given, reading no event and only that event\'s slots and games (#3960)', async () => {
    const { deps, offerings } = reader([seasonSlot(WEEK_1, 'event-1'), seasonSlot(WEEK_2, 'event-2')], [event('event-1', 1), event('event-2', 8)]);

    const read = await offerings.ofEvent(stateOf(event('event-2', 8)), NOW);

    expect(read.offerings.map((offering) => offering.sportEventId)).toEqual(['event-2']);
    expect(deps.templates.findActiveSetupsOfLeagues).toHaveBeenCalledWith([LEAGUE]);
    expect(deps.sportEvents.findByIds).not.toHaveBeenCalled();
    expect(deps.sportEvents.findSlots).toHaveBeenCalledWith(['event-2']);
    expect(deps.sportEvents.findEventShapes).toHaveBeenCalledWith(['event-2']);
  });

  it('offers the one template it is given on one Season slot alone, reading no other template and only the games of the offering\'s own event (#3960)', async () => {
    const { deps, offerings } = reader([seasonSlot(WEEK_1, 'event-1'), seasonSlot(WEEK_2, 'event-2')], [event('event-1', 1), event('event-2', 8)]);

    const read = await offerings.ofTemplateAtSlot(template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]), 'slot-week-2', NOW);

    expect(read.offerings.map((offering) => [offering.templateId, offering.startingSlotId])).toEqual([['pick-em', 'slot-week-2']]);
    expect(deps.templates.findActiveSetupsOfLeagues).not.toHaveBeenCalled();
    expect(deps.sportEvents.findSlots).toHaveBeenCalledWith(['event-2']);
    expect(deps.sportEvents.findEventShapes).toHaveBeenCalledWith(['event-2']);
  });

  it('offers nothing for a template on a slot none of its offerings start on or cover', async () => {
    const { offerings } = reader([seasonSlot(WEEK_1, 'event-1')], [event('event-1', 1)]);

    const read = await offerings.ofTemplateAtSlot(template('pick-em', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, [WEEK_1, WEEK_2]), 'slot-elsewhere', NOW);

    expect(read.offerings).toEqual([]);
  });

  it('works out a sport league\'s offerings by the event-level step alone, reading no event\'s slots or games and asking none of the game checks (#3960)', async () => {
    const { deps, offerings } = reader([seasonSlot(WEEK_1, 'event-1')], [event('event-1', 1)]);

    const { offerings: listed, events } = await offerings.readEventLevel(LEAGUE, NOW);

    expect(listed.map((offering) => [offering.sportEventId, offering.opening])).toEqual([['event-1', ContestOpening.OPEN]]);
    expect([...events.keys()]).toEqual(['event-1']);
    expect(deps.templates.findActiveSetupsOfLeagues).toHaveBeenCalledWith([LEAGUE]);
    expect(deps.sportEvents.findSlots).not.toHaveBeenCalled();
    expect(deps.sportEvents.findEventShapes).not.toHaveBeenCalled();
    expect(deps.sportEvents.findBracketProblems).not.toHaveBeenCalled();
    expect(deps.sportEvents.countEventGames).not.toHaveBeenCalled();
  });

  it('reads no event when no listed slot of the sport league has one yet, and lists nothing', async () => {
    const { deps, offerings } = reader([seasonSlot(WEEK_1, null)], []);

    const read = await offerings.readEventLevel(LEAGUE, NOW);

    expect(deps.templates.findActiveSetupsOfLeagues).toHaveBeenCalledWith([LEAGUE]);
    expect(deps.sportEvents.findByIds).not.toHaveBeenCalled();
    expect(read.offerings).toEqual([]);
    expect(read.events.size).toBe(0);
  });

  describe('NoticeOfferingsReader: the commissioner notices\' default setups (#3955)', () => {
    const DAY = 86_400_000;
    const at = (days: number) => new Date(NOW.getTime() + days * DAY);
    const startsBy = at(14);
    const tiered = (id: string, slots: ContestTemplateSlot[], overrides: Partial<ContestConfigTemplate> = {}) => template(id, ContestType.TIERED, TemplateCoverageMode.ONE_SLOT, slots, { isDefault: true, ...overrides });
    const pickEm = (id: string, slots: ContestTemplateSlot[], overrides: Partial<ContestConfigTemplate> = {}) => template(id, ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, slots, { isDefault: true, ...overrides });
    const asOffered = ({ participantCount: _count, isDefault: _isDefault, needsGame: _needsGame, previewRefusal: _refusal, tierSet: _tierSet, ...offering }: SetUpOffering): ContestOffering => offering;

    it('builds only the default templates listing a slot that starts within the window, reads only those starting slots\' events and no event\'s own slots or games, and answers only the templates it built', async () => {
      const soon = tiered('soon', [WEEK_1]);
      const later = tiered('later', [WEEK_3], { contestType: ContestType.SURVIVOR });
      const notDefault = tiered('not-default', [WEEK_1, WEEK_3], { isDefault: false });
      const { deps, notices } = reader(
        [seasonSlot(WEEK_1, 'event-1', { startsAt: at(5) }), seasonSlot(WEEK_3, 'event-3', { startsAt: at(20) })],
        [event('event-1', 5), event('event-3', 20)],
        () => NOW,
        { templates: [soon, later, notDefault] },
      );

      const read = await notices.readStartingBy({ now: NOW, startsBy });

      expect(deps.seasons.findDefaultListedSlotsStartingBetween).toHaveBeenCalledWith(NOW, startsBy);
      expect(deps.templates.findDefaultSetupsListing).toHaveBeenCalledWith(['week-1']);
      expect(deps.templates.findActiveSetupsOfLeagues).not.toHaveBeenCalled();
      expect(deps.sportEvents.findByIds).toHaveBeenCalledWith(['event-1']);
      expect(deps.sportEvents.findSlots).not.toHaveBeenCalled();
      expect(deps.sportEvents.findEventShapes).not.toHaveBeenCalled();
      expect(deps.eventGames.eventShapes).not.toHaveBeenCalled();
      expect(read.offered.map((setup) => [setup.templateId, setup.sportEventId])).toEqual([['soon', 'event-1']]);
      expect(read.templates.map((each) => each.id)).toEqual(['soon']);
    });

    it('asks the database for only the slots of the sport leagues a league favors when read for them', async () => {
      const { deps, notices } = reader([seasonSlot(WEEK_1, 'event-1', { startsAt: at(5) })], [event('event-1', 5)], () => NOW, { templates: [tiered('soon', [WEEK_1])] });

      const favored = await notices.readSportLeaguesStartingBy({ now: NOW, startsBy, sportLeagueIds: [LEAGUE] });
      const other = await notices.readSportLeaguesStartingBy({ now: NOW, startsBy, sportLeagueIds: ['another-sport-league'] });

      expect(deps.seasons.findDefaultListedSlotsOfSportLeaguesStartingBetween).toHaveBeenCalledWith([LEAGUE], NOW, startsBy);
      expect(deps.seasons.findDefaultListedSlotsStartingBetween).not.toHaveBeenCalled();
      expect(favored.offered.map((setup) => setup.templateId)).toEqual(['soon']);
      expect(other.offered).toEqual([]);
    });

    it('reads no event\'s matches when the setups checked need no check of a game: a tiered setup', async () => {
      const { deps, notices } = reader([seasonSlot(WEEK_1, 'event-1', { startsAt: at(5) })], [event('event-1', 5)], () => NOW, { templates: [tiered('soon', [WEEK_1])] });

      const read = await notices.readStartingBy({ now: NOW, startsBy });

      expect(await read.checked(read.offered)).toHaveLength(1);
      expect(deps.sportEvents.findEventShapes).not.toHaveBeenCalled();
      expect(deps.eventGames.eventShapes).not.toHaveBeenCalled();
    });

    it('checks to the same offerings, less what Set up alone shows of each, as Create contest\'s read for a setup in the window, leaving out its offering starting beyond it, and counts the games of only the events of the setups it is asked to check, reading no match', async () => {
      const weekly = pickEm('weekly', [WEEK_1, WEEK_2, WEEK_3]);
      const slots = [seasonSlot(WEEK_1, 'event-1', { startsAt: at(5) }), seasonSlot(WEEK_2, 'event-2', { startsAt: at(12) }), seasonSlot(WEEK_3, 'event-3', { startsAt: at(19) })];
      const events = [event('event-1', 5), event('event-2', 12), event('event-3', 19)];
      const noticesReader = reader(slots, events, () => NOW, { templates: [weekly] });

      const read = await noticesReader.notices.readStartingBy({ now: NOW, startsBy });
      // Create contest's offerings of the setup, on each of the three events' Set up pages.
      const createContest = reader(slots, events, () => NOW, { templates: [weekly] });
      const whole = { offerings: (await Promise.all(events.map((each) => createContest.onEvent(each.id)))).flatMap((each) => each.offerings) };
      const firstOnly = await read.checked(read.offered.slice(0, 1));
      const both = await read.checked(read.offered);

      expect(whole.offerings.map((offering) => offering.sportEventId)).toEqual(['event-1', 'event-2', 'event-3']);
      expect(whole.offerings[0]?.participantCount).toBe(2);
      expect(read.offered.map((setup) => setup.sportEventId)).toEqual(['event-1', 'event-2']);
      expect(both).toEqual(whole.offerings.slice(0, 2).map(asOffered));
      expect(firstOnly).toEqual(whole.offerings.slice(0, 1).map(asOffered));
      // The open pick'em offerings' games are counted, of only the setups asked of, and no match is read for it.
      expect(noticesReader.deps.sportEvents.findByIds).toHaveBeenCalledWith(['event-1', 'event-2']);
      expect(noticesReader.deps.sportEvents.countEventGames.mock.calls).toEqual([[['event-1']], [['event-1', 'event-2']]]);
      expect(noticesReader.deps.sportEvents.findEventShapes).not.toHaveBeenCalled();
    });

    it('leaves out on checking a setup Create contest refuses on its event: one scored by knockout rounds on an event that plays none, checked on its matches\' shape read once', async () => {
      const { deps, notices, shapes } = reader([seasonSlot(WEEK_1, 'event-1', { startsAt: at(5) })], [event('event-1', 5)], () => NOW, {
        templates: [template('knockout', ContestType.RANDOM_DRAW, TemplateCoverageMode.ONE_SLOT, [WEEK_1], { isDefault: true, scoring: knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 }) })],
        knockoutProblem: 'no knockout round',
      });

      const read = await notices.readStartingBy({ now: NOW, startsBy });

      expect(read.offered).toHaveLength(1);
      expect(deps.eventGames.eventShapes).not.toHaveBeenCalled();
      expect(await read.checked(read.offered)).toEqual([]);
      expect(deps.eventGames.eventShapes.mock.calls).toEqual([[['event-1']]]);
      expect(deps.sportEvents.findKnockoutProblems).toHaveBeenCalledWith(['event-1'], shapes);
      expect(deps.sportEvents.findEventShapes).not.toHaveBeenCalled();
    });

    it('reads no event when no default template lists a slot starting after now and by the window\'s end: one started, one beyond it, one undated', async () => {
      const { deps, notices } = reader(
        [seasonSlot(WEEK_1, 'event-1', { startsAt: NOW }), seasonSlot(WEEK_2, 'event-2', { startsAt: at(15) }), seasonSlot(WEEK_3, 'event-3')],
        [event('event-1', 0), event('event-2', 15), event('event-3', 30)],
        () => NOW,
        { templates: [tiered('started', [WEEK_1]), tiered('beyond', [WEEK_2], { contestType: ContestType.SURVIVOR }), tiered('undated', [WEEK_3], { contestType: ContestType.PICK_EM })] },
      );

      const read = await notices.readStartingBy({ now: NOW, startsBy });

      expect(deps.sportEvents.findByIds).not.toHaveBeenCalled();
      expect(read).toMatchObject({ offered: [], templates: [], seasonSlots: [], firstWeekSlotIds: new Set() });
      expect(await read.checked(read.offered)).toEqual([]);
    });

    it('reads one slot set\'s setups only: the default templates listing its slots, its own events, and the offerings covering exactly it', async () => {
      const weekly = pickEm('weekly', [WEEK_1, WEEK_2]);
      const other = tiered('other', [WEEK_3]);
      const { deps, notices } = reader(
        [seasonSlot(WEEK_1, 'event-1', { startsAt: at(5) }), seasonSlot(WEEK_2, 'event-2', { startsAt: at(12) }), seasonSlot(WEEK_3, 'event-3', { startsAt: at(6) })],
        [event('event-1', 5), event('event-2', 12), event('event-3', 6)],
        () => NOW,
        { templates: [weekly, other] },
      );

      const read = await notices.readSlotSet({ now: NOW, seasonSlotIds: ['slot-week-2'] });

      expect(deps.templates.findDefaultSetupsListing).toHaveBeenCalledWith(['week-2']);
      expect(deps.seasons.findDefaultListedSlotsStartingBetween).not.toHaveBeenCalled();
      expect(deps.sportEvents.findByIds).toHaveBeenCalledWith(['event-2']);
      expect(read.offered.map((setup) => [setup.templateId, setup.seasonSlotIds])).toEqual([['weekly', ['slot-week-2']]]);
    });

    it('asks the database for the first set-up week of the competitions of offerings of only weeks, for the first-week rule, and asks nothing when no offering is of weeks only', async () => {
      const weeks = reader([seasonSlot(WEEK_1, 'event-1', { startsAt: at(5) }), seasonSlot(WEEK_2, 'event-2', { startsAt: at(20) })], [event('event-1', 5)], () => NOW, { templates: [tiered('weekly', [WEEK_1])] });
      const finals = reader([seasonSlot(SUPER_BOWL, 'event-sb', { startsAt: at(5) })], [event('event-sb', 5)], () => NOW, { templates: [tiered('final', [SUPER_BOWL])] });

      const weekRead = await weeks.notices.readStartingBy({ now: NOW, startsBy });
      const finalRead = await finals.notices.readStartingBy({ now: NOW, startsBy });

      expect(weeks.deps.slots.findFirstSetUpWeekSlotIds).toHaveBeenCalledWith(['season-regular']);
      expect([...weekRead.firstWeekSlotIds]).toEqual(['slot-week-1']);
      expect(finals.deps.slots.findFirstSetUpWeekSlotIds).not.toHaveBeenCalled();
      expect(finalRead.firstWeekSlotIds).toEqual(new Set());
    });
  });
});
