/**
 * Event pages (#1007): a page's offers, each with its slot definition's first Season slot still
 * able to take the contest (#2010), and retired pages and unknown addresses.
 */
import { TEST_SCORING } from '../../support/scoring-fixtures';
import type { SportLeagueScoringProfile } from '@poolmaster/shared/db';
import {

  ContestOpening,
  ContestOpeningReason,
  EventPageOfferRefusal,
  EventPageOfferState,
  ContestType,
  ScoringDefinition,
  Sport,
  SportStat,
  TemplateCoverageMode,
  type ContestConfigTemplate,
  LeaguePhase,
  MatchFormat,
  SlotKind, SeriesFormat,
  type ContestTemplateSlot,
  type EventPage,
  type EventPageNextSlot,
  type EventPageOffer,
  eventPagesChangeAt,
  NEXT_EVENT_PAGES,
} from '@poolmaster/shared/domain';
import type { ContestOpeningSetup } from '../../../packages/core-api/src/modules/contest-management/contest-opening';
import { EventPageService, type EventPageServiceDeps } from '../../../packages/core-api/src/modules/event-pages/service';
import { NO_POLL_SIZES } from '../../support/week-polls';
import { contestTypeDefinitions, withTypeDefinition } from '../../support/contest-type-definitions';

const STAMP = new Date('2026-10-01T00:00:00.000Z');
const DEFAULT_CLOSES_AT = new Date('2027-01-09T18:00:00.000Z');

/** A slot definition a template lists. */
function listedSlot(id: string): ContestTemplateSlot {
  return { id, key: id, name: null, slotKind: SlotKind.SEMIFINAL, weekNumber: null, sportLeagueCompetitionId: 'postseason', competitionCode: 'POSTSEASON', competitionOrderIndex: 1, phase: LeaguePhase.POSTSEASON, matchFormat: MatchFormat.HEAD_TO_HEAD, seriesFormat: SeriesFormat.SINGLE_GAME, canEndTied: false, periods: null };
}

/** A setup listing the page's slot, unless a case names others. */
function template(id: string, rules: ContestConfigTemplate['rules'], slotDefinitionIds: readonly string[] = ['conference-championships']): ContestConfigTemplate {
  return withTypeDefinition({
    id,
    sportLeagueId: 'nfl',
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    tiebreaker: null,
    scoring: TEST_SCORING,
    slots: slotDefinitionIds.map(listedSlot),
    contestType: rules.contestType,
    templateKey: id,
    name: id,
    description: id,
    sortOrder: 1,
    isDefault: true,
    active: true,
    rules,
    maxEntriesPerSquad: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  });
}

