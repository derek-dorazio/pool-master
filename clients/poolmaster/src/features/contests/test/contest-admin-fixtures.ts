import { withCoverage } from './covered-slots';
import { ContestOpening, ContestOpeningReason, ContestType, eventSportDefinition } from '@poolmaster/shared/domain';
import { sportPlay } from '@/test/sport-play';
import { RULES_LIMITS, SCORING_BOUNDS, tieredChoices } from '@/test/rules-bounds';
import type {
  ContestConfigTemplateDto,
  ContestDto,
  ContestEntryDto,
  ContestManagementDetailDto,
  ContestSportEventDto,
  EffectiveTierDto,
  SelectionStateResponse,
  SportEventDto,
} from '@/lib/api';

/** Far enough ahead that "has not started" holds whatever day the suite runs. */
export const FUTURE_START = '2099-04-09T12:40:00.000Z';

/**
 * The API's contest openings for an event before it starts: every contest type its definition
 * offers, OPEN when it is contest-ready and NOT_YET otherwise. A test of a knockout under way
 * passes its own.
 */
export function openingsBeforeStart(
  event: Pick<SportEventDto, 'sport' | 'participantType' | 'scoringFamily'>,
  opening: ContestOpening = ContestOpening.OPEN,
): SportEventDto['contestOpenings'] {
  // The reason the API gives each: none when OPEN, the release wait when NOT_YET.
  const reason = opening === ContestOpening.OPEN ? null : opening === ContestOpening.NOT_YET ? ContestOpeningReason.EVENT_NOT_RELEASED : ContestOpeningReason.EVENT_STARTED;
  return eventSportDefinition(event).contestTypes.map((contestType) => ({ contestType, opening, reason }));
}

/**
 * The API's contest openings for a knockout under way (#711): squares stay OPEN, every other
 * contest type is CLOSED.
 */
export function openingsUnderWay(
  event: Pick<SportEventDto, 'sport' | 'participantType' | 'scoringFamily'>,
): SportEventDto['contestOpenings'] {
  return eventSportDefinition(event).contestTypes.map((contestType) => ({
    contestType,
    opening: contestType === ContestType.SQUARES ? ContestOpening.OPEN : ContestOpening.CLOSED,
    reason: contestType === ContestType.SQUARES ? null : ContestOpeningReason.EVENT_STARTED,
  }));
}

type LooseEvent = { sport: SportEventDto['sport']; participantType?: SportEventDto['participantType']; scoringFamily?: SportEventDto['scoringFamily']; contestEligible?: boolean; contestOpenings?: unknown; slotDefinitionIds?: string[] };

/** The slot definition a test event of the sport plays unless it names its own (#2010): one per sport. */
export function sportSlotId(sport: SportEventDto['sport']): string {
  return `slot-${sport}`;
}

/** The slot definition of a test week of games, which a week's templates cover. */
export const WEEK_SLOT_ID = 'slot-week';

/** A slot definition a test template covers, as the API sends it (#2010). */
export function templateSlotFixture(id: string): ContestConfigTemplateDto['slots'][number] {
  return {
    id, key: id.toUpperCase().replace(/-/g, '_'), name: null, slotKind: id === WEEK_SLOT_ID ? 'WEEK' : 'TOURNAMENT', weekNumber: null,
    sportLeagueCompetitionId: 'competition-regular', competitionCode: 'REGULAR', competitionOrderIndex: 1, phase: 'REGULAR', matchFormat: 'FIELD',
  };
}

/**
 * A list-events answer with each event that names no openings given the ones an event before its
 * start has: OPEN when contest-ready, else NOT_YET, and each that names no slot definitions its
 * sport's test slot (`sportSlotId`). Lets a page test's partial events stand in for
 * the API's; a test of a knockout under way names its own with `openingsUnderWay`.
 */
export function withEventOpenings<T>(response: T): T {
  const events = (response as { data?: { events?: LooseEvent[] } } | undefined)?.data?.events;
  if (!events) return response;
  return {
    ...(response as object),
    data: {
      ...(response as { data: object }).data,
      events: events.map((loose) => ({ slotDefinitionIds: [sportSlotId(loose.sport)], ...loose })).map((event) => (event.contestOpenings !== undefined ? event : {
        ...event,
        contestOpenings: openingsBeforeStart(
          { ...sportPlay(event.sport), sport: event.sport, ...(event.participantType && { participantType: event.participantType }), ...(event.scoringFamily && { scoringFamily: event.scoringFamily }) },
          event.contestEligible === false ? ContestOpening.NOT_YET : ContestOpening.OPEN,
        ),
      })),
    },
  } as T;
}

