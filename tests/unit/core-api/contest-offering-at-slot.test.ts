/**
 * A template's offering on one Season slot, and the league's contest already on it: what an
 * event page's Start shows, View for that contest or Set up. A contest is "on" an offering when it
 * covers exactly the offering's slots, never because it shares the offering's event.
 */
import { expect } from '@jest/globals';
import {
  alreadyRunningContest,
  ContestStatus,
  ContestType,
  LeaguePhase,
  ParticipantType,
  ScoringFamily,
  Sport,
  MatchFormat,
  ScoringDefinition,
  SeasonSlotStatus,
  SeriesFormat,
  SlotKind,
  SlotPairing,
  SportEventStatus,
  TemplateCoverageMode,
  type Contest,
  type ContestConfigTemplate,
  type ContestTemplateSlot,
} from '@poolmaster/shared/domain';
import {
  offeringAtSlot,
  offeringsOf,
  type OfferableEvent,
  type OfferableSeasonSlot,
} from '../../../packages/core-api/src/modules/contest-management/offerings';
import { ContestManagementService, type ContestCreateSportEventState, type ContestManagementServiceDeps } from '../../../packages/core-api/src/modules/contest-management/service';
import { buildContest } from '../../factories';
import { testRules } from '../../support/rules-configuration';
import { InMemorySportEvents, NO_BRACKET_SEATS } from '../../support/in-memory-sport-events';
import { fakeContestConfigTemplateRepo, fakeContestConfigurationRepo, fakeContestRepo } from '../../support/repo-fakes';
import { stubInstance } from '../../support/stub-instance';
import { platinumEntitlements } from '../../support/plan-entitlements';
import { testDomainEvents } from '../../support/domain-events';
import { createContestSportEventReader } from '../../../packages/core-api/src/modules/contest-management/contest-sport-event-reader';
import { SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';

const NOW = new Date('2027-01-05T12:00:00.000Z');
const NFL = 'sport-league-nfl';
const SEASON = 'season-2026';
const PLAYOFFS = 'event-nfl-playoffs';

function definition(id: string, name: string, slotKind: SlotKind, competitionOrderIndex: number): ContestTemplateSlot {
  return {
    id,
    key: id.toUpperCase(),
    name,
    slotKind,
    weekNumber: null,
    sportLeagueCompetitionId: 'playoffs',
    competitionCode: 'PLAYOFFS',
    competitionOrderIndex,
    phase: LeaguePhase.POSTSEASON,
    matchFormat: MatchFormat.HEAD_TO_HEAD,
  };
}

const WILD_CARD = definition('wild-card', 'Wild Card', SlotKind.QUARTERFINAL, 0);
const CHAMPIONSHIP = definition('championship', 'Championship Weekend', SlotKind.SEMIFINAL, 1);
const SUPER_BOWL = definition('super-bowl', 'Super Bowl', SlotKind.FINAL, 2);

const CLUTCH_SCORING: ContestConfigTemplate['scoring'] = { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} };

function template(id: string, contestType: ContestType, coverageMode: TemplateCoverageMode, slots: ContestTemplateSlot[]): ContestConfigTemplate {
  return {
    id,
    createdAt: NOW,
    updatedAt: NOW,
    sportLeagueId: NFL,
    coverageMode,
    slots,
    contestType,
    templateKey: id,
    name: id,
    description: '',
    sortOrder: 0,
    isDefault: true,
    active: true,
    rules: testRules(ContestType.CLUTCH_CARD),
    maxEntriesPerSquad: 1,
    scoring: CLUTCH_SCORING,
    tiebreaker: null,
  };
}

/** The whole-playoff Clutch Card, and the Super Bowl's alone: two setups on one event. */
const WHOLE_PLAYOFF = template('clutch-whole-playoff', ContestType.CLUTCH_CARD, TemplateCoverageMode.ALL_LISTED, [WILD_CARD, CHAMPIONSHIP, SUPER_BOWL]);
const SUPER_BOWL_CARD = template('clutch-super-bowl', ContestType.CLUTCH_CARD, TemplateCoverageMode.ONE_SLOT, [SUPER_BOWL]);
const ROUND_PICK_EM = template('pick-em-round', ContestType.PICK_EM, TemplateCoverageMode.FROM_SLOT, [WILD_CARD, CHAMPIONSHIP, SUPER_BOWL]);

function seasonSlot(slotDefinition: ContestTemplateSlot, daysAhead: number): OfferableSeasonSlot {
  return {
    slot: {
      id: `slot-${slotDefinition.id}`,
      slotDefinitionId: slotDefinition.id,
      key: slotDefinition.key,
      slotKind: slotDefinition.slotKind,
      weekNumber: null,
      name: slotDefinition.name,
      startsAt: new Date(NOW.getTime() + daysAhead * 86_400_000),
      endsAt: null,
      locksAt: new Date(NOW.getTime() + daysAhead * 86_400_000),
      status: SeasonSlotStatus.SCHEDULED,
      statusSetAt: null,
      seriesFormat: SeriesFormat.SINGLE_GAME,
      seriesGames: 1,
      pairing: SlotPairing.FIXED,
      isTestData: false,
      label: null,
      window: null,
    },
    sportLeagueId: NFL,
    sportLeagueSeasonId: SEASON,
    seasonCompetitionId: 'season-playoffs',
    sportEventId: PLAYOFFS,
  };
}

