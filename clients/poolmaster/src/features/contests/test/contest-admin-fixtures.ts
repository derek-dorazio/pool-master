import { eventNameLabel } from '@poolmaster/contract/display-strings';
import { withCoverage } from './covered-slots';
import { ContestBoard, ContestEntryMethod, ContestEntryStatus, ContestOpening, ContestOpeningReason, ContestType, formatContestTypeName, TierSetKind } from '@poolmaster/contract';
import { sportContestTypes, sportPlay } from '@/test/sport-play';
import { RULES_LIMITS, SCORING_BOUNDS, tieredChoices } from '@/test/rules-bounds';
import type {
  FinishedContestDto,
  ContestConfigTemplateDto,
  ContestDetailDto,
  ContestEntryDetailDto,
  ContestEntrySummaryDto,
  MyContestEntryListResponse,
  MyContestEntrySummaryDto,
  ContestManagementDetailDto,
  ContestOfferingEventDto,
  ContestSportEventDto,
  CreateContestSetUpPresetDto,
  CreateContestSetUpResponse,
  CreateContestSetUpStartDto,
  CreateContestSetUpTypeDto,
  EffectiveTierDto,
  ErrorEnvelope,
  SelectionStateResponse,
  SportEventDto,
} from '@/lib/api';
import type { CheckTimes } from '@/lib/timed-read';

/** The set each contest type picks from, as the API's opening rows say it (#2054). */
export const FIXTURE_TIER_SET_KIND: Record<ContestType, TierSetKind | null> = {
  [ContestType.TIERED]: TierSetKind.FIELD,
  [ContestType.BUDGET_PICK]: TierSetKind.FIELD,
  [ContestType.RANDOM_DRAW]: null,
  [ContestType.PICK_EM]: null,
  [ContestType.BRACKET]: null,
  [ContestType.SURVIVOR]: null,
  [ContestType.SQUARES]: null,
  [ContestType.CLUTCH_CARD]: TierSetKind.PLAYER,
};

/** The board each contest type's contest names, as the contest answer says it (#4377). */
export const FIXTURE_BOARD: Record<ContestType, ContestBoard> = {
  [ContestType.TIERED]: ContestBoard.ROSTER,
  [ContestType.BUDGET_PICK]: ContestBoard.ROSTER,
  [ContestType.RANDOM_DRAW]: ContestBoard.ROSTER,
  [ContestType.PICK_EM]: ContestBoard.PICK_EM,
  [ContestType.BRACKET]: ContestBoard.BRACKET,
  [ContestType.SURVIVOR]: ContestBoard.SURVIVOR,
  [ContestType.SQUARES]: ContestBoard.SQUARES,
  [ContestType.CLUTCH_CARD]: ContestBoard.ROSTER,
};

/** How each contest type's entries are made, as the contest answer says it (#4377). */
export const FIXTURE_ENTRY_METHOD: Record<ContestType, ContestEntryMethod> = {
  [ContestType.TIERED]: ContestEntryMethod.LINEUP,
  [ContestType.BUDGET_PICK]: ContestEntryMethod.LINEUP,
  [ContestType.RANDOM_DRAW]: ContestEntryMethod.LINEUP,
  [ContestType.PICK_EM]: ContestEntryMethod.GAME_PICKS,
  [ContestType.BRACKET]: ContestEntryMethod.BRACKET,
  [ContestType.SURVIVOR]: ContestEntryMethod.GAME_PICKS,
  [ContestType.SQUARES]: ContestEntryMethod.BOXES,
  [ContestType.CLUTCH_CARD]: ContestEntryMethod.LINEUP,
};

/** Far enough ahead that "has not started" holds whatever day the suite runs. */
export const FUTURE_START = '2099-04-09T12:40:00.000Z';

/**
 * The API's contest openings for an event before it starts: every contest type its sport's seeded
 * templates offer, OPEN when it is contest-ready and NOT_YET otherwise. A test of a knockout under way
 * passes its own.
 */