export function buildSportEvent(overrides: Partial<SportEventDto> = {}): SportEventDto {
  const event: Omit<SportEventDto, 'contestOpenings'> = {
    id: 'event-1',
    providerMappings: [],
    providerName: null,
    sport: 'GOLF',
    sportUrlSegment: 'golf',
    name: 'The Masters',
    venue: 'Augusta National',
    location: 'Augusta, GA',
    status: 'SCHEDULED',
    startDate: FUTURE_START,
    endDate: null,
    roundCount: 4,
    participantCount: 89,
    pricing: { platformPricingProfileId: '00000000-0000-4000-8000-0000000000b2', salaryCap: 50000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 },
    tierLayout: null,
    readinessStatus: 'CONTEST_ELIGIBLE',
    readinessReasons: [],
    contestEligible: true,
    tiersLocked: true,
    tierSets: [],
    sportLeagueSeasonId: 'season-2099',
    slotDefinitionIds: [],
    championshipYear: 2099,
    sportLeagueId: '00000000-0000-4000-8000-000000000002',
    ...sportPlay(overrides.sport ?? 'GOLF'),
    // The API answers it from the sport's definition; a test of a shoot-out sets it.
    playsMatches: false,
    isTestData: true,
    slots: [],
    autoLifecycleEnabled: true,
    tierCount: overrides.tierCount ?? 6,
    // The event's tiers hold 8 each: picks per tier up to 8 on as many tiers as it has.
    tieredRosterChoices: tieredChoices(Array.from({ length: overrides.tierCount ?? 6 }, () => 8)),
    // A commissioner's read: only a root admin's carries the admin counts (#1198).
    adminCounts: null,
    releaseChecks: null,
    lastAutoReleaseCheck: null,
    syncKinds: [],
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    ...overrides,
  };
  return {
    ...event,
    contestOpenings: overrides.contestOpenings
      ?? openingsBeforeStart(event, event.contestEligible ? ContestOpening.OPEN : ContestOpening.NOT_YET),
  };
}

/** One event of a contest, as a contest read names it: the first event, not started. */
export function buildContestSportEvent(
  overrides: Partial<ContestSportEventDto> = {},
): ContestSportEventDto {
  const sportEventId = overrides.sportEventId ?? 'event-1';
  return {
    sportEventId,
    name: 'The Masters',
    startDate: FUTURE_START,
    endDate: null,
    status: 'SCHEDULED',
    participantType: 'INDIVIDUAL',
    scoringFamily: 'STROKE_PLAY',
    ...overrides,
  };
}

/**
 * A contest as a contest read gives it. Its `startsAt` is the API's computed cutoff (#2015): unless
 * a test names one, its first event's start, as the API answers for an event with no scheduled games.
 */
export function buildContest(overrides: Partial<ContestDto> = {}): ContestDto {
  const sportEvents = overrides.sportEvents ?? [buildContestSportEvent()];
  return withCoverage({
    startsAt: 'startsAt' in overrides ? overrides.startsAt : sportEvents.at(0)?.startDate ?? null,
    id: 'contest-1',
    name: 'Masters One-and-Done',
    status: 'DRAFT',
    contestFormat: 'ROSTER',
    contestType: ContestType.TIERED,
    leagueId: 'league-1',
    entriesPerContest: null,
    sportEvents,
    sport: 'GOLF',
    entryCount: 0,
    enteredSquadCount: 0,
    allEntryCount: 0,
    myEntryIds: [],
    ...overrides,
  });
}

export function buildTier(tierNumber: number, golferCount: number): EffectiveTierDto {
  return {
    tierKey: `tier-${tierNumber}`,
    tierNumber,
    assignments: Array.from({ length: golferCount }, (_, index) => ({
      sportEventParticipantId: `sep-${tierNumber}-${index}`,
      participantId: `golfer-${tierNumber}-${index}`,
      tierOrderIndex: index,
      price: null,
    })),
  };
}

export function buildManagedContest(
  overrides: Partial<ContestManagementDetailDto> = {},
): ContestManagementDetailDto {
  const id = overrides.id ?? 'contest-1';
  return {
    id,
    tiebreaker: null,
    leagueId: 'league-1',
    sportEvents: [
      {
        sportEventId: 'event-1',
        effectiveTiers: [buildTier(1, 8), buildTier(2, 12), buildTier(3, 14), buildTier(4, 16), buildTier(5, 18), buildTier(6, 21)],
        tieredRosterChoices: tieredChoices([8, 12, 14, 16, 18, 21]),
      },
    ],
    name: 'Masters One-and-Done',
    status: 'DRAFT',
    cupWeight: 'NORMAL',
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    configuration: {
      id: `config-${id}`,
      contestId: id,
      maxEntriesPerSquad: 1,
      contestType: ContestType.TIERED,
      picksPerTier: 1,
      countedScores: 4,
    },
    rulesLimits: RULES_LIMITS,
    scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } },
    scoringBounds: SCORING_BOUNDS,
    salaryCap: null,
    openBlockedBy: null,
    ...overrides,
  };
}

export function buildContestEntry(overrides: Partial<ContestEntryDto> = {}): ContestEntryDto {
  return {
    id: 'entry-1',
    contestId: 'contest-1',
    squadId: 'team-1',
    squadName: 'Team One',
    entryNumber: 1,
    name: 'Entry 1',
    slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'SUBMITTED', submittedAt: '2026-04-03T00:00:00.000Z' }],
    picksCount: 6,
    createdAt: '2026-04-02T00:00:00.000Z',
    updatedAt: '2026-04-02T00:00:00.000Z',
    ...overrides,
  };
}

/** A contest's room as the commissioner reads it, no entry named: what the draw state comes from. */
export function buildSelectionState(overrides: Partial<SelectionStateResponse> = {}): SelectionStateResponse {
  return {
    tiebreaker: null,
    contestId: 'contest-1',
    contestName: 'Masters Sweepstake',
    sportEventId: 'event-1',
    acceptsPicks: true,
    contestType: ContestType.RANDOM_DRAW,
    drawnAt: null,
    isCommissioner: true,
    rosterSize: 3,
    status: 'LIVE',
    myEntryId: null,
    entries: [],
    pickHistories: [],
    availableParticipantIds: [],
    selectionGroups: [],
    isComplete: false,
    ...overrides,
  };
}