const SLOTS = [seasonSlot(WILD_CARD, 5), seasonSlot(CHAMPIONSHIP, 19), seasonSlot(SUPER_BOWL, 33)];
const PLAYOFF_EVENT: OfferableEvent = { id: PLAYOFFS, status: SportEventStatus.SCHEDULED, startDate: SLOTS[0].slot.startsAt as Date, participantCount: 14, playsMatches: true };

function offerings(templates: ContestConfigTemplate[]) {
  return offeringsOf(templates, SLOTS, new Map([[PLAYOFFS, PLAYOFF_EVENT]]), new Map(), NOW);
}

function contest(id: string, contestType: ContestType, coveredSeasonSlotIds: string[]): Contest {
  return buildContest({ id, leagueId: 'league-1', contestType, coveredSeasonSlotIds, sportEventIds: [PLAYOFFS], status: ContestStatus.OPEN });
}

describe('offeringAtSlot', () => {
  it('takes the template\'s offering starting on the slot, not another of the same template', () => {
    const offering = offeringAtSlot(offerings([ROUND_PICK_EM]), ROUND_PICK_EM.id, 'slot-championship');

    expect(offering?.startingSlotId).toBe('slot-championship');
    expect(offering?.seasonSlotIds).toEqual(['slot-championship', 'slot-super-bowl']);
  });

  it('takes an all-listed template\'s one offering on the event when the slot is a later one it covers', () => {
    const offering = offeringAtSlot(offerings([WHOLE_PLAYOFF]), WHOLE_PLAYOFF.id, 'slot-super-bowl');

    expect(offering?.seasonSlotIds).toEqual(['slot-wild-card', 'slot-championship', 'slot-super-bowl']);
  });

  it('finds nothing for a slot the template does not cover, or another template\'s offering', () => {
    const all = offerings([SUPER_BOWL_CARD, ROUND_PICK_EM]);

    expect(offeringAtSlot(all, SUPER_BOWL_CARD.id, 'slot-wild-card')).toBeNull();
    expect(offeringAtSlot(all, 'template-elsewhere', 'slot-super-bowl')).toBeNull();
  });
});

describe('alreadyRunningContest', () => {
  it('does not take a whole-playoff contest for the Super Bowl\'s, though both are on the playoffs event', () => {
    const wholePlayoff = contest('contest-whole', ContestType.CLUTCH_CARD, ['slot-wild-card', 'slot-championship', 'slot-super-bowl']);

    expect(alreadyRunningContest([wholePlayoff], { contestType: ContestType.CLUTCH_CARD, seasonSlotIds: ['slot-super-bowl'] })).toBeNull();
  });

  it('takes a contest of the same type on exactly the slots, in any order, and not one of another type', () => {
    const pickEm = contest('contest-pick-em', ContestType.PICK_EM, ['slot-super-bowl', 'slot-championship']);
    const card = contest('contest-card', ContestType.CLUTCH_CARD, ['slot-super-bowl', 'slot-championship']);

    expect(alreadyRunningContest([pickEm, card], { contestType: ContestType.CLUTCH_CARD, seasonSlotIds: ['slot-championship', 'slot-super-bowl'] })?.id).toBe('contest-card');
  });

  it('does not take a contest on fewer or more slots than the target, so a later starting week is another contest', () => {
    const fromWeekOne = contest('contest-week-1', ContestType.SURVIVOR, ['slot-wild-card', 'slot-championship', 'slot-super-bowl']);

    expect(alreadyRunningContest([fromWeekOne], { contestType: ContestType.SURVIVOR, seasonSlotIds: ['slot-championship', 'slot-super-bowl'] })).toBeNull();
    expect(alreadyRunningContest([fromWeekOne], { contestType: ContestType.SURVIVOR, seasonSlotIds: ['slot-wild-card', 'slot-championship', 'slot-super-bowl', 'slot-pro-bowl'] })).toBeNull();
  });

  it('takes a squares contest only on the same Game when the target names one, and on any Game of the slots when it names none, as an offering does', () => {
    const onGameOne = buildContest({ ...contest('contest-squares', ContestType.SQUARES, ['slot-super-bowl']), squaresGame: { sportEventRoundMatchGameId: 'game-1' } });

    expect(alreadyRunningContest([onGameOne], { contestType: ContestType.SQUARES, seasonSlotIds: ['slot-super-bowl'], sportEventRoundMatchGameId: 'game-1' })?.id).toBe('contest-squares');
    expect(alreadyRunningContest([onGameOne], { contestType: ContestType.SQUARES, seasonSlotIds: ['slot-super-bowl'], sportEventRoundMatchGameId: 'game-2' })).toBeNull();
    expect(alreadyRunningContest([onGameOne], { contestType: ContestType.SQUARES, seasonSlotIds: ['slot-super-bowl'] })?.id).toBe('contest-squares');
  });
});

