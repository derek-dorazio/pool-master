import { EventPageOfferRefusal, EventPageOfferState } from '@poolmaster/contract';
import type { EventPageDto, EventPageOfferDto } from '@/lib/api';
import { RULES_LIMITS, SCORING_BOUNDS } from '@/test/rules-bounds';

/** An event page offer as the API sends it, for the event page tests. */
export function offerFixture(templateKey: string, overrides: Partial<EventPageOfferDto> = {}): EventPageOfferDto {
  return {
    id: `offer-${templateKey}`,
    template: {
      id: `template-${templateKey}`,
      sportLeagueId: 'nfl',
      coverageMode: 'ONE_SLOT',
      slots: [],
      contestFormat: 'SQUARES',
      contestType: 'SQUARES',
      templateKey,
      name: `${templateKey} setup`,
      description: `${templateKey} description.`,
      sortOrder: 1,
      isDefault: true,
      active: true,
      configuration: { contestType: 'SQUARES', maxSquaresPerEntry: 10, maxEntriesPerSquad: 1, scoring: { scoringDefinition: 'SQUARES_PERIOD_WIN' } },
      rulesLimits: RULES_LIMITS,
      fixedEntryLimit: 1,
      scoringBounds: SCORING_BOUNDS,
      byeCountsAsWin: true,
      tiebreaker: null,
    },
    sortOrder: 1,
    isPrimary: false,
    state: 'OPEN',
    setUpRefusal: overrides.state === EventPageOfferState.NOT_YET ? EventPageOfferRefusal.NOT_OPEN_YET : null,
    nextSlot: { seasonSlotId: `season-slot-${templateKey}`, sportEventId: `event-${templateKey}`, name: 'NFL Playoffs', weekName: null, championshipYear: 2027, startDate: '2027-01-09T18:00:00.000Z', endDate: null, hasStarted: false },
    closesAt: '2027-01-09T18:00:00.000Z',
    ...overrides,
  };
}

/** Championship Weekend as the API sends it: its bracket still to open, its squares open. */
export function championshipWeekendFixture(overrides: Partial<EventPageDto> = {}): EventPageDto {
  const offers = overrides.offers ?? [
    offerFixture('nfl-bracket-doubling', {
      isPrimary: true,
      state: 'NOT_YET',
      sortOrder: 2,
      nextSlot: { seasonSlotId: 'season-slot-cw', sportEventId: 'event-cw', name: 'NFL Playoffs', weekName: null, championshipYear: 2027, startDate: '2027-01-24T20:00:00.000Z', endDate: null, hasStarted: false },
    }),
    offerFixture('nfl-squares', { sortOrder: 3 }),
  ];
  return {
    id: 'page-cw',
    sport: 'FOOTBALL',
    sportName: 'Football',
    sportUrlSegment: 'football',
    sportLeagueUrlSegment: 'nfl',
    urlSegment: 'championship-weekend',
    path: '/play/football/nfl/championship-weekend',
    displayOrder: 20,
    isActive: true,
    redirectTo: null,
    sportLeagueId: 'nfl',
    sportLeagueName: 'NFL',
    primaryOfferId: offers.find((offer) => offer.isPrimary)?.id ?? null,
    offers,
    ...overrides,
  };
}
