import {
  ADMIN_OVERRIDE_FACT_SUBJECTS,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRemoval,
  AdminOverrideStatus,
  AdminOverrideSubject,
  PeriodKind,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderCode,
  type EventSyncKind,
  type AdminOverrideStoredValue,
  ProviderSyncKind,
  ProviderSyncStart,
  StartPrecision,
  type SeasonScheduleState,
  SeasonSlotStatus,
  type AdminOverrideFactAt,
  type AdminOverrideRecord,
  type AutomaticResettle,
  type StandingAdminOverride,
  SportStat,
  SportEventParticipantStatus,
  SportEventStatus,
  type ParticipantStatus,
  type StartWithPrecision,
  type AdminOverrideScope,
  AdminOverrideLockScope,
  MatchStatus,
} from '@poolmaster/shared/domain';
import type { ListedStandingAdminOverride, EventSlotState, SubjectAdminOverride } from '@poolmaster/shared/db';
import { AdminEntryRefusal, decideAdminEntry } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { AdminOverrideActions, AdminOverrideFeedReturn, storedFactAccesses, type AdminOverrideFactAccess, type AdminOverrideFeedReturnOf } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-actions';
import { AdminOverridePlaces } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-places';
import { AdminOverrideOffers } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-offers';
import { ADMIN_OVERRIDE_FACT_POLICIES, AdminOverridePolicy, periodsThatDiffer, type FieldRowPlace, type ParticipantName, type SideFinalScore, type SidePeriodScore, type RaceResult, type StrokePlayRound, type WeekPollRank } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { factAt, namedAt, NAMED_PLACE_OWNERS, STANDING_LEAGUE, type OverrideFixture } from '../../support/standing-overrides';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { buildSportEvent } from '../../factories';
import { syncFindingActionDefinitions } from '../../support/sync-finding-definitions';

// What a root admin does with an override after entering it (#3281), and the one decision of the
// entry itself: cases A1 to A6 and R1 to R3 of domain-model-conventions-rules §17 *A fed value and
// an admin's override*.

const KICKOFF = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];
const PERIODS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];
const AT = new Date('2027-01-12T18:00:00Z');
/** When the feed last sent the value a correction held out. */
const HELD_AT = new Date('2027-01-12T09:00:00Z');
const quarters = (...scores: number[]): SidePeriodScore[] => scores.map((score, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score }));
const timedAt = (iso: string): StartWithPrecision => ({ at: new Date(iso), precision: StartPrecision.DATE_TIME });

