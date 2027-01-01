/**
 * #2042 — an event page answers with its address read from the stored URL segments: its sport's
 * and its own, and the path built from both, for the page and for the page a retired one sends
 * readers on to.
 */
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { contestRulesLimits, EventPageOfferState, ContestType, Sport, SportStat, type EventPage, type EventPageOffer, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { toEventPageDto } from '../../../packages/core-api/src/mappers/event-pages.mapper';
import { contestTypeDefinitions, withTypeDefinition } from '../../support/contest-type-definitions';

const STAMP = new Date('2026-10-01T00:00:00.000Z');
const CURRENT: EventPage = { id: 'page-cw', sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend', displayOrder: 20, isActive: true, redirectTo: null, sportLeagueId: 'cw', sportLeagueName: 'Championship Weekend', sportLeagueCompetitionSlotId: 'conference-championships' };
const RETIRED: EventPage = {
  id: 'page-old', sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'conference-weekend', displayOrder: 30, isActive: false,
  redirectTo: { sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' },
  sportLeagueId: 'cw', sportLeagueName: 'Championship Weekend', sportLeagueCompetitionSlotId: 'conference-championships',
};
const OFFER: EventPageOffer = {
  id: 'tiered',
  eventPageId: CURRENT.id,
  template: withTypeDefinition({
    id: 'cw-tiered',
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    tiebreaker: null,
    scoring: TEST_SCORING,
    slots: [],
    sportLeagueId: 'cw',
    contestType: ContestType.TIERED,
    templateKey: 'cw-tiered',
    name: 'Championship Weekend Stars',
    description: 'Stars',
    sortOrder: 1,
    isDefault: true,
    active: true,
    rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
    maxEntriesPerSquad: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  }),
  sortOrder: 1,
  isPrimary: true,
};

/** The limits of a league with no weekly poll, as the page's service gives them. */
const RULES_LIMITS = contestRulesLimits(contestTypeDefinitions.allDefinitions(), null);

describe('toEventPageDto (#2042)', () => {
  it('answers a page with its stored segments and the path built from them, its sport\'s name, its sport league (#2050), and each offer\'s next slot with its own dates (null while undated) and whether it has started (#2623)', () => {
    const dto = toEventPageDto({
      page: CURRENT,
      offers: [{
        offer: OFFER, state: EventPageOfferState.OPEN, closesAt: STAMP, scoringProfile: null, rulesLimits: RULES_LIMITS,
        nextSlot: { seasonSlotId: 'cw-slot-2027', sportEventId: 'cw-2027', name: 'Conference Championships', weekName: null, championshipYear: 2027, startDate: STAMP, endDate: new Date('2026-10-02T00:00:00.000Z'), hasStarted: true },
      }, {
        offer: { ...OFFER, id: 'tiered-open-ended' }, state: EventPageOfferState.NOT_YET, closesAt: STAMP, scoringProfile: null, rulesLimits: RULES_LIMITS,
        nextSlot: { seasonSlotId: 'cw-slot-2028', sportEventId: 'cw-2028', name: 'Conference Championships', weekName: null, championshipYear: 2028, startDate: null, endDate: null, hasStarted: false },
      }],
    });

    expect([dto.sportName, dto.sportUrlSegment, dto.urlSegment, dto.path, dto.redirectTo, dto.sportLeagueName, dto.offers.map((offer) => [offer.nextSlot.seasonSlotId, offer.nextSlot.startDate, offer.nextSlot.endDate, offer.nextSlot.hasStarted])])
      .toEqual(['Football', 'football', 'championship-weekend', '/play/football/nfl/championship-weekend', null, 'Championship Weekend', [['cw-slot-2027', STAMP.toISOString(), '2026-10-02T00:00:00.000Z', true], ['cw-slot-2028', null, null, false]]]);
  });

  it('answers each offer\'s cutoff as given, and a composite-scored offer\'s scoring profile code with its weights in order, null for any other', () => {
    const profile = { code: 'NFL_STANDARD', weights: [{ stat: SportStat.PASSING_TOUCHDOWNS, points: 4, perUnits: 1 }, { stat: SportStat.PASSING_YARDS, points: 1, perUnits: 25 }] };
    const closesAt = new Date('2027-01-24T20:00:00.000Z');
    const nextSlot = { seasonSlotId: 'cw-slot-2027', sportEventId: 'cw-2027', name: 'Conference Championships', weekName: null, championshipYear: 2027, startDate: STAMP, endDate: null, hasStarted: false };

    const dto = toEventPageDto({
      page: CURRENT,
      offers: [
        { offer: OFFER, state: EventPageOfferState.OPEN, closesAt, scoringProfile: profile, rulesLimits: RULES_LIMITS, nextSlot },
        { offer: { ...OFFER, id: 'plain' }, state: EventPageOfferState.OPEN, closesAt, scoringProfile: null, rulesLimits: RULES_LIMITS, nextSlot },
      ],
    });

    expect(dto.offers.map((offer) => [offer.closesAt, offer.scoringProfile])).toEqual([['2027-01-24T20:00:00.000Z', profile], ['2027-01-24T20:00:00.000Z', null]]);
  });

  it('answers a retired page with the address of the page it sends readers on to, its sport\'s name and path included', () => {
    const dto = toEventPageDto({ page: RETIRED, offers: [] });

    expect(dto.redirectTo).toEqual({ sport: Sport.FOOTBALL, sportName: 'Football', sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend', path: '/play/football/nfl/championship-weekend' });
  });
});