describe('ContestManagementService.offeringAtSlot', () => {
  function service(leagueContests: Contest[], templates: ContestConfigTemplate[] = [WHOLE_PLAYOFF, SUPER_BOWL_CARD]) {
    // The event store behind the reader holds nothing: the two reads offerings make answer the playoffs.
    const store = new InMemorySportEvents();
    const reader = createContestSportEventReader({
      sportEvents: store.sportEventRepo(),
      field: store.fieldRepo(),
      tiers: store.tierRepo(),
      valuations: store.valuationRepo(),
      playerSets: { findBuiltSlotIds: async () => new Set<string>() },
      matches: store.matchRepo(),
      rounds: store.roundRepo(),
      seats: { ...NO_BRACKET_SEATS.seats, findForEvent: async () => null },
    });
    const deps = {
      contests: fakeContestRepo({ findCurrentByLeague: jest.fn(async (_leagueId: string, _now: Date) => leagueContests) }),
      configTemplates: fakeContestConfigTemplateRepo({
        findById: jest.fn(async (id: string) => templates.find((each) => each.id === id) ?? null),
        findActiveOfLeague: jest.fn(async (_sportLeagueId: string) => templates),
      }),
      configurations: fakeContestConfigurationRepo(),
      tiers: stubInstance(SportEventTierService, {}),
      seasons: {
        findCurrentSeasonSlots: jest.fn(async (_slotDefinitionIds: readonly string[]) => SLOTS),
        findEventSlotTeams: jest.fn(async () => new Map()),
        findCoverableSlots: jest.fn(),
      },
      sportEventReader: {
        ...reader,
        findByIds: jest.fn(async (_sportEventIds: readonly string[]): Promise<ContestCreateSportEventState[]> => [{
          ...PLAYOFF_EVENT, sport: Sport.FOOTBALL, sportLeagueId: NFL, sportLeagueSeasonId: SEASON, championshipYear: 2026,
          slotDefinitionIds: SLOTS.map((row) => row.slot.slotDefinitionId), participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD,
        }]),
        findSlots: jest.fn(async () => new Map([[PLAYOFFS, SLOTS.map((row) => row.slot)]])),
      },
      cups: { ensureCups: async () => undefined },
      planEntitlements: platinumEntitlements(),
      clutchCardOffering: { findOfferingLeagueIds: jest.fn(async (ids: readonly string[]) => new Set(ids)), findOfferedScoringProfileIds: async () => new Map<string, string>() },
      polls: { findPollRankCounts: async () => new Map<string, number>(), findPollRankCountOfSeason: async () => null },
      championshipYears: { findClosedYears: async () => [] },
      domainEvents: testDomainEvents(),
      now: () => NOW,
    } satisfies ContestManagementServiceDeps;
    return { deps, service: new ContestManagementService(deps) };
  }

  it('lets a league with a whole-playoff Clutch Card still set up the Super Bowl\'s', async () => {
    const { deps, service: management } = service([contest('contest-whole', ContestType.CLUTCH_CARD, ['slot-wild-card', 'slot-championship', 'slot-super-bowl'])]);

    const read = await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' });

    expect(read.offering?.seasonSlotIds).toEqual(['slot-super-bowl']);
    expect(read.existingContestId).toBeNull();
    expect(deps.configTemplates.findActiveOfLeague).toHaveBeenCalledWith(NFL);
    expect(deps.contests.findCurrentByLeague).toHaveBeenCalledWith('league-1', NOW);
  });

  it('names the league\'s contest on exactly the offering\'s slots', async () => {
    const { service: management } = service([contest('contest-sb', ContestType.CLUTCH_CARD, ['slot-super-bowl'])]);

    const read = await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-super-bowl' });

    expect(read.existingContestId).toBe('contest-sb');
  });

  it('answers no offering and no contest for a template it cannot find or one with no offering on the slot, reading no contests', async () => {
    const { deps, service: management } = service([contest('contest-sb', ContestType.CLUTCH_CARD, ['slot-super-bowl'])]);

    expect(await management.offeringAtSlot({ leagueId: 'league-1', templateId: 'template-gone', seasonSlotId: 'slot-super-bowl' })).toEqual({ offering: null, existingContestId: null });
    expect(await management.offeringAtSlot({ leagueId: 'league-1', templateId: SUPER_BOWL_CARD.id, seasonSlotId: 'slot-wild-card' })).toEqual({ offering: null, existingContestId: null });
    expect(deps.contests.findCurrentByLeague).not.toHaveBeenCalled();
  });
});
