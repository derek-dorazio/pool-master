/**
 * #2042 — an event page answers with its address read from the stored URL segments: its sport's
 * and its own, and the path built from both, for the page and for the page a retired one sends
 * readers on to.
 */
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { contestRulesLimits, EventPageOfferRefusal, EventPageOfferState, ContestType, Sport, SportStat, type EventPage, type EventPageOffer, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { toEventPageDto, toEventPageScoringProfileDto } from '../../../packages/core-api/src/mappers/event-pages.mapper';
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
      primaryOfferId: OFFER.id,
      offers: [{
        offer: OFFER, state: EventPageOfferState.OPEN, setUpRefusal: null, closesAt: STAMP, rulesLimits: RULES_LIMITS,
        nextSlot: { seasonSlotId: 'cw-slot-2027', sportEventId: 'cw-2027', name: 'Conference Championships', weekName: null, championshipYear: 2027, startDate: STAMP, endDate: new Date('2026-10-02T00:00:00.000Z'), hasStarted: true },
      }, {
        offer: { ...OFFER, id: 'tiered-open-ended' }, state: EventPageOfferState.NOT_YET, setUpRefusal: EventPageOfferRefusal.NOT_OPEN_YET, closesAt: STAMP, rulesLimits: RULES_LIMITS,
        nextSlot: { seasonSlotId: 'cw-slot-2028', sportEventId: 'cw-2028', name: 'Conference Championships', weekName: null, championshipYear: 2028, startDate: null, endDate: null, hasStarted: false },
      }],
    });

    expect([dto.sportName, dto.sportUrlSegment, dto.urlSegment, dto.path, dto.redirectTo, dto.sportLeagueName, dto.offers.map((offer) => [offer.nextSlot.seasonSlotId, offer.nextSlot.startDate, offer.nextSlot.endDate, offer.nextSlot.hasStarted])])
      .toEqual(['Football', 'football', 'championship-weekend', '/play/football/nfl/championship-weekend', null, 'Championship Weekend', [['cw-slot-2027', STAMP.toISOString(), '2026-10-02T00:00:00.000Z', true], ['cw-slot-2028', null, null, false]]]);
  });

  it('answers the page\'s primary offer by the id its view names, and each offer\'s cutoff and the reason it cannot be set up now, null for one that can', () => {
    const nextSlot = { seasonSlotId: 'cw-slot-2027', sportEventId: 'cw-2027', name: 'Conference Championships', weekName: null, championshipYear: 2027, startDate: STAMP, endDate: null, hasStarted: false };
    const shared = { closesAt: STAMP, rulesLimits: RULES_LIMITS, nextSlot };

    const dto = toEventPageDto({
      page: CURRENT,
      primaryOfferId: OFFER.id,
      offers: [
        { ...shared, offer: OFFER, state: EventPageOfferState.NOT_YET, setUpRefusal: EventPageOfferRefusal.NOT_OPEN_YET },
        { ...shared, offer: { ...OFFER, id: 'second', isPrimary: false }, state: EventPageOfferState.OPEN, setUpRefusal: null },
      ],
    });

    expect([dto.primaryOfferId, dto.offers.map((offer) => [offer.id, offer.setUpRefusal, offer.closesAt])]).toEqual(['tiered', [['tiered', 'NOT_OPEN_YET', STAMP.toISOString()], ['second', null, STAMP.toISOString()]]]);
  });

  it('answers a retired page with the address of the page it sends readers on to, its sport\'s name and path included', () => {
    const dto = toEventPageDto({ page: RETIRED, primaryOfferId: null, offers: [] });

    expect(dto.redirectTo).toEqual({ sport: Sport.FOOTBALL, sportName: 'Football', sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend', path: '/play/football/nfl/championship-weekend' });
  });

  it('answers a scoring profile\'s code, its weights in the order given and the leagues that use it', () => {
    const weights = [{ stat: SportStat.PASSING_TOUCHDOWNS, points: 4, perUnits: 1 }, { stat: SportStat.PASSING_YARDS, points: 1, perUnits: 25 }];

    expect(toEventPageScoringProfileDto({ profile: { code: 'NFL_STANDARD', weights }, sportLeagueNames: ['NFL', 'College Football'] }))
      .toEqual({ code: 'NFL_STANDARD', weights, sportLeagueNames: ['NFL', 'College Football'] });
  });
});