export function openingsBeforeStart(
  event: Pick<SportEventDto, 'sport' | 'participantType' | 'scoringFamily'>,
  opening: ContestOpening = ContestOpening.OPEN,
): SportEventDto['contestOpenings'] {
  // The reason the API gives each: none when OPEN, the release wait when NOT_YET.
  const reason = opening === ContestOpening.OPEN ? null : opening === ContestOpening.NOT_YET ? ContestOpeningReason.EVENT_NOT_RELEASED : ContestOpeningReason.EVENT_STARTED;
  return sportContestTypes(event.sport).map((contestType) => ({ contestType, opening, tierSetKind: FIXTURE_TIER_SET_KIND[contestType], reason }));
}

/**
 * The API's contest openings for a knockout under way (#711): squares stay OPEN, every other
 * contest type is CLOSED.
 */
export function openingsUnderWay(
  event: Pick<SportEventDto, 'sport' | 'participantType' | 'scoringFamily'>,
): SportEventDto['contestOpenings'] {
  return sportContestTypes(event.sport).map((contestType) => ({
    contestType,
    opening: contestType === ContestType.SQUARES ? ContestOpening.OPEN : ContestOpening.CLOSED,
    tierSetKind: FIXTURE_TIER_SET_KIND[contestType],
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
    competitionCode: 'REGULAR', phase: 'REGULAR', matchFormat: 'FIELD',
  };
}

/**
 * A test's served events, each that names no openings given the ones an event before its start
 * has: OPEN when contest-ready, else NOT_YET; each that names no slot definitions its sport's test
 * slot (`sportSlotId`), and each that names no sport league its sport's test league
 * (`<SPORT>-league`), as every event the API sends names its own. Lets a page test's partial events stand in for
 * the API's; a test of a knockout under way names its own with `openingsUnderWay`.
 */
export function withEventOpenings<T>(response: T): T {
  const events = (response as { data?: { events?: LooseEvent[] } } | undefined)?.data?.events;
  if (!events) return response;
  return {
    ...(response as object),
    data: {
      ...(response as { data: object }).data,
      events: events.map((loose) => ({ slotDefinitionIds: [sportSlotId(loose.sport)], sportLeagueId: `${loose.sport}-league`, ...loose })).map((event) => (event.contestOpenings !== undefined ? event : {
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
    weekName: null,
    venue: 'Augusta National',
    location: 'Augusta, GA',
    status: 'SCHEDULED',
    startDate: FUTURE_START,
    endDate: null,
    roundCount: 4,
    participantCount: 89,
    salaryCap: 50_000,
    tierLayout: null,
    readinessStatus: 'CONTEST_ELIGIBLE',
    contestEligible: true,
    tiersLocked: true,
    tierSets: [],
    sportLeagueSeasonId: 'season-2099',
    slotDefinitionIds: [],
    championshipYear: 2099,
    sportLeagueId: '00000000-0000-4000-8000-000000000002',
    sportLeagueName: 'PGA Tour',
    ...sportPlay(overrides.sport ?? 'GOLF'),
    // The API answers it from the sport's definition; a test of a shoot-out sets it.
    playsMatches: false,
    isTestData: true,
    slots: [],
    autoLifecycleEnabled: true,
    tierCount: overrides.tierCount ?? 6,
    // The event's tiers hold 8 each: picks per tier up to 8 on as many tiers as it has.
    tieredRosterChoices: tieredChoices(overrides.tierCount ?? 6),
    // A commissioner's read: only a root admin's carries the admin counts (#1198).
    adminCounts: null,
    releaseChecks: null,
    releaseConsequence: null,
    nameSetBy: null,
    changeRefusal: null,
    factEntries: null,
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
    weekName: null,
    startDate: FUTURE_START,
    endDate: null,
    status: 'SCHEDULED',
    participantType: 'INDIVIDUAL',
    scoringFamily: 'STROKE_PLAY',
    tierSetSeasonSlotId: null,
    ...overrides,
  };
}

/**
 * A contest as a contest read gives it. Its `locksAt` is the API's lock and its `startsAt` the real
 * first start (#3079): unless a test names them, its first event's start, five minutes earlier for
 * the lock, as a lock profile seeds it from a timed start.
 */
/** A timed start's lock as the default lock profile seeds it: five minutes before. */
function fiveMinutesBefore(start: string | null | undefined): string | null {
  return start ? new Date(Date.parse(start) - 5 * 60_000).toISOString() : null;
}

/** An event's name as its two contract fields. */
function eventNameFieldsOf({ name, weekName }: ContestDetailDto['sportEvents'][number]): NonNullable<ContestDetailDto['eventName']> {
  return { name, weekName };
}

export function buildContest(overrides: Partial<ContestDetailDto> = {}): ContestDetailDto {
  const sportEvents = overrides.sportEvents ?? [buildContestSportEvent()];
  // The API's answer (#2881) for the contest as built, unless given: Open and undrawn. A test of
  // a contest whose start has passed says so with `entriesOpen: false`, as the API would.
  const entriesOpen = overrides.entriesOpen ?? ((overrides.status ?? 'DRAFT') === 'OPEN' && !overrides.drawnAt);
  const status = overrides.status ?? 'DRAFT';
  const championshipYear = overrides.championshipYear ?? 2026;
  return withCoverage({
    // As the API answers them for the contest's status (#4386).
    canOpen: status === 'DRAFT',
    canDelete: status === 'DRAFT',
    isBeingSetUp: status === 'DRAFT',
    resultsShown: status === 'ACTIVE' || status === 'COMPLETED',
    historyYear: status === 'COMPLETED' ? championshipYear : null,
    membersPick: true,
    board: FIXTURE_BOARD[overrides.contestType ?? ContestType.TIERED],
    entryMethod: FIXTURE_ENTRY_METHOD[overrides.contestType ?? ContestType.TIERED],
    picksPlayers: false,
    startsAt: 'startsAt' in overrides ? overrides.startsAt ?? null : sportEvents.at(0)?.startDate ?? null,
    locksAt: 'locksAt' in overrides ? overrides.locksAt ?? null : fiveMinutesBefore(sportEvents.at(0)?.startDate ?? null),
    // As the API names what a contest is played on: its one event, or its Season across several.
    eventName: 'eventName' in overrides ? overrides.eventName ?? null : sportEvents.length === 0 ? null : sportEvents.length > 1 ? { name: '2026', weekName: null } : eventNameFieldsOf(sportEvents[0]),
    id: 'contest-1',
    name: 'Masters One-and-Done',
    status: 'DRAFT',
    contestFormat: 'ROSTER',
    contestType: ContestType.TIERED,
    leagueId: 'league-1',
    entriesPerContest: null,
    sportEvents,
    sport: 'GOLF',
    sportUrlSegment: 'golf',
    drawnAt: null,
    isFull: false,
    canWithdraw: false,
    canManage: false,
    entryReminder: null,
    isPickingOver: false,
    myEntryIds: [],
    myFinishes: [],
    endsAt: null,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    ...overrides,
    entriesOpen,
    // The viewer cannot enter unless the test gives `entryRefusal: null`.
    entryRefusal: 'entryRefusal' in overrides ? overrides.entryRefusal ?? null : entriesOpen ? 'CONTEST_FULL' : 'ENTRIES_CLOSED',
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
    // The six tiers below, one pick from each.
    tierCount: 6,
    rosterSize: 6,
    games: { canEndTied: false, periods: null },
    leagueId: 'league-1',
    sportEvents: [
      {
        sportEventId: 'event-1',
        effectiveTiers: [buildTier(1, 8), buildTier(2, 12), buildTier(3, 14), buildTier(4, 16), buildTier(5, 18), buildTier(6, 21)],
        tieredRosterChoices: tieredChoices(6),
      },
    ],
    name: 'Masters One-and-Done',
    status: 'DRAFT',
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    configuration: {
      id: `config-${id}`,
      contestId: id,
      maxEntriesPerSquad: 1,
      contestType: ContestType.TIERED,
      picksPerTier: 1,
      countedScores: 4,
      scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } },
    },
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: null,
    scoringBounds: SCORING_BOUNDS,
    byeCountsAsWin: true,
    salaryCap: null,
    openBlockedBy: null,
    previewRefusal: null,
    squadsYetToEnter: [],
    nobodyHasEntered: false,
    // The API's answer for the fixture's status: a contest's rules change only in Set up.
    canEditRules: (overrides.status ?? 'DRAFT') === 'DRAFT',
    canChangeCoverage: true,
    canChangeBoxLimit: false,
    templateId: 'template-1',
    picksByTier: ([ContestType.TIERED, ContestType.CLUTCH_CARD] as ContestType[]).includes((overrides.configuration ?? { contestType: ContestType.TIERED }).contestType),
    ...overrides,
  };
}

export function buildContestEntry(overrides: Partial<ContestEntryDetailDto> = {}): ContestEntryDetailDto {
  return {
    id: 'entry-1',
    contestId: 'contest-1',
    squad: { id: 'team-1', name: 'Team One' },
    currentPick: null,
    currentSlotStatus: null,
    name: 'Entry 1',
    slots: [{ contestSeasonSlotId: 'contest-slot-event-1', status: 'SUBMITTED', editRefusal: 'LOCKED' as const }],
    shownSlotId: 'contest-slot-event-1',
    resultSlotIds: [],
    tiebreakerValue: null,
    picksCount: 6,
    createdAt: '2026-04-02T00:00:00.000Z',
    updatedAt: '2026-04-02T00:00:00.000Z',
    lineups: [],
    lineupValue: null,
    ...overrides,
  };
}

/** An entry as the contest's entry list answers it: its name and its team, nothing it holds. */
export function buildContestEntrySummary(overrides: Partial<ContestEntrySummaryDto> = {}): ContestEntrySummaryDto {
  return { id: 'entry-1', name: 'Entry 1', squad: { id: 'team-1', name: 'Team One' }, currentPick: null, currentSlotStatus: null, ...overrides };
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
    drawOpen: true,
    rosterSize: 3,
    status: 'LIVE',
    myEntryId: null,
    askedEntryHidden: false,
    entries: [],
    pickHistories: [],
    submitRefusal: null,
    selectionGroups: [],
    isComplete: false,
    ...overrides,
  };
}

type MockRead = ((options: Record<string, unknown>) => unknown) | undefined;
type ServedEvent = Pick<SportEventDto, 'id' | 'name' | 'weekName' | 'sport' | 'sportLeagueId' | 'slotDefinitionIds' | 'contestOpenings' | 'startDate'> & Partial<Pick<SportEventDto, 'championshipYear' | 'salaryCap' | 'readinessStatus' | 'tierCount' | 'tieredRosterChoices' | 'tierSets'>> & { endDate?: string | null };
type ServedTemplate = Pick<ContestConfigTemplateDto, 'id' | 'contestType' | 'sportLeagueId'> & Partial<Pick<ContestConfigTemplateDto, 'templateKey' | 'name' | 'description' | 'isDefault'>>;

type SetUpEvent = Pick<ServedEvent, 'id' | 'name' | 'weekName' | 'startDate'> & { endDate?: string | null };

/**
 * A start a contest of the type can be set up from on the event, as the API sends it (#4569):
 * covering the event as one slot named for the event, and suggesting the event's name and the
 * contest type.
 */
export function setUpStartFixture(event: SetUpEvent, contestType: ContestType, overrides: Partial<CreateContestSetUpStartDto> = {}): CreateContestSetUpStartDto {
  return {
    startingSlotId: `season-slot-${event.id}`,
    seasonSlotIds: [`season-slot-${event.id}`],
    label: eventNameLabel(event),
    suggestedName: `${eventNameLabel(event)} ${formatContestTypeName(contestType)}`,
    startsAt: event.startDate,
    endsAt: event.endDate ?? null,
    // Its games end with a winner and keep no periods unless a test says so.
    games: { canEndTied: false, periods: null },
    // Nobody counted, no tiers stated and no contest running on it unless a test says so.
    participantCount: null,
    tierSet: null,
    sameFormatRunning: [],
    ...overrides,
  };
}

/** A preset a contest of the type can be set up from, with these starts, as the API sends it (#4569). */
export function setUpPresetFixture(template: ServedTemplate, starts: CreateContestSetUpStartDto[]): CreateContestSetUpPresetDto {
  return { templateId: template.id, templateKey: template.templateKey ?? template.id, name: template.name ?? template.id, description: template.description ?? '', isDefault: template.isDefault ?? false, starts };
}

/**
 * A contest type on Set up as the API sends it (#4569): one a contest can be set up of, needing a
 * game where it is squares, with a preview and no contest running, unless a test says otherwise.
 * A test of one that waits names its `setUpRefusal` and no presets.
 */
export function setUpTypeFixture(contestType: ContestType, presets: CreateContestSetUpPresetDto[], overrides: Partial<CreateContestSetUpTypeDto> = {}): CreateContestSetUpTypeDto {
  return {
    contestType,
    setUpRefusal: null,
    existingContestId: null,
    needsGame: contestType === ContestType.SQUARES,
    previewRefusal: null,
    presets,
    ...overrides,
  };
}

/** The tiers a contest of the type picks from on a served event: its player set's for a Clutch Card, its field's for a tiered contest, and none for the rest. */
function tierSetOf(event: ServedEvent, contestType: ContestType): CreateContestSetUpStartDto['tierSet'] {
  const players = event.tierSets?.find((set) => set.setKind === TierSetKind.PLAYER);
  if (contestType === ContestType.CLUTCH_CARD) return players === undefined ? null : { tierCount: players.tierCount, tieredRosterChoices: players.tieredRosterChoices ?? [] };
  return contestType === ContestType.TIERED ? { tierCount: event.tierCount ?? 0, tieredRosterChoices: event.tieredRosterChoices ?? [] } : null;
}

/** What a contest type waits for on a served event, as the API answers it, or null when a contest of it can be set up now. */
function setUpRefusalOf(event: ServedEvent, contestType: ContestType, opening: ContestOpening): ContestOpeningReason | null {
  if (opening === ContestOpening.NOT_YET) return ContestOpeningReason.EVENT_NOT_RELEASED;
  // As the API answers it (#4378): a budget contest waits for its event's prices.
  return contestType === ContestType.BUDGET_PICK && event.salaryCap === null ? ContestOpeningReason.FIELD_NOT_PRICED : null;
}

/**
 * What a league can set up on one event (#2020, #3960, #4569) as the API would answer it for the
 * events and templates a test serves: a type for each template its event's slot read returns, while
 * the event opens to that type now or later. Read through the mocks' own implementations, so
 * deriving them records no call of either. The event is the read's own (`asked`,
 * `{ query: { sportEventId } }`), looked for in each of the sports' event lists, which
 * `eventSource` answers by sport: a test's own events, not an API read.
 */
export async function setUpServedFrom(
  { eventSource, listTemplates, sports, asked }: {
    eventSource: MockRead;
    listTemplates: MockRead;
    sports: readonly SportEventDto['sport'][];
    /** The set up read's options, `{ query: { sportEventId } }`: the one event served. */
    asked: unknown;
  },
): Promise<{ data: CreateContestSetUpResponse }> {
  const sportEventId = (asked as { query: { sportEventId: string } }).query.sportEventId;
  const event = await servedEvent({ eventSource, sports, sportEventId });
  const types = new Map<ContestType, CreateContestSetUpTypeDto>();
  if (event !== undefined) {
    const read = await listTemplates?.({ query: { sportLeagueId: event.sportLeagueId, slotDefinitionIds: event.slotDefinitionIds } }) as { data?: { templates?: ServedTemplate[] } } | undefined;
    // A template is one sport league's, and offered only on its own league's events: a test event
    // that names its league takes only that league's templates.
    for (const template of (read?.data?.templates ?? []).filter((each) => (event.sportLeagueId as string | undefined) === undefined || each.sportLeagueId === event.sportLeagueId)) {
      const { contestType } = template;
      const row = event.contestOpenings.find((each) => each.contestType === contestType);
      if (row === undefined || row.opening === ContestOpening.CLOSED) continue;
      const setUpRefusal = setUpRefusalOf(event, contestType, row.opening);
      const presets = setUpRefusal === null ? [setUpPresetFixture(template, [setUpStartFixture(event, contestType, { tierSet: tierSetOf(event, contestType) })])] : [];
      types.set(contestType, setUpTypeFixture(contestType, [...(types.get(contestType)?.presets ?? []), ...presets], { setUpRefusal }));
    }
  }
  return { data: { ...SET_UP_ANSWERED, contestTypes: [...types.values()], event: setUpEventFixture(sportEventId, event) } };
}

/** When a set up answer was made, before any event the fixtures serve, with nothing ahead to ask again for. */
export const SET_UP_ANSWERED: CheckTimes = { answeredAt: '2026-04-01T12:00:00.000Z', checkAgainAt: null };

/**
 * The event as the set up read names it (#3960): the served event's name, sport, start and year,
 * started only once its readiness says so. An event no list serves gets a placeholder name.
 */
export function setUpEventFixture(sportEventId: string, event: ServedEvent | undefined, overrides: Partial<ContestOfferingEventDto> = {}): ContestOfferingEventDto {
  return {
    sportEventId,
    name: event?.name ?? `Event ${sportEventId}`,
    weekName: event?.weekName ?? null,
    sport: event?.sport ?? 'GOLF',
    startDate: event?.startDate ?? '2099-04-09T12:00:00.000Z',
    championshipYear: event?.championshipYear ?? 2099,
    hasStarted: event?.readinessStatus === 'EVENT_STARTED',
    nextSlotName: null,
    ...overrides,
  };
}

/**
 * One event as the API's event read answers it (`getEvent`, #3960), for the events a test serves:
 * the event of that id in the first of the sports' event lists that holds it, with its openings.
 * Not found when none does.
 */
export async function eventServedFrom(
  { eventSource, sports, asked }: { eventSource: MockRead; sports: readonly SportEventDto['sport'][]; asked: unknown },
): Promise<{ data: { event: ServedEvent } } | { error: ErrorEnvelope; status: number }> {
  const sportEventId = (asked as { path: { eventId: string } }).path.eventId;
  const event = await servedEvent({ eventSource, sports, sportEventId });
  return event === undefined
    ? { error: { error: { code: 'SPORT_EVENT_NOT_FOUND', kind: 'NOT_FOUND', message: 'Event not found.' } }, status: 404 }
    : { data: { event } };
}

async function servedEvent(
  { eventSource, sports, sportEventId }: { eventSource: MockRead; sports: readonly SportEventDto['sport'][]; sportEventId: string },
): Promise<ServedEvent | undefined> {
  for (const sport of sports) {
    const served = withEventOpenings(await eventSource?.({ query: { sport } })) as { data?: { events?: ServedEvent[] } } | undefined;
    // A read that answers every sport alike serves each event under its own sport only.
    const event = (served?.data?.events ?? []).find((each) => each.sport === sport && each.id === sportEventId);
    if (event !== undefined) return event;
  }
  return undefined;
}

/**
 * The API's my-entries answer for these entries (#3317): one row per entry, in the order given. An
 * entry given `slots` is SUBMITTED once one of them is. Test data only: the web reads `status`.
 */
export function myContestEntriesData(
  entries: readonly (Pick<MyContestEntrySummaryDto, 'id' | 'name' | 'contestId'> & Partial<MyContestEntrySummaryDto> & { slots?: readonly { status: MyContestEntrySummaryDto['status'] }[] })[],
): MyContestEntryListResponse {
  return {
    entries: entries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      contestId: entry.contestId,
      status: entry.status ?? (entry.slots?.some((slot) => slot.status === ContestEntryStatus.SUBMITTED) ? ContestEntryStatus.SUBMITTED : ContestEntryStatus.DRAFT),
      openPickSlot: entry.openPickSlot ?? null,
      addEntryRefusal: 'addEntryRefusal' in entry ? entry.addEntryRefusal ?? null : 'TEAM_ENTRIES_USED',
    })),
    answeredAt: '2026-04-01T12:00:00.000Z',
    checkAgainAt: null,
  };
}

/** A finished contest on Manage contests' History, as `listYearFinishedContests` answers it. */
export function buildFinishedContest(overrides: Partial<FinishedContestDto> = {}): FinishedContestDto {
  return {
    id: overrides.contestId ?? 'contest-1',
    contestId: 'contest-1',
    name: 'Masters Tiers',
    sportLeagueName: 'PGA Tour',
    contestType: 'TIERED',
    completedAt: '2026-04-13T22:00:00.000Z',
    rankedEntryCount: 12,
    ...overrides,
  };
}