/** Where the tests' overrides stand: side 1 of a Game, the Game itself, or an Event Field row. */
const SIDE_ONE = { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 } as const;
const STAT_ONE = { subject: AdminOverrideSubject.GAME_PLAYER_STAT, sportEventId: 'event-1', gameId: 'game-1', participantId: 'player-1', stat: SportStat.POINTS } as const;
const GAME_ONE = { subject: AdminOverrideSubject.GAME, sportEventId: 'event-1', gameId: 'game-1' } as const;
const FIELD_ROW_ONE = { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: 'event-1', sportEventParticipantId: 'field-row-1' } as const;
const SEASON_ONE = { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' } as const;
const PARTICIPANT_ONE = { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: 'league-1', participantId: 'participant-1' } as const;
const VALUATION_ONE = { subject: AdminOverrideSubject.SLOT_VALUATION, sportEventId: 'event-1', sportEventParticipantId: 'field-row-1', seasonSlotId: 'slot-1', valuationId: 'valuation-1' } as const;
const EVENT_ONE = { subject: AdminOverrideSubject.EVENT, sportEventId: 'event-1', sportLeagueId: 'league-1' } as const;

function record(overrides: OverrideFixture<AdminOverrideRecord> = {}): AdminOverrideRecord {
  return {
    id: 'override-1',
    fact: AdminOverrideFact.GAME_PERIOD_SCORES,
    kind: AdminOverrideKind.CORRECTION,
    status: AdminOverrideStatus.OPEN,
    subjectId: 'side-result-1',
    where: SIDE_ONE,
    enteredByUserId: 'admin-1',
    enteredBy: { id: 'admin-1', firstName: 'Ada', lastName: 'Admin', username: 'ada', email: 'ada@example.test' },
    enteredAt: new Date('2027-01-10T12:00:00Z'),
    note: 'Scoring change announced by the league',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    closeReason: null,
    closedValue: null,
    ...overrides,
  };
}

/** An override standing on the same subject. */
const STANDING: StandingAdminOverride = {
  id: 'override-3', fact: AdminOverrideFact.GAME_PERIOD_SCORES, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, subjectId: 'side-result-1', where: SIDE_ONE,
  enteredByUserId: 'admin-1', enteredAt: new Date('2027-01-11T12:00:00Z'), note: 'A later entry', keptAgainstFeedValue: null, heldFeedValue: null, heldFeedValueAt: null,
};

/** The settled slot a change to the value leaves behind, and what its automatic Re-settle reaches. */
const SETTLED_SLOT: EventSlotState = {
  sportEventId: 'event-1', seasonSlotId: 'slot-1', sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1',
  status: SeasonSlotStatus.COMPLETED, isTestData: false,
};
const AUTOMATIC_RESETTLE: AutomaticResettle = { seasonSlotId: 'slot-1', resettles: { contests: 3, leagues: 2 } };
const DUE = new Date('2027-01-12T12:30:00Z');

/** The actions over one stored override, with what each collaborator was asked. */
/** Where the override's event stands for a sync: one that can still run it, or a completed one past its correction window. */
const EventSyncState = { SYNCABLE: 'SYNCABLE', PAST_WINDOW: 'PAST_WINDOW' } as const;
type EventSyncState = (typeof EventSyncState)[keyof typeof EventSyncState];

/** The override's event as a removal reads it: its league syncs scores and the field from the same provider. */
function eventOf(state: EventSyncState) {
  const end = new Date(AT.getTime() - 3 * 60 * 60_000);
  return buildSportEvent({
    status: state === EventSyncState.SYNCABLE ? SportEventStatus.IN_PROGRESS : SportEventStatus.COMPLETED,
    endDate: end,
    syncProviderCode: ProviderCode.BALLDONTLIE,
    syncCorrectionHours: 1,
    holdsUndecidedGame: false,
    providerMappings: [],
    kindSyncProviders: [ProviderSyncKind.SCORES, ProviderSyncKind.FIELD].map((syncKind) => ({ syncKind, providerCode: ProviderCode.BALLDONTLIE, syncStart: ProviderSyncStart.SCHEDULED })),
    slotDefinitions: [],
  });
}

function setup(override: AdminOverrideRecord | null, state: { periods?: SidePeriodScore[] | null; kickoff?: StartWithPrecision | null; ranking?: number | null; status?: SportEventParticipantStatus | null; tierKey?: string | null; openFinding?: boolean; standingNow?: boolean; settled?: boolean; yearFrozen?: boolean; listed?: ListedStandingAdminOverride[]; subjectRow?: SubjectAdminOverride[]; event?: EventSyncState; leagueProvider?: ProviderCode | null; eventsSync?: { providerCode: ProviderCode; runs: boolean } | null; gameStatus?: MatchStatus | null } = {}) {
  const calls: Array<readonly [string, ...unknown[]]> = [];
  // Each scope lock taken, with how many overrides had been read when it was: an action reads its fact under the lock.
  const locked: Array<{ scope: AdminOverrideScope; readsBefore: number }> = [];
  let overrideReads = 0;
  // What follows a removal: the feed writes the fact back (an event fact's by its event's syncs, a participant's by the feed's next
  // write, read by the league's selected provider), a calculation runs again, or (null) the value clears.
  const bySync = <Fact extends AdminOverrideFact>(syncKinds: readonly [EventSyncKind, ...EventSyncKind[]]): AdminOverrideFeedReturnOf<Fact> => ({ by: AdminOverrideFeedReturn.EVENT_SYNC, syncKinds, sportEventIdOf: () => 'event-1' });
  const byNextWrite = <Fact extends AdminOverrideFact>(): AdminOverrideFeedReturnOf<Fact> => ({ by: AdminOverrideFeedReturn.NEXT_FEED_WRITE, selectedProviderOf: () => Promise.resolve(state.leagueProvider === undefined ? ProviderCode.BALLDONTLIE : state.leagueProvider) });
  // An event's own fact comes back by its league's events sync of the event's Season (#3285), queued while one can run.
  const byLeagueEventsSync = <Fact extends AdminOverrideFact>(): AdminOverrideFeedReturnOf<Fact> => ({
    by: AdminOverrideFeedReturn.LEAGUE_EVENTS_SYNC,
    syncOf: () => Promise.resolve(state.eventsSync === undefined ? { providerCode: ProviderCode.BALLDONTLIE, runs: true } : state.eventsSync),
    queueSync: (override) => { calls.push(['queueLeagueEventsSync', override.id]); return Promise.resolve(); },
  });
  const access = <Value, Fact extends AdminOverrideFact>(name: string, value: Value | null, returns: AdminOverrideFeedReturnOf<Fact> | 'RECALCULATES' | null, unstatedValue: Value | null = null, syncLeavesCorrectedValue = false): AdminOverrideFactAccess<Value, Fact> => ({
    read: () => Promise.resolve({ value, settledSlot: () => Promise.resolve(state.settled === undefined ? null : SETTLED_SLOT) }),
    settledSlotsOf: (overrides) => Promise.resolve(new Map(overrides.map(({ id }) => [id, state.settled === undefined ? null : SETTLED_SLOT] as const))),
    // These cases end no removal: the offers' own cases decide one that does.
    removalsEndedOf: () => Promise.resolve(new Set<string>()),
    readValues: (overrides) => { calls.push([`${name}.readValues`, overrides.map(({ id }) => id)]); return Promise.resolve(new Map(overrides.map(({ id }) => [id, value] as const))); },
    write: (_override, written) => { calls.push([`${name}.write`, written]); return Promise.resolve(); },
    afterRemoval: returns === null
      ? { kind: 'CLEARS' }
      : returns === 'RECALCULATES'
        ? { kind: 'RECALCULATES', recalculate: (override) => { calls.push([`${name}.recalculate`, override.id]); return Promise.resolve(); } }
        : { kind: 'FEED', returns, write: (_override, written, source) => { calls.push([`${name}.feedWrite`, written, source]); return Promise.resolve(); }, unstatedValue, syncLeavesCorrectedValue },
  });
  // The one set of fact accesses both the actions and the offers read through, as the composition root wires them.
  const facts = storedFactAccesses({
    [AdminOverrideFact.GAME_KICKOFF]: access('kickoff', state.kickoff ?? null, null),
    [AdminOverrideFact.GAME_PERIOD_SCORES]: access<readonly SidePeriodScore[], typeof AdminOverrideFact.GAME_PERIOD_SCORES>('periods', state.periods ?? null, bySync([ProviderSyncKind.SCORES])),
    [AdminOverrideFact.GAME_SIDE_SCORE]: access<SideFinalScore, typeof AdminOverrideFact.GAME_SIDE_SCORE>('final', null, bySync([ProviderSyncKind.SCORES])),
    [AdminOverrideFact.STROKE_PLAY_ROUND]: access<StrokePlayRound, typeof AdminOverrideFact.STROKE_PLAY_ROUND>('round', null, bySync([ProviderSyncKind.SCORES])),
    [AdminOverrideFact.RACE_RESULT]: access<RaceResult, typeof AdminOverrideFact.RACE_RESULT>('race result', null, bySync([ProviderSyncKind.SCORES])),
    [AdminOverrideFact.GAME_PLAYER_STAT]: access<number, typeof AdminOverrideFact.GAME_PLAYER_STAT>('stat', null, byNextWrite()),
    [AdminOverrideFact.FIELD_ROW_RANKING]: access('ranking', state.ranking ?? null, null),
    [AdminOverrideFact.FIELD_ROW_SEED]: access<number, typeof AdminOverrideFact.FIELD_ROW_SEED>('seed', null, null),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: access<number, typeof AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN>('odds', null, null),
    [AdminOverrideFact.FIELD_ROW_STATUS]: access<SportEventParticipantStatus, typeof AdminOverrideFact.FIELD_ROW_STATUS>('status', state.status ?? null, bySync([ProviderSyncKind.FIELD]), SportEventParticipantStatus.ACTIVE),
    [AdminOverrideFact.FIELD_ROW_PLACE]: access<FieldRowPlace, typeof AdminOverrideFact.FIELD_ROW_PLACE>('place', null, bySync([ProviderSyncKind.SCORES])),
    [AdminOverrideFact.SEASON_SCHEDULE_STATE]: access<SeasonScheduleState, typeof AdminOverrideFact.SEASON_SCHEDULE_STATE>('schedule', null, null),
    [AdminOverrideFact.SEASON_SLOT_START]: access<StartWithPrecision, typeof AdminOverrideFact.SEASON_SLOT_START>('slotStart', null, null),
    [AdminOverrideFact.WEEK_POLL]: access<readonly WeekPollRank[], typeof AdminOverrideFact.WEEK_POLL>('weekPoll', null, null),
    [AdminOverrideFact.PARTICIPANT_NAME]: access<ParticipantName, typeof AdminOverrideFact.PARTICIPANT_NAME>('name', null, byNextWrite()),
    [AdminOverrideFact.PARTICIPANT_NATIONALITY]: access<string, typeof AdminOverrideFact.PARTICIPANT_NATIONALITY>('nationality', null, byNextWrite()),
    [AdminOverrideFact.PARTICIPANT_STATUS]: access<ParticipantStatus, typeof AdminOverrideFact.PARTICIPANT_STATUS>('participant status', null, byNextWrite()),
    [AdminOverrideFact.SLOT_VALUATION_TIER]: access<string, typeof AdminOverrideFact.SLOT_VALUATION_TIER>('tier', state.tierKey ?? null, 'RECALCULATES'),
    [AdminOverrideFact.SLOT_VALUATION_PRICE]: access<number, typeof AdminOverrideFact.SLOT_VALUATION_PRICE>('price', null, 'RECALCULATES'),
    [AdminOverrideFact.EVENT_NAME]: access<string, typeof AdminOverrideFact.EVENT_NAME>('event name', null, byLeagueEventsSync()),
    [AdminOverrideFact.EVENT_VENUE]: access<string, typeof AdminOverrideFact.EVENT_VENUE>('venue', 'Royal Troon', byLeagueEventsSync()),
    [AdminOverrideFact.EVENT_LOCATION]: access<string, typeof AdminOverrideFact.EVENT_LOCATION>('location', null, byLeagueEventsSync()),
    // A game's status: the score sync never moves a cancelled game back, so a removal writes the unstated status first.
    [AdminOverrideFact.GAME_STATUS]: access<MatchStatus, typeof AdminOverrideFact.GAME_STATUS>('game status', state.gameStatus ?? null, bySync([ProviderSyncKind.SCORES]), MatchStatus.SCHEDULED, true),
  });
  const actions = new AdminOverrideActions({
    actionDefinitions: syncFindingActionDefinitions,
    overrides: {
      lockScope: (scope) => { locked.push({ scope, readsBefore: overrideReads }); return Promise.resolve(); },
      find: () => { overrideReads += 1; return Promise.resolve(override); },
      standingOverrides: () => Promise.resolve(state.listed ?? []),
      subjectOverrides: () => Promise.resolve(state.subjectRow ?? []),
      open: (entry) => { calls.push(['open', entry.kind, entry.note, entry.subject]); return Promise.resolve({ ...STANDING, id: 'override-2', kind: entry.kind, note: entry.note }); },
      // One call for the row; each value logged as the guarded write it is, under the move it makes.
      keepEachOverFeed: (keeps, keep) => { for (const each of keeps) calls.push(['keepOverFeed', each.overrideId, each.keptAgainstFeedValue, keep.keptNote]); return Promise.resolve(keeps.map(({ overrideId }) => overrideId)); },
      closeManyByAdmin: (closes) => { for (const { overrideId, close } of closes) calls.push(['closeByAdmin', overrideId, close.reason, close.closedValue]); return Promise.resolve(closes.map(({ overrideId }) => overrideId)); },
    },
    places: new AdminOverridePlaces(NAMED_PLACE_OWNERS),
    facts,
    offers: new AdminOverrideOffers({
      actionDefinitions: syncFindingActionDefinitions,
      overrides: {
        findByIds: () => Promise.resolve(override === null ? [] : [override]),
        standingOverridesOf: () => Promise.resolve(state.standingNow === true ? [STANDING] : []),
        standingOverridesForGames: () => Promise.resolve([]),
        standingOverridesOn: () => Promise.resolve([]),
      },
      slotTargets: { findTargets: () => Promise.resolve([]) },
      startGames: { findStartFindingGames: () => Promise.resolve(new Map()) },
      now: () => new Date(),
      facts,
      years: state.yearFrozen === true ? FROZEN_CHAMPIONSHIP_YEARS : OPEN_CHAMPIONSHIP_YEARS,
    }),
    findings: {
      resolveOfOverrideByAdmin: (kind, id, userId) => { calls.push(['resolve', kind, id, userId]); return Promise.resolve(1); },
      overrideHasOpenFinding: () => Promise.resolve(state.openFinding ?? false),
    },
    events: { findSyncDetail: () => Promise.resolve(eventOf(state.event ?? EventSyncState.SYNCABLE)) },
    // Sync now's one answer: it would run for an event that can still be synced, and not past its window.
    sync: {
      eventSyncCheckOf: () => Promise.resolve((state.event ?? EventSyncState.SYNCABLE) === EventSyncState.SYNCABLE
        ? { runs: true, provider: fakeSportDataProvider(), eventId: 'feed-event-1' }
        : { runs: false, refusal: 'PROVIDER_NOT_RUNNING', providerCode: ProviderCode.BALLDONTLIE }),
      syncSportEvent: (sportEventId, kinds) => { calls.push(['sync', sportEventId, kinds]); return Promise.resolve({ sport: 'BASKETBALL', eventId: 'x', requestedKinds: [...kinds], submittedAt: AT, syncRuns: [] }); },
    },
    resettles: {
      automaticResettleOf: (slot) => { calls.push(['automaticResettleOf', slot.seasonSlotId]); return Promise.resolve(AUTOMATIC_RESETTLE); },
      queuedResettleOf: (seasonSlotId) => { calls.push(['queuedResettleOf', seasonSlotId]); return Promise.resolve({ seasonSlotId, dueAt: DUE }); },
    },
    now: () => AT,
  });
  return { actions, calls, locked, overrideReads: () => overrideReads };
}
const ADMIN = { userId: 'admin-2', email: 'admin@example.test' };
const stored = (...scores: number[]) => PERIODS.toStored(quarters(...scores));

describe('decideAdminEntry: a root admin\'s entry of a fact the feed also writes', () => {
  it('is a FILL where the feed stated no value, and where it stated less than a full one (A1)', () => {
    expect(decideAdminEntry(KICKOFF, null, null, timedAt('2027-01-12T18:00:00Z'), null)).toEqual({ refused: null, kind: AdminOverrideKind.FILL, supersedes: null, replaced: null });
    const day = { at: new Date('2027-01-12T00:00:00Z'), precision: StartPrecision.DATE };
    expect(decideAdminEntry(KICKOFF, null, day, timedAt('2027-01-12T18:00:00Z'), null)).toMatchObject({ refused: null, kind: AdminOverrideKind.FILL, replaced: KICKOFF.toStored(day) });
  });

  it('is a CORRECTION carrying the feed\'s value where the feed stated a full one and the fact may be corrected (A2)', () => {
    expect(decideAdminEntry(PERIODS, null, quarters(3), quarters(7), null)).toEqual({ refused: null, kind: AdminOverrideKind.CORRECTION, supersedes: null, replaced: stored(3) });
  });

  it('refuses the value the fact already holds, the feed\'s or the standing entry\'s (A3)', () => {
    expect(decideAdminEntry(PERIODS, null, quarters(7), quarters(7), null)).toEqual({ refused: AdminEntryRefusal.SAME_VALUE });
    expect(decideAdminEntry(PERIODS, STANDING, quarters(7), quarters(7), null)).toEqual({ refused: AdminEntryRefusal.SAME_VALUE });
  });

  it('refuses a fill-only fact the feed states in full, and any entry of a fact no admin writes (A4)', () => {
    expect(decideAdminEntry(KICKOFF, null, timedAt('2027-01-12T18:00:00Z'), timedAt('2027-01-12T19:00:00Z'), null)).toEqual({ refused: AdminEntryRefusal.FEED_STATES_IT });
    expect(decideAdminEntry({ ...PERIODS, policy: AdminOverridePolicy.FEED_ONLY }, null, null, quarters(7), null)).toEqual({ refused: AdminEntryRefusal.FEED_STATES_IT });
  });

  it('replaces a standing entry with one of the same kind, carrying what it held (A5), even on a fill-only fact whose value is now full (A6)', () => {
    const fill: StandingAdminOverride = { ...STANDING, fact: AdminOverrideFact.GAME_KICKOFF, kind: AdminOverrideKind.FILL, subjectId: 'game-1', where: GAME_ONE };
    const held = timedAt('2027-01-12T18:00:00Z');
    expect(decideAdminEntry(KICKOFF, fill, held, timedAt('2027-01-12T19:00:00Z'), null)).toEqual({ refused: null, kind: AdminOverrideKind.FILL, supersedes: fill, replaced: KICKOFF.toStored(held) });
  });

  it('refuses, while an override stands, the value removing it would write: the feed\'s value it holds out, else the fact\'s unstated value, and takes any other as a newer entry', () => {
    const status = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_STATUS];
    const correction: StandingAdminOverride = { ...STANDING, fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: 'field-row-1', where: FIELD_ROW_ONE };
    const { ACTIVE, WITHDRAWN, ELIMINATED } = SportEventParticipantStatus;
    expect(decideAdminEntry(status, correction, WITHDRAWN, ACTIVE, ACTIVE)).toEqual({ refused: AdminEntryRefusal.REMOVE_TO_RESTORE });
    const held = { ...correction, heldFeedValue: status.toStored(ELIMINATED) };
    expect(decideAdminEntry(status, held, WITHDRAWN, ELIMINATED, ACTIVE)).toEqual({ refused: AdminEntryRefusal.REMOVE_TO_RESTORE });
    expect(decideAdminEntry(status, held, WITHDRAWN, ACTIVE, ACTIVE)).toMatchObject({ refused: null, kind: AdminOverrideKind.CORRECTION, supersedes: held });
    expect(decideAdminEntry(status, null, ACTIVE, WITHDRAWN, ACTIVE)).toMatchObject({ refused: null, kind: AdminOverrideKind.CORRECTION, supersedes: null });
  });
});

