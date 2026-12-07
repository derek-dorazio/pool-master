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
      configuration: { contestType: 'SQUARES', maxSquaresPerEntry: 10, maxEntriesPerSquad: 1 },
      rulesLimits: RULES_LIMITS,
      fixedEntryLimit: 1,
      scoring: { scoringDefinition: 'SQUARES_PERIOD_WIN' },
      scoringBounds: SCORING_BOUNDS,
      tiebreaker: null,
    },
    sortOrder: 1,
    isPrimary: false,
    state: 'OPEN',
    waitingFor: null,
    nextSlot: { seasonSlotId: `season-slot-${templateKey}`, sportEventId: `event-${templateKey}`, name: 'NFL Playoffs', weekName: null, championshipYear: 2027, startDate: '2027-01-09T18:00:00.000Z', endDate: null, hasStarted: false },
    closesAt: '2027-01-09T18:00:00.000Z',
    scoringProfile: null,
    ...overrides,
  };
}

/** Championship Weekend as the API sends it: its bracket still to open, its squares open. */
export function championshipWeekendFixture(overrides: Partial<EventPageDto> = {}): EventPageDto {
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
    sportLeagueCompetitionSlotId: 'slot-conference',
    offers: [
      offerFixture('nfl-bracket-doubling', {
        isPrimary: true,
        state: 'NOT_YET',
        sortOrder: 2,
        nextSlot: { seasonSlotId: 'season-slot-cw', sportEventId: 'event-cw', name: 'NFL Playoffs', weekName: null, championshipYear: 2027, startDate: '2027-01-24T20:00:00.000Z', endDate: null, hasStarted: false },
      }),
      offerFixture('nfl-squares', { sortOrder: 3 }),
    ],
    ...overrides,
  };
}