const PAGE: EventPage = { id: 'page-cw', sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend', displayOrder: 20, isActive: true, redirectTo: null, sportLeagueId: 'nfl', sportLeagueName: 'NFL', sportLeagueCompetitionSlotId: 'conference-championships' };
const RETIRED: EventPage = { id: 'page-old', sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'conference-weekend', displayOrder: 30, isActive: false, redirectTo: { sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' }, sportLeagueId: 'nfl', sportLeagueName: 'NFL', sportLeagueCompetitionSlotId: 'conference-championships' };

function offer(id: string, overrides: Partial<EventPageOffer>): EventPageOffer {
  return {
    id,
    eventPageId: PAGE.id,
    template: template(`${id}-template`, { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }),
    sortOrder: 1,
    isPrimary: false,
    ...overrides,
  };
}

/** The offer on another page, its setup listing that page's slot. */
function onPage(page: EventPage, each: EventPageOffer): EventPageOffer {
  return { ...each, eventPageId: page.id, template: { ...each.template, slots: [listedSlot(page.sportLeagueCompetitionSlotId)] } };
}

const TIERED = offer('tiered', {
  template: template('cw-tiered', { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
  isPrimary: true,
});
const BRACKET = offer('bracket', {
  template: template('nfl-bracket', { contestType: ContestType.BRACKET }),
  sortOrder: 2,
});
const SQUARES = offer('squares', { sortOrder: 3 });
const CLUTCH = offer('clutch', {
  template: {
    ...template('cw-clutch', { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4 }),
    scoring: { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} },
  },
  sortOrder: 4,
});
const NFL_PROFILE: SportLeagueScoringProfile = {
  code: 'NFL_STANDARD',
  weights: [{ stat: SportStat.PASSING_TOUCHDOWNS, points: 4, perUnits: 1 }, { stat: SportStat.PASSING_YARDS, points: 1, perUnits: 25 }],
};

function nextSlot(sportEventId: string, startDate: string | null): EventPageNextSlot {
  return { seasonSlotId: `slot-${sportEventId}`, sportEventId, name: sportEventId, weekName: null, championshipYear: 2027, startDate: startDate === null ? null : new Date(startDate), endDate: null, hasStarted: false };
}

function build(options: {
  pages?: EventPage[];
  offers?: EventPageOffer[];
  slots?: Record<string, EventPageNextSlot[]>;
  openings?: Record<string, ContestOpening>;
  closesAt?: Record<string, Date | null>;
  /** The leagues that offer the Clutch Card; every league asked about, by default. */
  offeringLeagueIds?: string[];
  profiles?: Record<string, SportLeagueScoringProfile>;
}) {
  const pages = options.pages ?? [PAGE];
  const offers = options.offers ?? [TIERED, BRACKET, SQUARES];
  const repo: EventPageServiceDeps['pages'] = {
    findByUrlSegments: (lookup) => {
      reads.pages += 1;
      return Promise.resolve(pages.find((page) => page.sportUrlSegment === lookup.sportUrlSegment
        && (lookup.sportLeagueUrlSegment === null || page.sportLeagueUrlSegment === lookup.sportLeagueUrlSegment)
        && page.urlSegment === lookup.urlSegment) ?? null);
    },
    findActive: (sport) => Promise.resolve(pages.filter((page) => page.isActive && (sport === undefined || page.sport === sport))),
    findActiveOfEvents: (sportEventIds) => Promise.resolve(pages.filter((page) => page.isActive
      && (options.slots?.[page.sportLeagueCompetitionSlotId] ?? []).some((slot) => sportEventIds.includes(slot.sportEventId)))),
    findOffers: (ids) => Promise.resolve(offers.filter((each) => ids.includes(each.eventPageId))),
  };
  const sportEvents: EventPageServiceDeps['sportEvents'] = {
    findSlotsNotOver: (definitionIds) => {
      reads.slots += 1;
      return Promise.resolve(definitionIds.map((definitionId) => options.slots?.[definitionId] ?? []));
    },
  };
  const asked: Array<{ sportEventId: string; setup: ContestOpeningSetup }> = [];
  const polledLeagues: string[][] = [];
  const reads = { pages: 0, slots: 0, openings: 0, offering: 0, profiles: 0 };
  const service = new EventPageService({ contestTypeDefinitions, now: () => new Date(),
    pages: repo,
    sportEvents,
    clutchCardOffering: {
      findOfferingLeagueIds: (ids) => {
        reads.offering += 1;
        return Promise.resolve(new Set(ids.filter((id) => options.offeringLeagueIds === undefined || options.offeringLeagueIds.includes(id))));
      },
    },
    pollSizes: {
      ofLeagues: (ids) => {
        polledLeagues.push([...ids]);
        return NO_POLL_SIZES.ofLeagues(ids);
      },
    },
    scoringProfiles: {
      findBySportLeague: (ids) => {
        reads.profiles += 1;
        return Promise.resolve(new Map(ids.flatMap((id) => options.profiles?.[id] === undefined ? [] : [[id, options.profiles[id]] as const])));
      },
    },
    openings: () => {
      reads.openings += 1;
      return (sportEventId, setup) => {
        asked.push({ sportEventId, setup });
        // Keyed by the event, or by the event and the setup's contest type for one setup alone.
        const key = `${sportEventId}:${setup.contestType}`;
        const opening = options.openings?.[key] ?? options.openings?.[sportEventId] ?? ContestOpening.OPEN;
        const given = options.closesAt === undefined ? undefined : key in options.closesAt ? options.closesAt[key] : options.closesAt[sportEventId];
        const closesAt = opening === ContestOpening.CLOSED ? null : given === undefined ? DEFAULT_CLOSES_AT : given;
        // A NOT_YET offer waits for release here; the reason is passed through as the API gives it.
        const reason = opening === ContestOpening.OPEN ? null : opening === ContestOpening.NOT_YET ? ContestOpeningReason.EVENT_NOT_RELEASED : ContestOpeningReason.EVENT_STARTED;
        return Promise.resolve({ opening, reason, closesAt });
      };
    },
  });
  return { service, asked, reads, polledLeagues };
}

describe('EventPageService', () => {
  const CW_SLOTS = { 'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')] };

  it('leaves out a Clutch Card offer on a page whose league does not offer the Clutch Card, and keeps its other offers', async () => {
    const { service } = build({ offers: [TIERED, CLUTCH], slots: CW_SLOTS, offeringLeagueIds: [] });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect(view.offers.map((each) => each.offer.id)).toEqual(['tiered']);
  });

  it('keeps only the asked contest type\'s offers and drops the pages left with none, dating each kept page by its soonest such offer when only upcoming ones are asked for', async () => {
    const later = { ...PAGE, id: 'page-sb', urlSegment: 'super-bowl', displayOrder: 30, sportLeagueCompetitionSlotId: 'super-bowl' };
    const none = { ...PAGE, id: 'page-wc', urlSegment: 'wild-card-weekend', displayOrder: 10, sportLeagueCompetitionSlotId: 'wild-card' };
    const { service, reads } = build({
      pages: [none, PAGE, later],
      offers: [onPage(none, TIERED), TIERED, onPage(later, CLUTCH), CLUTCH],
      slots: {
        'wild-card': [nextSlot('wc-2027', '2027-01-10T18:00:00.000Z')],
        'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')],
        'super-bowl': [nextSlot('sb-2027', '2027-02-07T23:30:00.000Z')],
      },
    });

    const upcoming = await service.listUpcomingPages(undefined, ContestType.CLUTCH_CARD);

    expect(upcoming.map((view) => [view.page.id, view.offers.map((each) => each.offer.id)])).toEqual([[PAGE.id, ['clutch']], [later.id, ['clutch']]]);
    expect(reads.offering).toBe(1);
  });

  it('reads every listed page\'s offers\' next slots in one read, and asks their openings from one batch for the whole list (#1316)', async () => {
    const second = { ...PAGE, id: 'page-2', urlSegment: 'wild-card-weekend', displayOrder: 2, sportLeagueCompetitionSlotId: 'nfl-playoffs' };
    const { service, reads, asked } = build({
      pages: [PAGE, second],
      offers: [TIERED, onPage(second, { ...BRACKET, isPrimary: true }), SQUARES],
      slots: {
        'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')],
        'nfl-playoffs': [nextSlot('playoffs-2027', '2027-01-09T18:00:00.000Z')],
      },
    });

    const views = await service.listUpcomingPages(Sport.FOOTBALL);

    expect(views.map((view) => [view.page.id, view.offers.map((each) => each.offer.id)])).toEqual([
      [second.id, ['bracket']],
      [PAGE.id, ['tiered', 'squares']],
    ]);
    expect(reads).toEqual({ pages: 0, slots: 1, openings: 1, offering: 1, profiles: 0 });
    expect(asked).toHaveLength(3);
  });

  it('shows each offer with its page\'s slot definition\'s next slot, whether it opens now and what a NOT_YET one waits for, in order (#2050, #2015)', async () => {
    const { service } = build({
      slots: {
        'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')],
        'nfl-playoffs': [nextSlot('playoffs-2027', '2027-01-09T18:00:00.000Z')],
      },
      openings: { 'cw-2027:TIERED': ContestOpening.NOT_YET },
    });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect(view.offers.map((each) => [each.offer.id, each.nextSlot.sportEventId, each.state])).toEqual([
      ['tiered', 'cw-2027', EventPageOfferState.NOT_YET],
      ['bracket', 'cw-2027', EventPageOfferState.OPEN],
      ['squares', 'cw-2027', EventPageOfferState.OPEN],
    ]);
  });

  it('lists an offer whose next slot has no lock yet as NOT_YET with no close, never dropping it or naming a start, and leaves it out of when the pages change (#3079)', async () => {
    const { service } = build({
      slots: { 'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')] },
      closesAt: { 'cw-2027:TIERED': null, 'cw-2027': new Date('2027-01-16T21:30:00.000Z') },
    });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect(view.offers.map((each) => [each.offer.id, each.state, each.closesAt?.toISOString() ?? null])).toEqual([
      ['tiered', EventPageOfferState.NOT_YET, null],
      ['bracket', EventPageOfferState.OPEN, '2027-01-16T21:30:00.000Z'],
      ['squares', EventPageOfferState.OPEN, '2027-01-16T21:30:00.000Z'],
    ]);
    expect(eventPagesChangeAt([view], STAMP)).toEqual(new Date('2027-01-16T21:30:00.000Z'));
  });

  it('carries each offer\'s cutoff, and says the pages change at the soonest one, so no copy is kept past it (#1181)', async () => {
    const { service } = build({
      slots: {
        'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')],
        'nfl-playoffs': [nextSlot('playoffs-2027', '2027-01-09T18:00:00.000Z')],
      },
      closesAt: { 'cw-2027:TIERED': new Date('2027-01-24T20:00:00.000Z'), 'cw-2027': new Date('2027-01-16T21:30:00.000Z') },
    });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect(view.offers.map((each) => each.closesAt?.toISOString())).toEqual([
      '2027-01-24T20:00:00.000Z', '2027-01-16T21:30:00.000Z', '2027-01-16T21:30:00.000Z',
    ]);
    expect(eventPagesChangeAt([view], STAMP)).toEqual(new Date('2027-01-16T21:30:00.000Z'));
    // Read once that offer has closed, the next change is the first offer's own close.
    expect(eventPagesChangeAt([view], new Date('2027-01-16T21:30:00.000Z'))).toEqual(new Date('2027-01-24T20:00:00.000Z'));
    expect(eventPagesChangeAt([{ offers: [] }], STAMP)).toBeNull();
  });

  it('says the pages change as an offer\'s slot starts and ends too, once its close is behind (#4401)', async () => {
    const [startsAt, endsAt] = [new Date('2027-01-24T20:00:00.000Z'), new Date('2027-01-25T04:00:00.000Z')];
    const { service } = build({
      slots: { 'conference-championships': [{ ...nextSlot('cw-2027', startsAt.toISOString()), endDate: endsAt }] },
      closesAt: { 'cw-2027': new Date('2027-01-16T21:30:00.000Z') },
    });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    const changeAfter = (readAt: Date) => eventPagesChangeAt([view], readAt);
    expect([changeAfter(new Date('2027-01-17T00:00:00.000Z')), changeAfter(startsAt), changeAfter(endsAt)]).toEqual([startsAt, endsAt, null]);
  });

  it('says why each offer cannot be set up now, and nothing for one that can, its state open exactly then', async () => {
    const { service } = build({
      slots: CW_SLOTS,
      openings: { 'cw-2027:TIERED': ContestOpening.NOT_YET },
      closesAt: { 'cw-2027:BRACKET': null },
    });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect(view.offers.map((each) => [each.offer.id, each.setUpRefusal, each.state])).toEqual([
      ['tiered', EventPageOfferRefusal.NOT_OPEN_YET, EventPageOfferState.NOT_YET],
      ['bracket', EventPageOfferRefusal.GAME_TIME_NOT_SET, EventPageOfferState.NOT_YET],
      ['squares', null, EventPageOfferState.OPEN],
    ]);
  });

  it('names the page\'s primary offer by id, and none when that offer has no slot left though others do, never another in its place', async () => {
    const open = build({ slots: CW_SLOTS });
    const over = build({ slots: CW_SLOTS, openings: { 'cw-2027:TIERED': ContestOpening.CLOSED } });
    const address = { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' };

    const views = [await open.service.getPage(address), await over.service.getPage(address)];

    expect(views.map((view) => [view.primaryOfferId, view.offers.map((each) => each.offer.id)])).toEqual([
      ['tiered', ['tiered', 'bracket', 'squares']],
      [null, ['bracket', 'squares']],
    ]);
  });

  it('gives each scoring profile the coming offers use once, with each sport league using it once, in the order the pages come up', async () => {
    const ncaa = { ...PAGE, id: 'page-ncaa', urlSegment: 'college-semifinals', sportLeagueId: 'ncaaf', sportLeagueName: 'College Football', sportLeagueCompetitionSlotId: 'semifinals' };
    const nba = { ...PAGE, id: 'page-nba', urlSegment: 'nba-finals', sportLeagueId: 'nba', sportLeagueName: 'NBA', sportLeagueCompetitionSlotId: 'finals' };
    const superBowl = { ...PAGE, id: 'page-sb', urlSegment: 'super-bowl', sportLeagueCompetitionSlotId: 'super-bowl' };
    const clutchOn = (page: EventPage) => {
      const placed = onPage(page, CLUTCH);
      return { ...placed, id: `clutch-${page.id}`, template: { ...placed.template, sportLeagueId: page.sportLeagueId } };
    };
    const NBA_PROFILE: SportLeagueScoringProfile = { code: 'NBA_STANDARD', weights: [{ stat: SportStat.POINTS, points: 1, perUnits: 1 }] };
    const { service, reads } = build({
      pages: [PAGE, ncaa, nba, superBowl],
      offers: [CLUTCH, TIERED, ...[ncaa, nba, superBowl].map(clutchOn)],
      slots: {
        semifinals: [nextSlot('ncaa-2027', '2027-01-10T18:00:00.000Z')],
        ...CW_SLOTS,
        'super-bowl': [nextSlot('sb-2027', '2027-02-07T23:30:00.000Z')],
        finals: [nextSlot('nba-2027', '2027-06-03T23:30:00.000Z')],
      },
      profiles: { nfl: NFL_PROFILE, ncaaf: NFL_PROFILE, nba: NBA_PROFILE },
    });

    const profiles = await service.scoringProfilesOf(await service.listUpcomingPages(undefined, ContestType.CLUTCH_CARD));

    expect(profiles).toEqual([
      { profile: NFL_PROFILE, sportLeagueNames: ['College Football', 'NFL'] },
      { profile: NBA_PROFILE, sportLeagueNames: ['NBA'] },
    ]);
    expect(reads.profiles).toBe(1);
    expect(await service.scoringProfilesOf(await service.listUpcomingPages(undefined, ContestType.TIERED))).toEqual([]);
  });

  it('asks about each offer by its template\'s contest type, scoring, the slots it would cover from its start and the Season slot it would start at (#2015, #4416)', async () => {
    const { service, asked } = build({ slots: { 'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')] } });

    await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect(asked.map((each) => each.setup)).toEqual([
      withTypeDefinition({ contestType: ContestType.TIERED, scoring: TEST_SCORING, coverage: { slotDefinitionIds: ['conference-championships'] }, startSlot: { seasonSlotId: 'slot-cw-2027', slotDefinitionId: 'conference-championships' } }),
      withTypeDefinition({ contestType: ContestType.BRACKET, scoring: TEST_SCORING, coverage: { slotDefinitionIds: ['conference-championships'] }, startSlot: { seasonSlotId: 'slot-cw-2027', slotDefinitionId: 'conference-championships' } }),
      withTypeDefinition({ contestType: ContestType.SQUARES, scoring: TEST_SCORING, coverage: { slotDefinitionIds: ['conference-championships'] }, startSlot: { seasonSlotId: 'slot-cw-2027', slotDefinitionId: 'conference-championships' } }),
    ]);
  });

  it('skips a slot past the contest\'s cutoff for the next one, and leaves out an offer with none left', async () => {
    const { service } = build({
      slots: {
        'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z'), nextSlot('cw-2028', '2028-01-23T20:00:00.000Z')],
        'nfl-playoffs': [nextSlot('playoffs-2027', '2027-01-09T18:00:00.000Z')],
      },
      openings: { 'cw-2027': ContestOpening.CLOSED, 'cw-2028': ContestOpening.CLOSED, 'cw-2028:TIERED': ContestOpening.NOT_YET },
    });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect(view.offers.map((each) => [each.offer.id, each.nextSlot.sportEventId, each.state])).toEqual([
      ['tiered', 'cw-2028', EventPageOfferState.NOT_YET],
    ]);
  });

  it('leaves out an offer whose setup does not list the page\'s slot, which Create contest would refuse, and asks nothing about it (#4416)', async () => {
    const elsewhere = { ...template('playoffs-bracket', { contestType: ContestType.BRACKET }, ['wild-card', 'super-bowl']), coverageMode: TemplateCoverageMode.FROM_SLOT };
    const { service, asked } = build({
      offers: [TIERED, offer('elsewhere', { template: elsewhere, sortOrder: 2 })],
      slots: { 'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')] },
    });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect(view.offers.map((each) => each.offer.id)).toEqual(['tiered']);
    expect(asked.map((each) => each.setup.contestType)).toEqual([ContestType.TIERED]);
  });

  it('shows an active page between seasons with no offers', async () => {
    const { service } = build({});

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });

    expect([view.page.isActive, view.offers]).toEqual([true, []]);
  });

  it('answers a retired page with its successor, no offers and no next up, without reading its offers\' slots', async () => {
    const { service, asked } = build({ pages: [PAGE, RETIRED], offers: [onPage(RETIRED, SQUARES)] });

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'conference-weekend' });

    expect([view.page.redirectTo, view.offers, view.nextUp, asked]).toEqual([{ sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' }, [], null, []]);
  });

  it('refuses an address no page has with EVENT_PAGE_NOT_FOUND', async () => {
    const { service } = build({});

    await expect(service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'super-bowl' })).rejects.toMatchObject({ code: 'EVENT_PAGE_NOT_FOUND' });
    await expect(service.getPage({ sportUrlSegment: 'basketball', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' })).rejects.toMatchObject({ code: 'EVENT_PAGE_NOT_FOUND' });
  });

  it.each([
    { sportUrlSegment: 'Football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' },
    { sportUrlSegment: 'football', sportLeagueUrlSegment: 'NFL', urlSegment: 'championship-weekend' },
    { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship\u0000weekend' },
    { sportUrlSegment: 'football', sportLeagueUrlSegment: null, urlSegment: 'Championship.Weekend' },
  ])('refuses an address no page could have ($sportUrlSegment, $sportLeagueUrlSegment, $urlSegment) with EVENT_PAGE_NOT_FOUND, reading nothing (#4657)', async (lookup) => {
    const { service, reads } = build({});

    await expect(service.getPage(lookup)).rejects.toMatchObject({ code: 'EVENT_PAGE_NOT_FOUND' });
    expect(reads.pages).toBe(0);
  });

  it('refuses an address naming another league than the page\'s with EVENT_PAGE_NOT_FOUND', async () => {
    const { service } = build({});

    await expect(service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'ncaaf', urlSegment: 'championship-weekend' })).rejects.toMatchObject({ code: 'EVENT_PAGE_NOT_FOUND' });
  });

  it('finds a page by its sport and page segments alone, the address before the league was in it, answering its own league', async () => {
    const { service } = build({});

    const view = await service.getPage({ sportUrlSegment: 'football', sportLeagueUrlSegment: null, urlSegment: 'championship-weekend' });

    expect([view.page.id, view.page.sportLeagueUrlSegment]).toEqual(['page-cw', 'nfl']);
  });

  it('lists only the active pages of the sport asked for, each with its own offers', async () => {
    const other: EventPage = { ...PAGE, id: 'page-finals', sport: Sport.BASKETBALL, sportUrlSegment: 'basketball', urlSegment: 'nba-finals', sportLeagueId: 'nba', sportLeagueName: 'NBA', sportLeagueCompetitionSlotId: 'nba-finals' };
    const { service } = build({
      pages: [PAGE, RETIRED, other],
      offers: [{ ...SQUARES, isPrimary: true }, onPage(other, { ...SQUARES, id: 'finals-squares', isPrimary: true })],
      slots: { 'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')], 'nba-finals': [nextSlot('finals-2027', '2027-06-03T00:30:00.000Z')] },
    });

    const football = await service.listUpcomingPages(Sport.FOOTBALL);
    const every = await service.listUpcomingPages();

    expect(football.map((view) => [view.page.urlSegment, view.offers.map((each) => each.offer.id)])).toEqual([['championship-weekend', ['squares']]]);
    expect(every.map((view) => view.page.urlSegment)).toEqual(['championship-weekend', 'nba-finals']);
  });

  it('lists only the pages whose primary offer shows a slot coming, soonest first, leaving out one whose only showing offer is not its primary and one between seasons (#1202)', async () => {
    const superBowl: EventPage = { ...PAGE, id: 'page-sb', urlSegment: 'super-bowl', displayOrder: 10, sportLeagueCompetitionSlotId: 'super-bowl' };
    const proBowl: EventPage = { ...PAGE, id: 'page-pb', urlSegment: 'pro-bowl', displayOrder: 30, sportLeagueCompetitionSlotId: 'nfl-playoffs' };
    const between: EventPage = { ...PAGE, id: 'page-between', urlSegment: 'between-seasons', displayOrder: 40, sportLeagueCompetitionSlotId: 'nothing-scheduled' };
    const { service } = build({
      pages: [superBowl, PAGE, proBowl, between],
      offers: [
        onPage(superBowl, { ...TIERED, id: 'sb-card' }),
        TIERED,
        // The Pro Bowl's only showing offer is not its primary one, so it has no slot heading it.
        onPage(proBowl, { ...SQUARES, id: 'pb-squares' }),
        onPage(between, { ...TIERED, id: 'between-card' }),
      ],
      slots: {
        'super-bowl': [nextSlot('sb-2027', '2027-02-07T23:30:00.000Z')],
        'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')],
        'nfl-playoffs': [nextSlot('playoffs-2027', '2027-01-09T18:00:00.000Z')],
      },
    });

    const upcoming = await service.listUpcomingPages(Sport.FOOTBALL);

    expect(upcoming.map((view) => view.page.urlSegment)).toEqual(['championship-weekend', 'super-bowl']);
  });

  it('lists as next only the soonest pages of every sport, as many as the owner shows and as the full list orders them, and reads the polls of their leagues alone (#4674)', async () => {
    const starts = ['2027-04-01', '2027-02-01', '2027-05-01', '2027-03-01', '2027-01-20'];
    const pages = starts.map((_, index): EventPage => ({ ...PAGE, id: `page-${index}`, urlSegment: `event-${index}`, displayOrder: index, sport: index % 2 === 0 ? Sport.FOOTBALL : Sport.GOLF, sportLeagueId: `league-${index}`, sportLeagueCompetitionSlotId: `slot-${index}` }));
    const { service, reads, polledLeagues } = build({
      pages,
      offers: pages.flatMap((page) => {
        const primary = onPage(page, { ...TIERED, id: `card-${page.id}` });
        return [{ ...primary, template: { ...primary.template, sportLeagueId: page.sportLeagueId } }];
      }),
      slots: Object.fromEntries(starts.map((start, index) => [`slot-${index}`, [nextSlot(`event-${index}`, `${start}T18:00:00.000Z`)]])),
      // The soonest page's own slot is past its cutoff, so the page is not coming up at all.
      openings: { 'event-4': ContestOpening.CLOSED },
    });

    const next = await service.listNextPages();

    expect(next).toHaveLength(NEXT_EVENT_PAGES);
    expect(next.map(({ page }) => page.urlSegment)).toEqual(['event-1', 'event-3', 'event-0']);
    expect(reads.slots).toBe(1);
    expect(polledLeagues).toEqual([['league-1', 'league-3', 'league-0']]);
    expect(next).toEqual((await service.listUpcomingPages()).slice(0, NEXT_EVENT_PAGES));
  });

  it('lists every coming page as next when fewer are coming than the owner shows, and none when none is (#4674)', async () => {
    const coming = build({ slots: { 'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')] } });

    expect((await coming.service.listNextPages()).map(({ page }) => page.id)).toEqual([PAGE.id]);
    expect(await build({}).service.listNextPages()).toEqual([]);
  });

  it('lists a page whose slot has no date yet after every dated one never dating it by its event (#2623)', async () => {
    const superBowl: EventPage = { ...PAGE, id: 'page-sb', urlSegment: 'super-bowl', displayOrder: 10, sportLeagueCompetitionSlotId: 'super-bowl' };
    const { service } = build({
      pages: [superBowl, PAGE],
      offers: [onPage(superBowl, { ...TIERED, id: 'sb-card' }), TIERED],
      slots: {
        'super-bowl': [nextSlot('sb-2027', null)],
        'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z')],
      },
    });

    const upcoming = await service.listUpcomingPages(Sport.FOOTBALL);

    expect(upcoming.map((view) => [view.page.urlSegment, view.offers[0]?.nextSlot.startDate ?? null])).toEqual([
      ['championship-weekend', new Date('2027-01-24T20:00:00.000Z')],
      ['super-bowl', null],
    ]);
  });

  describe('next up on a page (#3140)', () => {
    const wildCard: EventPage = { ...PAGE, id: 'page-wc', urlSegment: 'wild-card', displayOrder: 5, sportLeagueCompetitionSlotId: 'wild-card' };
    const superBowl: EventPage = { ...PAGE, id: 'page-sb', urlSegment: 'super-bowl', displayOrder: 10, sportLeagueCompetitionSlotId: 'super-bowl' };
    const proBowl: EventPage = { ...PAGE, id: 'page-pb', urlSegment: 'pro-bowl', displayOrder: 30, sportLeagueCompetitionSlotId: 'pro-bowl' };
    const golf: EventPage = { ...PAGE, id: 'page-masters', sport: Sport.GOLF, sportUrlSegment: 'golf', sportLeagueUrlSegment: 'pga', urlSegment: 'masters', sportLeagueCompetitionSlotId: 'masters' };
    const dates = (cw: string | null) => ({
      'wild-card': [nextSlot('wc-2027', '2027-01-09T18:00:00.000Z')],
      'conference-championships': [nextSlot('cw-2027', cw)],
      'super-bowl': [nextSlot('sb-2027', '2027-02-07T23:30:00.000Z')],
      'pro-bowl': [nextSlot('pb-2027', null)],
      masters: [nextSlot('masters-2027', '2027-01-30T12:00:00.000Z')],
    });
    const primaryOn = (page: EventPage) => onPage(page, { ...TIERED, id: `${page.id}-card` });
    const LOOKUP = { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' };

    it('names the sport\'s soonest page starting after this one, never one before it, an undated one or another sport\'s', async () => {
      const { service } = build({
        pages: [wildCard, superBowl, PAGE, proBowl, golf],
        offers: [primaryOn(wildCard), primaryOn(superBowl), TIERED, primaryOn(proBowl), primaryOn(golf)],
        slots: dates('2027-01-24T20:00:00.000Z'),
      });

      const view = await service.getPage(LOOKUP);

      expect(view.nextUp?.page.urlSegment).toBe('super-bowl');
      expect(view.offers.map(({ offer }) => offer.id)).toEqual([TIERED.id]);
    });

    it('names the sport\'s soonest other page when this page\'s own slot has no date yet', async () => {
      const { service } = build({
        pages: [superBowl, PAGE, wildCard],
        offers: [primaryOn(superBowl), TIERED, primaryOn(wildCard)],
        slots: dates(null),
      });

      expect((await service.getPage(LOOKUP)).nextUp?.page.urlSegment).toBe('wild-card');
    });

    it('names none when nothing dated starts after this page', async () => {
      const { service } = build({
        pages: [wildCard, PAGE, proBowl],
        offers: [primaryOn(wildCard), TIERED, primaryOn(proBowl)],
        slots: dates('2027-01-24T20:00:00.000Z'),
      });

      expect((await service.getPage(LOOKUP)).nextUp).toBeNull();
    });

    it('reads the page\'s and its sport\'s other pages\' next slots in one read', async () => {
      const { service, reads } = build({
        pages: [wildCard, superBowl, PAGE],
        offers: [primaryOn(wildCard), primaryOn(superBowl), TIERED],
        slots: dates('2027-01-24T20:00:00.000Z'),
      });

      await service.getPage(LOOKUP);

      expect(reads.slots).toBe(1);
      expect(reads.openings).toBe(1);
    });
  });

  it('finds the page offering each event, the first page in display order winning, and leaves out a retired page and a slot no offer shows', async () => {
    const LATER: EventPage = { ...PAGE, id: 'page-later', urlSegment: 'playoffs', displayOrder: 40 };
    const { service } = build({
      pages: [PAGE, LATER, { ...RETIRED, isActive: false }],
      offers: [TIERED, SQUARES, onPage(LATER, { ...SQUARES, id: 'later-squares' }), onPage(RETIRED, { ...SQUARES, id: 'retired-squares' })],
      slots: {
        'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z'), nextSlot('cw-2028', '2028-01-23T20:00:00.000Z')],
      },
    });

    const pages = await service.pagesByEvent(['cw-2027', 'cw-2028']);

    expect([...pages].map(([sportEventId, page]) => [sportEventId, page.id])).toEqual([
      ['cw-2027', PAGE.id],
    ]);
  });

  it('answers only the events asked about, though their page shows another event, reads no scoring profile, and asks for no offer or slot when no page shows them', async () => {
    const { service, reads } = build({
      offers: [TIERED],
      slots: { 'conference-championships': [nextSlot('cw-2027', '2027-01-24T20:00:00.000Z'), nextSlot('cw-2028', '2028-01-23T20:00:00.000Z')] },
    });

    // The page shows the 2027 event now, so the 2028 one is offered on no page yet.
    await expect(service.pagesByEvent(['cw-2028'])).resolves.toEqual(new Map());
    expect(reads.slots).toBe(1);
    await expect(service.pagesByEvent(['another-event'])).resolves.toEqual(new Map());
    expect(reads.slots).toBe(1);
    expect(reads.profiles).toBe(0);
  });
});