/** A standing override as the list of every one reads it. */
function listed(id: string, fact: AdminOverrideFact): ListedStandingAdminOverride {
  return {
    ...STANDING, id, ...factAt(fact), subjectId: `${id}-subject`,
    enteredBy: null, lastSyncRunId: null, openFindingId: null,
  };
}

/** The same override with its place named, as the list answers it. */
const placed = (override: ListedStandingAdminOverride) => ({ ...override, named: namedAt(override.where), sportLeague: STANDING_LEAGUE });

describe('AdminOverrideActions', () => {
  it('lists every row with a standing override in the order its first is read, the overrides of one row together, each with its fact\'s value now in stored form, reading each fact\'s values once for all its overrides (#3284 slices 7+8)', async () => {
    const kickoff = timedAt('2027-01-12T18:00:00Z');
    const sideFinal = { ...listed('override-d', AdminOverrideFact.GAME_SIDE_SCORE), subjectId: 'override-a-subject' };
    const rows = [listed('override-a', AdminOverrideFact.GAME_PERIOD_SCORES), listed('override-b', AdminOverrideFact.GAME_KICKOFF), listed('override-c', AdminOverrideFact.GAME_PERIOD_SCORES), sideFinal];
    const { actions, calls } = setup(null, { listed: rows, periods: quarters(7), kickoff });

    const standing = await actions.listStanding();

    expect(standing).toEqual([
      { subject: { subject: AdminOverrideSubject.GAME_SIDE, subjectId: 'override-a-subject' }, overrides: [{ override: placed(rows[0]), value: stored(7) }, { override: placed(sideFinal), value: null }] },
      { subject: { subject: AdminOverrideSubject.GAME, subjectId: 'override-b-subject' }, overrides: [{ override: placed(rows[1]), value: KICKOFF.toStored(kickoff) }] },
      { subject: { subject: AdminOverrideSubject.GAME_SIDE, subjectId: 'override-c-subject' }, overrides: [{ override: placed(rows[2]), value: stored(7) }] },
    ]);
    expect(calls).toEqual(expect.arrayContaining([['periods.readValues', ['override-a', 'override-c']], ['kickoff.readValues', ['override-b']], ['final.readValues', ['override-d']]]));
    expect(calls).toHaveLength(3);
  });

  it('lists nothing and reads no fact when no override stands', async () => {
    const { actions, calls } = setup(null);

    await expect(actions.listStanding()).resolves.toEqual([]);
    expect(calls).toEqual([]);
  });

  it('offers a standing fill only its removal, which clears the value, closes it as released with what it held and queues no sync (R2)', async () => {
    const { actions, calls } = setup(record({ kind: AdminOverrideKind.FILL }), { periods: quarters(9) });

    const view = await actions.get('override-1');
    const result = await actions.remove('override-1', ADMIN);

    expect(view.consequences).toEqual([{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null }]);
    expect(view.yearClosed).toBe(false);
    expect(result).toEqual({ adminOverrideId: 'override-1', fact: AdminOverrideFact.GAME_PERIOD_SCORES, where: SIDE_ONE, consequence: view.consequences[0], resettleQueued: null });
    expect(calls).toEqual([
      ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, stored(9)],
      ['periods.write', null],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
    ]);
  });

  it('removes a correction by closing it and queueing the fact\'s sync as the admin, writing no value itself (R1), and says when that settles the slot again', async () => {
    const { actions, calls } = setup(record({ heldFeedValue: stored(3), heldFeedValueAt: AT }), { periods: quarters(7), settled: true });

    const result = await actions.remove('override-1', ADMIN);

    expect(result.consequence).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: stored(3), automaticResettle: AUTOMATIC_RESETTLE });
    // The feed's sync writes the change later, and its Re-settle is queued then: none waits on this removal.
    expect(result.resettleQueued).toBeNull();
    expect(calls).toEqual([
      ['automaticResettleOf', 'slot-1'],
      ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, stored(7)],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
      ['sync', 'event-1', [ProviderSyncKind.SCORES]],
    ]);
  });

  it('removes an Event Field row\'s ranking fill by clearing the ranking, so the row returns to having none until its feed states one (#3286)', async () => {
    const fill = record({ fact: AdminOverrideFact.FIELD_ROW_RANKING, kind: AdminOverrideKind.FILL, subjectId: 'field-row-1', where: FIELD_ROW_ONE });
    const { actions, calls } = setup(fill, { ranking: 4 });

    const result = await actions.remove('override-1', ADMIN);

    expect(result).toEqual({ adminOverrideId: 'override-1', fact: AdminOverrideFact.FIELD_ROW_RANKING, where: FIELD_ROW_ONE, consequence: { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null }, resettleQueued: null });
    expect(calls).toEqual([
      ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, 4],
      ['ranking.write', null],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
    ]);
  });

  it('removes a hand-placed tier by closing it with the tier it held, then calculating the row again under the removal\'s lock, and queues no sync (#3287)', async () => {
    const correction = record({ fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: 'valuation-1', where: VALUATION_ONE });
    const { actions, calls } = setup(correction, { tierKey: 'TIER_2' });

    const view = await actions.get('override-1');
    const result = await actions.remove('override-1', ADMIN);

    expect(view.consequences).toEqual([{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.RECALCULATES, automaticResettle: null }]);
    expect(result.consequence).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.RECALCULATES, automaticResettle: null });
    expect(calls).toEqual([
      ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, 'TIER_2'],
      ['tier.recalculate', 'override-1'],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
    ]);
  });

  it('removes an Event Field row\'s status correction by queueing the event\'s field sync, which writes the feed\'s status back (#3286)', async () => {
    const correction = record({ fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: 'field-row-1', where: FIELD_ROW_ONE, heldFeedValue: SportEventParticipantStatus.ACTIVE, heldFeedValueAt: AT });
    const { actions, calls } = setup(correction, { status: SportEventParticipantStatus.WITHDRAWN });

    const result = await actions.remove('override-1', ADMIN);

    expect(result.consequence).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: SportEventParticipantStatus.ACTIVE, automaticResettle: null });
    expect(calls).toEqual([
      ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, SportEventParticipantStatus.WITHDRAWN],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
      ['sync', 'event-1', [ProviderSyncKind.FIELD]],
    ]);
  });

  it('removes a correction on an event past its correction window by writing the feed value it held as the feed\'s provider\'s, offered with that value, when the feed sent it and the Re-settle it causes, and queues that Re-settle (#3502)', async () => {
    const { actions, calls } = setup(record({ heldFeedValue: stored(3), heldFeedValueAt: HELD_AT }), { periods: quarters(7), settled: true, event: EventSyncState.PAST_WINDOW });
    const offered = { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE, feedValue: stored(3), feedValueAt: HELD_AT, providerCode: ProviderCode.BALLDONTLIE, automaticResettle: AUTOMATIC_RESETTLE };

    const view = await actions.get('override-1');
    calls.length = 0;
    const result = await actions.remove('override-1', ADMIN);

    expect(view.consequences.find(({ action }) => action === ProviderSyncFindingAction.REMOVE_OVERRIDE)).toEqual(offered);
    expect(result.consequence).toEqual(offered);
    expect(result.resettleQueued).toEqual({ seasonSlotId: 'slot-1', dueAt: DUE });
    expect(calls).toEqual([
      ['automaticResettleOf', 'slot-1'],
      ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, stored(7)],
      ['periods.feedWrite', quarters(3), { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
      ['queuedResettleOf', 'slot-1'],
    ]);
  });

  it.each([
    [EventSyncState.SYNCABLE, true],
    [EventSyncState.PAST_WINDOW, false],
  ])('removes a status correction holding out no feed value by writing the unstated status now, offered naming it, and queues the field sync only while it would run (event %s) (#3510)', async (event, syncQueued) => {
    const correction = record({ fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: 'field-row-1', where: FIELD_ROW_ONE });
    const { actions, calls } = setup(correction, { status: SportEventParticipantStatus.WITHDRAWN, event });
    const offered = { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_UNSTATED_VALUE, valueBecomes: SportEventParticipantStatus.ACTIVE, syncQueued, automaticResettle: null };

    const view = await actions.get('override-1');
    const result = await actions.remove('override-1', ADMIN);

    expect(view.consequences.find(({ action }) => action === ProviderSyncFindingAction.REMOVE_OVERRIDE)).toEqual(offered);
    expect(result.consequence).toEqual(offered);
    expect(calls).toEqual([
      ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, SportEventParticipantStatus.WITHDRAWN],
      ['status.write', SportEventParticipantStatus.ACTIVE],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
      ...(syncQueued ? [['sync', 'event-1', [ProviderSyncKind.FIELD]]] : []),
    ]);
  });

  it('offers no Remove for a correction of a fact that can be empty, on an event past its correction window, that holds no feed value, and refuses it 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED, closing and writing nothing (#3502)', async () => {
    const { actions, calls } = setup(record({}), { periods: quarters(7), event: EventSyncState.PAST_WINDOW });

    const view = await actions.get('override-1');

    expect(view.consequences.map(({ action }) => action)).not.toContain(ProviderSyncFindingAction.REMOVE_OVERRIDE);
    await expect(actions.remove('override-1', ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', statusCode: 409 });
    expect(calls).toEqual([]);
  });

  describe('removing a correction of an event\'s own venue, which its league\'s events sync writes (#3285)', () => {
    const venueCorrection = (held: { heldFeedValue: AdminOverrideStoredValue; heldFeedValueAt: Date } | null) => record({
      fact: AdminOverrideFact.EVENT_VENUE, subjectId: 'event-1', where: EVENT_ONE, heldFeedValue: held?.heldFeedValue ?? null, heldFeedValueAt: held?.heldFeedValueAt ?? null,
    });

    it('writes the feed\'s venue the correction held at once, as the events sync\'s provider\'s, queueing no sync', async () => {
      const { actions, calls } = setup(venueCorrection({ heldFeedValue: 'Royal Portrush', heldFeedValueAt: HELD_AT }));

      const result = await actions.remove('override-1', ADMIN);

      expect(result.consequence).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE, feedValue: 'Royal Portrush', feedValueAt: HELD_AT, providerCode: ProviderCode.BALLDONTLIE, automaticResettle: null });
      expect(calls).toEqual([
        ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, 'Royal Troon'],
        ['venue.feedWrite', 'Royal Portrush', { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }],
        ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
      ]);
    });

    it('with no feed value held, queues the league\'s events sync of the event\'s Season and leaves the admin\'s venue until it writes the feed\'s', async () => {
      const { actions, calls } = setup(venueCorrection(null));

      const result = await actions.remove('override-1', ADMIN);

      expect(result.consequence).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: null, automaticResettle: null });
      expect(calls).toEqual([
        ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, 'Royal Troon'],
        ['queueLeagueEventsSync', 'override-1'],
        ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
      ]);
    });

    it('offers no Remove where no feed value is held and no events sync can run for the event\'s Season, nor where no provider syncs the league\'s events', async () => {
      for (const eventsSync of [{ providerCode: ProviderCode.BALLDONTLIE, runs: false }, null]) {
        const { actions, calls } = setup(venueCorrection(null), { eventsSync });

        const view = await actions.get('override-1');

        expect(view.consequences.map(({ action }) => action)).not.toContain(ProviderSyncFindingAction.REMOVE_OVERRIDE);
        await expect(actions.remove('override-1', ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', statusCode: 409 });
        expect(calls.filter(([call]) => call === 'queueLeagueEventsSync')).toEqual([]);
      }
    });
  });

  describe('removing a game\'s cancellation, which the score sync never moves back by itself (#3284)', () => {
    const cancellation = (heldFeedValue: AdminOverrideStoredValue | null) => record({
      fact: AdminOverrideFact.GAME_STATUS, subjectId: 'game-1', where: GAME_ONE, heldFeedValue, heldFeedValueAt: heldFeedValue === null ? null : HELD_AT,
    });

    it('puts the game back on the schedule and queues the scores sync while the sync runs, whatever the feed held out', async () => {
      const { actions, calls } = setup(cancellation(MatchStatus.COMPLETED), { gameStatus: MatchStatus.CANCELLED });

      const view = await actions.get('override-1');
      await actions.remove('override-1', ADMIN);

      expect(view.consequences.find(({ action }) => action === ProviderSyncFindingAction.REMOVE_OVERRIDE)).toMatchObject({ removal: AdminOverrideRemoval.WRITES_UNSTATED_VALUE, valueBecomes: MatchStatus.SCHEDULED, syncQueued: true });
      expect(calls.filter(([call]) => call === 'game status.write')).toEqual([['game status.write', MatchStatus.SCHEDULED]]);
    });

    it('offers no Remove, and refuses it 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED writing nothing, where the sync cannot run to follow it, held feed status or none: neither would be the feed\'s again', async () => {
      for (const held of [MatchStatus.COMPLETED, null]) {
        const { actions, calls } = setup(cancellation(held), { gameStatus: MatchStatus.CANCELLED, event: EventSyncState.PAST_WINDOW });

        const view = await actions.get('override-1');

        expect(view.consequences.map(({ action }) => action)).not.toContain(ProviderSyncFindingAction.REMOVE_OVERRIDE);
        await expect(actions.remove('override-1', ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', statusCode: 409 });
        expect(calls.filter(([call]) => call.startsWith('game status.') && call !== 'game status.readValues')).toEqual([]);
      }
    });
  });

  describe('removing a correction of a participant\'s own fact, which no run can be queued for (#3285)', () => {
    const FED_NAME = { name: 'Ludvig Aberg', firstName: 'Ludvig', lastName: 'Aberg' };
    const nameCorrection = (held: { heldFeedValue: AdminOverrideStoredValue; heldFeedValueAt: Date } | null) => record({
      fact: AdminOverrideFact.PARTICIPANT_NAME, subjectId: 'participant-1', where: PARTICIPANT_ONE, heldFeedValue: held?.heldFeedValue ?? null, heldFeedValueAt: held?.heldFeedValueAt ?? null,
    });

    it('writes the feed\'s name the correction held at once, as the league\'s selected provider\'s, closing it as released and queueing no sync', async () => {
      const { actions, calls } = setup(nameCorrection({ heldFeedValue: FED_NAME, heldFeedValueAt: HELD_AT }));

      const result = await actions.remove('override-1', ADMIN);

      expect(result.consequence).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE, feedValue: FED_NAME, feedValueAt: HELD_AT, providerCode: ProviderCode.BALLDONTLIE, automaticResettle: null });
      expect(calls).toEqual([
        ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, null],
        ['name.feedWrite', FED_NAME, { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }],
        ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
      ]);
    });

    it('with no feed value held, closes the correction and leaves the admin\'s name for the feed\'s next write, writing and queueing nothing, offered with no time', async () => {
      const { actions, calls } = setup(nameCorrection(null));

      const result = await actions.remove('override-1', ADMIN);

      expect(result.consequence).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.FEEDS_NEXT_WRITE, automaticResettle: null });
      expect(calls).toEqual([
        ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, null],
        ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
      ]);
    });

    it('offers no Remove, and refuses it 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED, where the league has no provider selected for any sync that writes participants and no feed value is held', async () => {
      const { actions, calls } = setup(nameCorrection(null), { leagueProvider: null });

      const view = await actions.get('override-1');

      expect(view.consequences.map(({ action }) => action)).not.toContain(ProviderSyncFindingAction.REMOVE_OVERRIDE);
      await expect(actions.remove('override-1', ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED', statusCode: 409 });
      expect(calls.filter(([call]) => call !== 'name.readValues')).toEqual([]);
    });
  });

  it('does not compile an override whose location is another subject\'s than its fact\'s, and compiles each fact at its own subject (#3492)', () => {
    // @ts-expect-error A field row's ranking stands on an Event Field row, never on a Game.
    const misplaced: AdminOverrideFactAt = { fact: AdminOverrideFact.FIELD_ROW_RANKING, where: GAME_ONE };
    const placed: { [Fact in AdminOverrideFact]: AdminOverrideFactAt<Fact> } = {
      [AdminOverrideFact.GAME_KICKOFF]: { fact: AdminOverrideFact.GAME_KICKOFF, where: GAME_ONE },
      [AdminOverrideFact.GAME_PERIOD_SCORES]: { fact: AdminOverrideFact.GAME_PERIOD_SCORES, where: SIDE_ONE },
      [AdminOverrideFact.GAME_SIDE_SCORE]: { fact: AdminOverrideFact.GAME_SIDE_SCORE, where: SIDE_ONE },
      [AdminOverrideFact.STROKE_PLAY_ROUND]: { fact: AdminOverrideFact.STROKE_PLAY_ROUND, where: SIDE_ONE },
      [AdminOverrideFact.RACE_RESULT]: { fact: AdminOverrideFact.RACE_RESULT, where: SIDE_ONE },
      [AdminOverrideFact.FIELD_ROW_RANKING]: { fact: AdminOverrideFact.FIELD_ROW_RANKING, where: FIELD_ROW_ONE },
      [AdminOverrideFact.FIELD_ROW_SEED]: { fact: AdminOverrideFact.FIELD_ROW_SEED, where: FIELD_ROW_ONE },
      [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: { fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, where: FIELD_ROW_ONE },
      [AdminOverrideFact.FIELD_ROW_STATUS]: { fact: AdminOverrideFact.FIELD_ROW_STATUS, where: FIELD_ROW_ONE },
      [AdminOverrideFact.FIELD_ROW_PLACE]: { fact: AdminOverrideFact.FIELD_ROW_PLACE, where: FIELD_ROW_ONE },
      [AdminOverrideFact.SEASON_SCHEDULE_STATE]: { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, where: SEASON_ONE },
      [AdminOverrideFact.SEASON_SLOT_START]: { fact: AdminOverrideFact.SEASON_SLOT_START, where: { ...SEASON_ONE, subject: AdminOverrideSubject.SEASON_SLOT, seasonSlotId: 'slot-1' } },
      [AdminOverrideFact.PARTICIPANT_NAME]: { fact: AdminOverrideFact.PARTICIPANT_NAME, where: PARTICIPANT_ONE },
      [AdminOverrideFact.PARTICIPANT_NATIONALITY]: { fact: AdminOverrideFact.PARTICIPANT_NATIONALITY, where: PARTICIPANT_ONE },
      [AdminOverrideFact.PARTICIPANT_STATUS]: { fact: AdminOverrideFact.PARTICIPANT_STATUS, where: PARTICIPANT_ONE },
      [AdminOverrideFact.SLOT_VALUATION_TIER]: { fact: AdminOverrideFact.SLOT_VALUATION_TIER, where: VALUATION_ONE },
      [AdminOverrideFact.SLOT_VALUATION_PRICE]: { fact: AdminOverrideFact.SLOT_VALUATION_PRICE, where: VALUATION_ONE },
      [AdminOverrideFact.EVENT_NAME]: { fact: AdminOverrideFact.EVENT_NAME, where: EVENT_ONE },
      [AdminOverrideFact.EVENT_VENUE]: { fact: AdminOverrideFact.EVENT_VENUE, where: EVENT_ONE },
      [AdminOverrideFact.EVENT_LOCATION]: { fact: AdminOverrideFact.EVENT_LOCATION, where: EVENT_ONE },
      [AdminOverrideFact.GAME_STATUS]: { fact: AdminOverrideFact.GAME_STATUS, where: GAME_ONE },
      [AdminOverrideFact.GAME_PLAYER_STAT]: { fact: AdminOverrideFact.GAME_PLAYER_STAT, where: STAT_ONE },
      [AdminOverrideFact.WEEK_POLL]: { fact: AdminOverrideFact.WEEK_POLL, where: { ...SEASON_ONE, subject: AdminOverrideSubject.SEASON_SLOT, seasonSlotId: 'slot-1' } },
    };

    expect(misplaced.where.subject).toBe(AdminOverrideSubject.GAME);
    expect(Object.values(placed).map(({ fact, where }) => [fact, where.subject])).toEqual(Object.values(AdminOverrideFact).map((fact) => [fact, ADMIN_OVERRIDE_FACT_SUBJECTS[fact]]));
  });

  it.each([
    ['removing', (actions: AdminOverrideActions) => actions.remove('override-1', ADMIN), record({ kind: AdminOverrideKind.FILL })],
    ['keeping', (actions: AdminOverrideActions) => actions.keep('override-1', { userId: 'admin-2', note: 'Checked the box score' }), record({ heldFeedValue: stored(3), heldFeedValueAt: AT })],
  ] as const)('takes the override\'s event lock once, before %s reads the override it decides on (#3501), so a feed\'s write step of the event cannot come between', async (_action, act, override) => {
    const { actions, locked, overrideReads } = setup(override, { periods: quarters(7), openFinding: true });

    await act(actions);

    // Read once to find its event, locked, then read again under the lock: what the action decides on.
    expect(locked).toEqual([{ scope: { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: 'event-1' }, readsBefore: 1 }]);
    expect(overrideReads()).toBe(2);
  });

  describe('a row read and acted on together (#3284 slices 7+8)', () => {
    const SIDE_ROW = { subject: AdminOverrideSubject.GAME_SIDE, subjectId: 'side-result-1' } as const;
    const held = record({ heldFeedValue: stored(3), heldFeedValueAt: AT });

    it('reads the row\'s overrides each as its own read has it, with its open finding, and names what Remove and Keep take together', async () => {
      const { actions, locked } = setup(held, { periods: quarters(7), openFinding: true, subjectRow: [{ override: held, openFindingId: 'finding-1' }] });

      const row = await actions.subjectRow(SIDE_ROW);

      expect(row.subject).toEqual(SIDE_ROW);
      expect(row.where).toEqual(SIDE_ONE);
      expect(row.values.map((value) => [value.override.id, value.openFindingId, value.consequences.map(({ action }) => action)])).toEqual([
        ['override-1', 'finding-1', [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE]],
      ]);
      expect(row.together).toEqual([
        { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, adminOverrideIds: ['override-1'] },
        { action: ProviderSyncFindingAction.KEEP_OVERRIDE, adminOverrideIds: ['override-1'] },
      ]);
      expect(locked).toEqual([]);
    });

    it('answers 404 ADMIN_OVERRIDE_ROW_NOT_FOUND for a row with nothing to act on', async () => {
      const { actions } = setup(null);

      await expect(actions.subjectRow(SIDE_ROW)).rejects.toMatchObject({ statusCode: 404, code: 'ADMIN_OVERRIDE_ROW_NOT_FOUND' });
    });

    it.each([
      ['removing', (actions: AdminOverrideActions, ids: string[]) => actions.removeTogether(SIDE_ROW, ids, ADMIN)],
      ['keeping', (actions: AdminOverrideActions, ids: string[]) => actions.keepTogether(SIDE_ROW, ids, { userId: 'admin-2', note: 'Checked the box score' })],
    ] as const)('refuses %s together 409 ADMIN_OVERRIDE_ROW_CHANGED when the values that offer it under the row\'s lock are not exactly those named, and changes nothing', async (_action, act) => {
      const { actions, calls, locked } = setup(held, { periods: quarters(7), openFinding: true, subjectRow: [{ override: held, openFindingId: 'finding-1' }] });

      await expect(act(actions, ['override-1', 'override-gone'])).rejects.toMatchObject({ statusCode: 409, code: 'ADMIN_OVERRIDE_ROW_CHANGED' });
      await expect(act(actions, [])).rejects.toMatchObject({ statusCode: 409, code: 'ADMIN_OVERRIDE_ROW_CHANGED' });

      expect(locked.map(({ scope }) => scope)).toEqual([{ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: 'event-1' }, { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: 'event-1' }]);
      expect(calls.filter(([call]) => call === 'closeByAdmin' || call === 'keepOverFeed' || call === 'sync' || call === 'resolve')).toEqual([]);
    });

    it('removes the values named together, as a single Remove removes each, with one Sync now of the event', async () => {
      const { actions, calls } = setup(held, { periods: quarters(7), openFinding: true, subjectRow: [{ override: held, openFindingId: 'finding-1' }] });

      const result = await actions.removeTogether(SIDE_ROW, ['override-1'], ADMIN);

      expect(result.results.map(({ adminOverrideId, consequence }) => [adminOverrideId, consequence.action])).toEqual([['override-1', ProviderSyncFindingAction.REMOVE_OVERRIDE]]);
      expect(result.resettlesQueued).toEqual([]);
      expect(calls.filter(([call]) => call === 'closeByAdmin' || call === 'sync')).toEqual([
        ['closeByAdmin', 'override-1', AdminOverrideCloseReason.RELEASED_BY_ADMIN, stored(7)],
        ['sync', 'event-1', [ProviderSyncKind.SCORES]],
      ]);
    });
  });

  it('takes no lock for a read of an override and the actions it offers', async () => {
    const { actions, locked } = setup(record(), { periods: quarters(7) });

    await actions.get('override-1');

    expect(locked).toEqual([]);
  });

  it('removes a fill on a settled result with the automatic Re-settle it reaches, and answers the Re-settle the clearing left waiting, read after the write', async () => {
    const { actions, calls } = setup(record({ kind: AdminOverrideKind.FILL }), { periods: quarters(9), settled: true });

    const view = await actions.get('override-1');
    const result = await actions.remove('override-1', ADMIN);

    expect(view.consequences).toEqual([{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: AUTOMATIC_RESETTLE }]);
    expect(result.consequence).toEqual(view.consequences[0]);
    expect(result.resettleQueued).toEqual({ seasonSlotId: 'slot-1', dueAt: DUE });
    expect(calls.slice(-3)).toEqual([['periods.write', null], ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'], ['queuedResettleOf', 'slot-1']]);
  });

  it('offers no change of a value whose championship year has begun to close, refuses one with 409 CHAMPIONSHIP_YEAR_CLOSED, and still offers keeping', async () => {
    const correction = setup(record({ heldFeedValue: stored(3), heldFeedValueAt: AT }), { periods: quarters(7), settled: true, yearFrozen: true });
    const replaced = setup(record({ kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: stored(7, 3, 14) }), { periods: quarters(3), openFinding: true, settled: true, yearFrozen: true });

    const view = await correction.actions.get('override-1');
    const replacedView = await replaced.actions.get('override-1');

    expect(view).toMatchObject({ yearClosed: true, consequences: [{ action: ProviderSyncFindingAction.KEEP_OVERRIDE }] });
    expect(replacedView).toMatchObject({ yearClosed: true, consequences: [{ action: ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL }] });
    await expect(correction.actions.remove('override-1', ADMIN)).rejects.toMatchObject({ statusCode: 409, code: 'CHAMPIONSHIP_YEAR_CLOSED' });
    await expect(replaced.actions.putBack('override-1', { userId: 'admin-2', note: 'No.' })).rejects.toMatchObject({ statusCode: 409, code: 'CHAMPIONSHIP_YEAR_CLOSED' });
    expect([...correction.calls, ...replaced.calls].filter(([name]) => name !== 'automaticResettleOf')).toEqual([]);
  });

  it('puts a replaced fill\'s value back on a settled result with the automatic Re-settle it reaches, and answers the one the write left waiting', async () => {
    const replaced = record({ kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: stored(7, 3, 14) });
    const { actions, calls } = setup(replaced, { periods: quarters(3), openFinding: true, settled: true });

    const view = await actions.get('override-1');
    const result = await actions.putBack('override-1', { userId: 'admin-2', note: 'The feed has one quarter.' });

    expect(result.consequence).toEqual(view.consequences[0]);
    expect(result.consequence).toMatchObject({ action: ProviderSyncFindingAction.PUT_VALUE_BACK, automaticResettle: AUTOMATIC_RESETTLE });
    expect(result.resettleQueued).toEqual({ seasonSlotId: 'slot-1', dueAt: DUE });
    expect(calls.at(-1)).toEqual(['queuedResettleOf', 'slot-1']);
  });

  it('offers keeping only to an open correction the feed disagrees with, and keeps it against exactly the value held', async () => {
    const held = setup(record({ heldFeedValue: stored(3), heldFeedValueAt: AT }), { periods: quarters(7) });
    const notHeld = setup(record(), { periods: quarters(7) });
    const alreadyKept = setup(record({ status: AdminOverrideStatus.KEPT_OVER_FEED, heldFeedValue: stored(3), heldFeedValueAt: AT }), { periods: quarters(7) });

    await held.actions.keep('override-1', { userId: 'admin-2', note: 'The league confirmed it.' });

    expect(held.calls).toEqual([
      ['keepOverFeed', 'override-1', stored(3), 'The league confirmed it.'],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
    ]);
    for (const { actions, calls } of [notHeld, alreadyKept]) {
      await expect(actions.keep('override-1', { userId: 'admin-2', note: 'No.' })).rejects.toMatchObject({ statusCode: 409, code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED' });
      expect(calls).toEqual([]);
    }
  });

  it('keeps a correction against the held value as the fact\'s codec writes it, and fails naming the override where the held value is not one of its fact', async () => {
    const outOfOrder = setup(record({ heldFeedValue: quarters(3, 7).map(({ kind, periodNumber, score }) => ({ kind, periodNumber, score })).reverse(), heldFeedValueAt: AT }), { periods: quarters(7) });
    const notPeriods = setup(record({ heldFeedValue: { at: '2027-01-10T18:00:00.000Z', precision: 'DATE_TIME' }, heldFeedValueAt: AT }), { periods: quarters(7) });

    await outOfOrder.actions.keep('override-1', { userId: 'admin-2', note: 'The league confirmed it.' });

    expect(outOfOrder.calls[0]).toEqual(['keepOverFeed', 'override-1', stored(3, 7), 'The league confirmed it.']);
    await expect(notPeriods.actions.keep('override-1', { userId: 'admin-2', note: 'No.' })).rejects.toThrow('override-1');
    expect(notPeriods.calls).toEqual([]);
  });

  it('puts a replaced fill\'s value back as a new correction with the admin\'s note and resolves its finding, only while the finding is open, nothing stands on the value and it differs', async () => {
    const replaced = record({ kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: stored(7, 3, 14) });
    const offered = setup(replaced, { periods: quarters(3), openFinding: true });

    const result = await offered.actions.putBack('override-1', { userId: 'admin-2', note: 'The feed has one quarter.' });

    expect(result.consequence).toEqual({ action: ProviderSyncFindingAction.PUT_VALUE_BACK, valueBecomes: stored(7, 3, 14), replaces: stored(3), automaticResettle: null });
    expect(result.resettleQueued).toBeNull();
    expect(offered.calls).toEqual([
      ['periods.write', quarters(7, 3, 14)],
      ['open', AdminOverrideKind.CORRECTION, 'The feed has one quarter.', { fact: AdminOverrideFact.GAME_PERIOD_SCORES, subjectId: 'side-result-1' }],
      ['resolve', ProviderSyncFindingKind.ADMIN_FILL_REPLACED, 'override-1', 'admin-2'],
    ]);
    for (const state of [{ periods: quarters(3), openFinding: false }, { periods: quarters(3), openFinding: true, standingNow: true }, { periods: quarters(7, 3, 14), openFinding: true }]) {
      const { actions, calls } = setup(replaced, state);
      await expect(actions.putBack('override-1', { userId: 'admin-2', note: 'No.' })).rejects.toMatchObject({ statusCode: 409, code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED' });
      expect(calls).toEqual([]);
    }
  });

  it('never offers putting back a fill-only fact\'s value, and acknowledges a replaced fill by resolving its finding in the admin\'s name', async () => {
    const replaced = record({ fact: AdminOverrideFact.GAME_KICKOFF, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, where: GAME_ONE, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: KICKOFF.toStored(timedAt('2027-01-12T18:00:00Z')) });
    const { actions, calls } = setup(replaced, { kickoff: timedAt('2027-01-12T19:00:00Z'), openFinding: true });

    const view = await actions.get('override-1');
    await actions.acknowledge('override-1', { userId: 'admin-2' });

    expect(view.consequences).toEqual([{ action: ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL }]);
    expect(calls).toEqual([['resolve', ProviderSyncFindingKind.ADMIN_FILL_REPLACED, 'override-1', 'admin-2']]);
  });

  it('offers a replaced Event Field ranking fill only its acknowledgement, refusing putting it back since the ranking is filled, never corrected, and acknowledges it in the admin\'s name (#3286)', async () => {
    const replaced = record({ fact: AdminOverrideFact.FIELD_ROW_RANKING, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, subjectId: 'field-row-1', where: FIELD_ROW_ONE, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: 7 });
    const { actions, calls } = setup(replaced, { ranking: 3, openFinding: true });

    const view = await actions.get('override-1');
    await expect(actions.putBack('override-1', { userId: 'admin-2', note: 'Mine was right.' })).rejects.toMatchObject({ statusCode: 409, code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED' });
    await actions.acknowledge('override-1', { userId: 'admin-2' });

    expect(view.consequences).toEqual([{ action: ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL }]);
    expect(calls).toEqual([['resolve', ProviderSyncFindingKind.ADMIN_FILL_REPLACED, 'override-1', 'admin-2']]);
  });

  it('keeps an Event Field row\'s status correction over the feed\'s differing status, against exactly the status held (#3286)', async () => {
    const correction = record({ fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: 'field-row-1', where: FIELD_ROW_ONE, heldFeedValue: SportEventParticipantStatus.ACTIVE, heldFeedValueAt: AT });
    const { actions, calls } = setup(correction, { status: SportEventParticipantStatus.WITHDRAWN });

    const view = await actions.get('override-1');
    await actions.keep('override-1', { userId: 'admin-2', note: 'He withdrew; the feed is late.' });

    expect(view.consequences).toContainEqual({ action: ProviderSyncFindingAction.KEEP_OVERRIDE, keptAgainst: SportEventParticipantStatus.ACTIVE });
    expect(calls).toEqual([
      ['keepOverFeed', 'override-1', SportEventParticipantStatus.ACTIVE, 'He withdrew; the feed is late.'],
      ['resolve', ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, 'override-1', 'admin-2'],
    ]);
  });

  it('offers nothing on an override closed any other way, and answers 404 ADMIN_OVERRIDE_NOT_FOUND for none', async () => {
    for (const closeReason of [AdminOverrideCloseReason.FEED_AGREED, AdminOverrideCloseReason.RELEASED_BY_ADMIN, AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN]) {
      const { actions } = setup(record({ status: AdminOverrideStatus.CLOSED, closeReason, closedValue: closeReason === AdminOverrideCloseReason.FEED_AGREED ? null : stored(7) }), { periods: quarters(3), openFinding: true });
      await expect(actions.get('override-1')).resolves.toMatchObject({ consequences: [] });
    }
    await expect(setup(null).actions.get('override-9')).rejects.toMatchObject({ statusCode: 404, code: 'ADMIN_OVERRIDE_NOT_FOUND' });
  });
});

describe('periodsThatDiffer', () => {
  it('names the periods whose points differ and those only one set has, in the order played, and none for equal sets', () => {
    const overtime = { kind: PeriodKind.OVERTIME, periodNumber: 1, score: 2 };
    expect(periodsThatDiffer([...quarters(7, 3, 14), overtime], quarters(7, 4, 14, 6))).toEqual([
      { kind: PeriodKind.REGULAR, periodNumber: 2 }, { kind: PeriodKind.REGULAR, periodNumber: 4 }, { kind: PeriodKind.OVERTIME, periodNumber: 1 },
    ]);
    expect(periodsThatDiffer(quarters(7, 3), quarters(7, 3))).toEqual([]);
  });
});
