import { expect } from '@jest/globals';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRemoval,
  GameSideStatus,
  ProviderCode,
  SeasonScheduleState,
  AdminOverrideStatus,
  AdminOverrideSubject,
  adminOverrideKeyOf,
  ParticipantStatus,
  PeriodKind,
  ProviderSyncFindingAction,
  SportEventParticipantStatus,
  StartPrecision,
  Sport,
  SportStat,
  type AdminOverrideRecord,
  type AdminOverrideRemovalConsequence,
  type AdminOverrideFactAt,
  type AdminOverrideLocation,
  type AdminOverrideStoredValue,
} from '@poolmaster/shared/domain';
import { toAdminOverrideActionResponse, toAdminOverrideResponse, toAdminOverrideSubjectRowResponse, toAdminOverrideTogetherResponse, toStandingAdminOverridesResponse } from '../../../packages/core-api/src/mappers/admin-overrides.mapper';
import { namedAt, type OverrideFixture } from '../../support/standing-overrides';

// A root admin's override as the API answers it (#3281): each stored value read by its fact's
// codec, and each action's consequence in the same shape on the read and on the action's answer.

const quarters = (...scores: number[]) => scores.map((score, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score }));
const ENTERED_AT = new Date('2027-01-10T12:00:00.000Z');
const HELD_AT = new Date('2027-01-11T09:00:00.000Z');
const KICKOFF = { at: '2027-01-12T01:30:00.000Z', precision: StartPrecision.DATE_TIME };

const EVENT_ID = '44444444-4444-4444-8444-444444444444';
const GAME_ID = '33333333-3333-4333-8333-333333333333';
const SIDE_ONE = { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: EVENT_ID, gameId: GAME_ID, sideNumber: 1 } as const;

function record(overrides: OverrideFixture<AdminOverrideRecord> = {}): AdminOverrideRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    fact: AdminOverrideFact.GAME_PERIOD_SCORES,
    kind: AdminOverrideKind.CORRECTION,
    status: AdminOverrideStatus.OPEN,
    subjectId: '22222222-2222-4222-8222-222222222222',
    where: SIDE_ONE,
    enteredByUserId: '55555555-5555-4555-8555-555555555555',
    enteredBy: { id: '55555555-5555-4555-8555-555555555555', firstName: 'Ada', lastName: 'Admin', username: 'ada', email: 'ada@example.test' },
    enteredAt: ENTERED_AT,
    note: 'The official scoresheet has it.',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    closeReason: null,
    closedValue: null,
    ...overrides,
  };
}

const RESETTLE = { seasonSlotId: '55555555-5555-4555-8555-555555555555', resettles: { contests: 3, leagues: 2 }, standsYearClosed: { contests: 1, leagues: 1 } };
const DUE = new Date('2027-01-12T12:30:00.000Z');

describe('toAdminOverrideResponse', () => {
  it('answers a correction of a side\'s final score with its score and shoot-out kicks apart, the feed\'s final held against it, and no periods differing (#3284)', () => {
    const override = record({ fact: AdminOverrideFact.GAME_SIDE_SCORE, where: SIDE_ONE, heldFeedValue: { score: 27, shootoutScore: null }, heldFeedValueAt: HELD_AT });

    const response = toAdminOverrideResponse({ override, value: { score: 24, shootoutScore: 4 }, consequences: [], yearClosed: false });

    expect(response.adminOverride).toMatchObject({
      fact: AdminOverrideFact.GAME_SIDE_SCORE,
      value: { fact: AdminOverrideFact.GAME_SIDE_SCORE, score: 24, shootoutScore: 4 },
      heldFeedValue: { fact: AdminOverrideFact.GAME_SIDE_SCORE, score: 27, shootoutScore: null },
      periodsDifferingFromFeed: [],
    });
  });

  it('answers a standing correction of a side\'s periods with its value, the feed\'s set held against it, the periods that differ, who entered it, and each action\'s consequence', () => {
    const override = record({ heldFeedValue: quarters(3, 3, 14), heldFeedValueAt: HELD_AT });

    const response = toAdminOverrideResponse({
      override,
      value: quarters(7, 3, 14),
      consequences: [
        { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: quarters(3, 3, 14), automaticResettle: RESETTLE },
        { action: ProviderSyncFindingAction.KEEP_OVERRIDE, keptAgainst: quarters(3, 3, 14) },
      ],
      yearClosed: false,
    });

    expect(response.adminOverride).toEqual({
      id: override.id,
      fact: AdminOverrideFact.GAME_PERIOD_SCORES,
      kind: AdminOverrideKind.CORRECTION,
      status: AdminOverrideStatus.OPEN,
      where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: EVENT_ID, gameId: GAME_ID, sideNumber: 1 },
      note: 'The official scoresheet has it.',
      enteredBy: { id: override.enteredByUserId, displayName: 'Ada Admin' },
      enteredAt: ENTERED_AT.toISOString(),
      value: { fact: AdminOverrideFact.GAME_PERIOD_SCORES, periods: quarters(7, 3, 14) },
      heldFeedValue: { fact: AdminOverrideFact.GAME_PERIOD_SCORES, periods: quarters(3, 3, 14) },
      heldFeedValueAt: HELD_AT.toISOString(),
      periodsDifferingFromFeed: [{ kind: PeriodKind.REGULAR, periodNumber: 1 }],
      keptAgainstFeedValue: null,
      closeReason: null,
      closedValue: null,
      actions: [
        { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: { fact: AdminOverrideFact.GAME_PERIOD_SCORES, periods: quarters(3, 3, 14) }, automaticResettle: RESETTLE },
        { action: ProviderSyncFindingAction.KEEP_OVERRIDE, keptAgainst: { fact: AdminOverrideFact.GAME_PERIOD_SCORES, periods: quarters(3, 3, 14) } },
      ],
      yearClosed: false,
    });
  });

  it('answers removing a correction past its event\'s sync window with the feed value it writes and when the feed sent it, and a fill\'s removal, or one left to the feed\'s next write, with neither (#3502, #3285)', () => {
    const override = record({ heldFeedValue: quarters(3, 3, 14), heldFeedValueAt: HELD_AT });
    const actionsOf = (consequence: AdminOverrideRemovalConsequence) => toAdminOverrideResponse({ override, value: quarters(7, 3, 14), consequences: [consequence], yearClosed: false }).adminOverride.actions;

    expect(actionsOf({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE, feedValue: quarters(3, 3, 14), feedValueAt: HELD_AT, providerCode: ProviderCode.BALLDONTLIE, automaticResettle: RESETTLE })).toEqual([
      { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE, feedValue: { fact: AdminOverrideFact.GAME_PERIOD_SCORES, periods: quarters(3, 3, 14) }, feedValueAt: HELD_AT.toISOString(), automaticResettle: RESETTLE },
    ]);
    expect(actionsOf({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null })).toEqual([
      { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null },
    ]);
    // A correction left to the feed's next write (#3285) carries neither a value nor a time either.
    expect(actionsOf({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.FEEDS_NEXT_WRITE, automaticResettle: null })).toEqual([
      { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.FEEDS_NEXT_WRITE, automaticResettle: null },
    ]);
  });

  it('answers a closed kickoff fill whose admin is gone with what it held at close, no value now, no differing periods, and the actions a replaced fill offers', () => {
    const override = record({
      fact: AdminOverrideFact.GAME_KICKOFF, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, where: { subject: AdminOverrideSubject.GAME, sportEventId: EVENT_ID, gameId: GAME_ID }, enteredByUserId: null, enteredBy: null,
      closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: KICKOFF,
    });

    const response = toAdminOverrideResponse({
      override,
      value: null,
      consequences: [
        { action: ProviderSyncFindingAction.PUT_VALUE_BACK, valueBecomes: KICKOFF, replaces: null, automaticResettle: null },
        { action: ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL },
      ],
      yearClosed: false,
    });

    const kickoff = { fact: AdminOverrideFact.GAME_KICKOFF, kickoff: KICKOFF.at, precision: StartPrecision.DATE_TIME };
    expect(response.adminOverride).toMatchObject({
      enteredBy: null, value: null, heldFeedValue: null, heldFeedValueAt: null, periodsDifferingFromFeed: [], closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: kickoff,
      actions: [{ action: ProviderSyncFindingAction.PUT_VALUE_BACK, valueBecomes: kickoff, replaces: null, automaticResettle: null }, { action: ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL }],
    });
  });

  it('answers an Event Field row\'s status correction keyed by its row, with the feed\'s status held against it and no differing period (#3286)', () => {
    const fieldRowId = '66666666-6666-4666-8666-666666666666';
    const override = record({
      fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: fieldRowId, where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: EVENT_ID, sportEventParticipantId: fieldRowId },
      heldFeedValue: SportEventParticipantStatus.ACTIVE, heldFeedValueAt: HELD_AT,
    });

    const response = toAdminOverrideResponse({ override, value: SportEventParticipantStatus.WITHDRAWN, consequences: [], yearClosed: false });

    expect(response.adminOverride).toMatchObject({
      fact: AdminOverrideFact.FIELD_ROW_STATUS,
      where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: EVENT_ID, sportEventParticipantId: fieldRowId },
      value: { fact: AdminOverrideFact.FIELD_ROW_STATUS, status: SportEventParticipantStatus.WITHDRAWN },
      heldFeedValue: { fact: AdminOverrideFact.FIELD_ROW_STATUS, status: SportEventParticipantStatus.ACTIVE },
      periodsDifferingFromFeed: [],
    });
  });

  it('answers a correction of a player\'s box score stat as its number, keyed by its stat row and placed by its Game, player and stat, the feed\'s number held against it (#3284)', () => {
    const statRowId = '88888888-8888-4888-8888-888888888888';
    const where = { subject: AdminOverrideSubject.GAME_PLAYER_STAT, sportEventId: EVENT_ID, gameId: GAME_ID, participantId: 'player-1', stat: SportStat.RUSHING_YARDS } as const;
    const override = record({ fact: AdminOverrideFact.GAME_PLAYER_STAT, subjectId: statRowId, where, heldFeedValue: 112, heldFeedValueAt: HELD_AT });

    const response = toAdminOverrideResponse({ override, value: 121, consequences: [], yearClosed: false });

    expect(response.adminOverride).toMatchObject({
      fact: AdminOverrideFact.GAME_PLAYER_STAT,
      where,
      value: { fact: AdminOverrideFact.GAME_PLAYER_STAT, value: 121 },
      heldFeedValue: { fact: AdminOverrideFact.GAME_PLAYER_STAT, value: 112 },
      periodsDifferingFromFeed: [],
    });
  });

  it('answers a golfer\'s round, a runner\'s race result, a field row\'s place and a Season\'s schedule each in its own shape, the stored value read back whole (#3284, #2644)', () => {
    const fieldRow = { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: EVENT_ID, sportEventParticipantId: '66666666-6666-4666-8666-666666666666' } as const;
    const season = { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' } as const;
    const answered = (override: AdminOverrideRecord, value: AdminOverrideStoredValue) => toAdminOverrideResponse({ override, value, consequences: [], yearClosed: false }).adminOverride.value;

    expect([
      answered(record({ fact: AdminOverrideFact.STROKE_PLAY_ROUND, where: SIDE_ONE }), { strokes: 70, scoreToPar: -2, thru: 18, status: GameSideStatus.FINISHED }),
      answered(record({ fact: AdminOverrideFact.RACE_RESULT, where: SIDE_ONE }), { status: GameSideStatus.FINISHED, position: 3 }),
      answered(record({ fact: AdminOverrideFact.FIELD_ROW_PLACE, where: fieldRow }), { position: 2, displayPosition: 'T2' }),
      answered(record({ fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, kind: AdminOverrideKind.FILL, where: season }), SeasonScheduleState.COMPLETE),
    ]).toEqual([
      { fact: AdminOverrideFact.STROKE_PLAY_ROUND, strokes: 70, scoreToPar: -2, thru: 18, status: GameSideStatus.FINISHED },
      { fact: AdminOverrideFact.RACE_RESULT, status: GameSideStatus.FINISHED, position: 3 },
      { fact: AdminOverrideFact.FIELD_ROW_PLACE, position: 2, displayPosition: 'T2' },
      { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, scheduleState: SeasonScheduleState.COMPLETE },
    ]);
  });

  it('answers each number fact of an Event Field row in its own shape (#3286)', () => {
    const where = { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: EVENT_ID, sportEventParticipantId: '66666666-6666-4666-8666-666666666666' } as const;
    const valueOf = (fact: typeof AdminOverrideFact.FIELD_ROW_RANKING | typeof AdminOverrideFact.FIELD_ROW_SEED | typeof AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, value: number) => toAdminOverrideResponse({ override: record({ fact, kind: AdminOverrideKind.FILL, where }), value, consequences: [], yearClosed: false }).adminOverride.value;

    expect([valueOf(AdminOverrideFact.FIELD_ROW_RANKING, 4), valueOf(AdminOverrideFact.FIELD_ROW_SEED, 2), valueOf(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, 12.5)]).toEqual([
      { fact: AdminOverrideFact.FIELD_ROW_RANKING, ranking: 4 },
      { fact: AdminOverrideFact.FIELD_ROW_SEED, seedNumber: 2 },
      { fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, oddsToWin: 12.5 },
    ]);
  });

  it('answers a Season slot\'s closed start fill keyed by its slot, with the start it held at close and its precision (#3498)', () => {
    const where = { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId: 'slot-1' } as const;
    const override = record({ fact: AdminOverrideFact.SEASON_SLOT_START, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, where, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: KICKOFF });

    const response = toAdminOverrideResponse({ override, value: null, consequences: [], yearClosed: false });

    expect(response.adminOverride).toMatchObject({ where, value: null, closedValue: { fact: AdminOverrideFact.SEASON_SLOT_START, startsAt: KICKOFF.at, precision: StartPrecision.DATE_TIME } });
  });

  it('answers each of a participant\'s own facts in its own shape, keyed by the participant, the feed\'s name held against a corrected one (#3285)', () => {
    const participantId = '77777777-7777-4777-8777-777777777777';
    const where = { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: 'league-1', participantId } as const;
    const name = toAdminOverrideResponse({
      override: record({ fact: AdminOverrideFact.PARTICIPANT_NAME, subjectId: participantId, where, heldFeedValue: { name: 'Nicolai Hojgaard', firstName: 'Nicolai', lastName: 'Hojgaard' }, heldFeedValueAt: HELD_AT }),
      value: { name: 'Nicolai Højgaard', firstName: 'Nicolai', lastName: 'Højgaard' }, consequences: [], yearClosed: false,
    }).adminOverride;
    const valueOf = (fact: typeof AdminOverrideFact.PARTICIPANT_NATIONALITY | typeof AdminOverrideFact.PARTICIPANT_STATUS, value: string) => toAdminOverrideResponse({ override: record({ fact, subjectId: participantId, where }), value, consequences: [], yearClosed: false }).adminOverride.value;

    expect([name.where, name.value, name.heldFeedValue, name.periodsDifferingFromFeed]).toEqual([
      where,
      { fact: AdminOverrideFact.PARTICIPANT_NAME, name: 'Nicolai Højgaard', firstName: 'Nicolai', lastName: 'Højgaard' },
      { fact: AdminOverrideFact.PARTICIPANT_NAME, name: 'Nicolai Hojgaard', firstName: 'Nicolai', lastName: 'Hojgaard' },
      [],
    ]);
    expect([valueOf(AdminOverrideFact.PARTICIPANT_NATIONALITY, 'DEN'), valueOf(AdminOverrideFact.PARTICIPANT_STATUS, ParticipantStatus.INACTIVE)]).toEqual([
      { fact: AdminOverrideFact.PARTICIPANT_NATIONALITY, nationality: 'DEN' },
      { fact: AdminOverrideFact.PARTICIPANT_STATUS, status: ParticipantStatus.INACTIVE },
    ]);
  });

  it('answers an event\'s own name and venue each in its own shape, keyed by the event alone, the feed\'s name held against a corrected one (#3285)', () => {
    const where = { subject: AdminOverrideSubject.EVENT, sportEventId: EVENT_ID, sportLeagueId: 'league-1' } as const;
    const name = toAdminOverrideResponse({
      override: record({ fact: AdminOverrideFact.EVENT_NAME, subjectId: EVENT_ID, where, heldFeedValue: 'Open Championship', heldFeedValueAt: HELD_AT }),
      value: 'The Open', consequences: [], yearClosed: false,
    }).adminOverride;
    const venue = toAdminOverrideResponse({ override: record({ fact: AdminOverrideFact.EVENT_VENUE, kind: AdminOverrideKind.FILL, subjectId: EVENT_ID, where }), value: 'Royal Birkdale', consequences: [], yearClosed: false }).adminOverride;

    expect([name.where, name.value, name.heldFeedValue, venue.value]).toEqual([
      { subject: AdminOverrideSubject.EVENT, sportEventId: EVENT_ID },
      { fact: AdminOverrideFact.EVENT_NAME, name: 'The Open' },
      { fact: AdminOverrideFact.EVENT_NAME, name: 'Open Championship' },
      { fact: AdminOverrideFact.EVENT_VENUE, venue: 'Royal Birkdale' },
    ]);
  });

  it('names no differing period for a correction the feed has sent nothing against, or whose side holds no periods now', () => {
    const noHeld = toAdminOverrideResponse({ override: record(), value: quarters(7), consequences: [], yearClosed: false });
    const noValue = toAdminOverrideResponse({ override: record({ heldFeedValue: quarters(3), heldFeedValueAt: HELD_AT }), value: null, consequences: [], yearClosed: true });

    expect([noHeld.adminOverride.periodsDifferingFromFeed, noValue.adminOverride.periodsDifferingFromFeed]).toEqual([[], []]);
  });
});

/** A field row's valuation in slot slot-1's tier set. */
const VALUATION_ONE = { subject: AdminOverrideSubject.SLOT_VALUATION, sportEventId: EVENT_ID, sportEventParticipantId: 'row-1', seasonSlotId: 'slot-1', valuationId: 'valuation-1' } as const;

describe('toAdminOverrideActionResponse', () => {
  it('answers what the action did: the override, the place to read again, the consequence in its fact\'s shape, and the Re-settle it left waiting', () => {
    const response = toAdminOverrideActionResponse({
      adminOverrideId: '11111111-1111-4111-8111-111111111111',
      fact: AdminOverrideFact.GAME_PERIOD_SCORES,
      where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: '44444444-4444-4444-8444-444444444444', gameId: GAME_ID, sideNumber: 1 },
      consequence: { action: ProviderSyncFindingAction.PUT_VALUE_BACK, valueBecomes: quarters(7), replaces: quarters(3), automaticResettle: RESETTLE },
      resettleQueued: { seasonSlotId: RESETTLE.seasonSlotId, dueAt: DUE },
    });

    expect(response).toEqual({
      adminOverrideId: '11111111-1111-4111-8111-111111111111',
      where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: '44444444-4444-4444-8444-444444444444', gameId: GAME_ID, sideNumber: 1 },
      consequence: {
        action: ProviderSyncFindingAction.PUT_VALUE_BACK,
        valueBecomes: { fact: AdminOverrideFact.GAME_PERIOD_SCORES, periods: quarters(7) },
        replaces: { fact: AdminOverrideFact.GAME_PERIOD_SCORES, periods: quarters(3) },
        automaticResettle: RESETTLE,
      },
      resettleQueued: { seasonSlotId: RESETTLE.seasonSlotId, dueAt: DUE.toISOString() },
    });
  });

  it('answers removing a participant\'s correction with the participant to read again, and the feed\'s next write to bring its value back (#3285)', () => {
    const where = { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: 'league-1', participantId: 'participant-1' } as const;
    const season = { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' } as const;
    const removed = (at: typeof where | typeof season) => toAdminOverrideActionResponse({
      adminOverrideId: '11111111-1111-4111-8111-111111111111',
      fact: AdminOverrideFact.PARTICIPANT_NATIONALITY,
      where: at,
      consequence: { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.FEEDS_NEXT_WRITE, automaticResettle: null },
      resettleQueued: null,
    });

    expect([removed(where), removed(season)].map(({ where: answered, consequence }) => [answered, consequence])).toEqual([
      [where, { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.FEEDS_NEXT_WRITE, automaticResettle: null }],
      [season, { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.FEEDS_NEXT_WRITE, automaticResettle: null }],
    ]);
  });
});

describe('one row of overrides (#3284 slices 7+8)', () => {
  const FINAL_ID = '66666666-6666-4666-8666-666666666666';
  const periods = record();
  const final = record({ id: FINAL_ID, fact: AdminOverrideFact.GAME_SIDE_SCORE, where: SIDE_ONE });

  it('answers a row with its subject, where it is, each value as its own read has it with its open finding, and the overrides named for each together action', () => {
    const response = toAdminOverrideSubjectRowResponse({
      subject: { subject: AdminOverrideSubject.GAME_SIDE, subjectId: periods.subjectId },
      where: SIDE_ONE,
      values: [
        { override: periods, value: quarters(7), consequences: [], yearClosed: false, openFindingId: 'finding-1' },
        { override: final, value: { score: 7, shootoutScore: null }, consequences: [], yearClosed: false, openFindingId: null },
      ],
      together: [{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, adminOverrideIds: [periods.id, FINAL_ID] }],
    });

    expect(response).toMatchObject({
      subject: AdminOverrideSubject.GAME_SIDE,
      subjectId: periods.subjectId,
      where: SIDE_ONE,
      together: [{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, adminOverrideIds: [periods.id, FINAL_ID] }],
    });
    expect(response.values.map(({ id, fact, openFindingId }) => ({ id, fact, openFindingId }))).toEqual([
      { id: periods.id, fact: AdminOverrideFact.GAME_PERIOD_SCORES, openFindingId: 'finding-1' },
      { id: FINAL_ID, fact: AdminOverrideFact.GAME_SIDE_SCORE, openFindingId: null },
    ]);
    expect(response.values[0]).toEqual({ ...toAdminOverrideResponse({ override: periods, value: quarters(7), consequences: [], yearClosed: false }).adminOverride, openFindingId: 'finding-1' });
  });

  it('answers acting on a row together with each override\'s result and each automatic Re-settle it left waiting', () => {
    const removed = { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: null, automaticResettle: RESETTLE } as const;
    const result = (adminOverrideId: string, fact: AdminOverrideFact) => ({ adminOverrideId, fact, where: SIDE_ONE, consequence: removed, resettleQueued: { seasonSlotId: RESETTLE.seasonSlotId, dueAt: DUE } });

    const response = toAdminOverrideTogetherResponse({
      results: [result(periods.id, AdminOverrideFact.GAME_PERIOD_SCORES), result(FINAL_ID, AdminOverrideFact.GAME_SIDE_SCORE)],
      resettlesQueued: [{ seasonSlotId: RESETTLE.seasonSlotId, dueAt: DUE }],
    });

    expect(response.results.map(({ adminOverrideId }) => adminOverrideId)).toEqual([periods.id, FINAL_ID]);
    expect(response.results[0]).toEqual(toAdminOverrideActionResponse(result(periods.id, AdminOverrideFact.GAME_PERIOD_SCORES)));
    expect(response.resettlesQueued).toEqual([{ seasonSlotId: RESETTLE.seasonSlotId, dueAt: DUE.toISOString() }]);
  });
});

describe('toAdminOverrideActionResponse, for a Season and a valuation', () => {
  it('answers the place to read again by the Season\'s league and id, and by a valuation\'s event, row and slot (#2644, #3287)', () => {
    const whereOf = (fact: AdminOverrideFact, where: AdminOverrideLocation) => toAdminOverrideActionResponse({
      adminOverrideId: 'override-1',
      fact,
      where,
      consequence: { action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null },
      resettleQueued: null,
    }).where;

    expect([
      whereOf(AdminOverrideFact.SEASON_SCHEDULE_STATE, { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' }),
      whereOf(AdminOverrideFact.SLOT_VALUATION_PRICE, VALUATION_ONE),
    ]).toEqual([
      { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' },
      { subject: AdminOverrideSubject.SLOT_VALUATION, sportEventId: EVENT_ID, sportEventParticipantId: 'row-1', seasonSlotId: 'slot-1' },
    ]);
  });

  it('answers a tier override\'s value as its tier key and a price override\'s as its price (#3287)', () => {
    const valueOf = (fact: typeof AdminOverrideFact.SLOT_VALUATION_TIER | typeof AdminOverrideFact.SLOT_VALUATION_PRICE, value: string | number) => toAdminOverrideResponse({ override: record({ fact, kind: AdminOverrideKind.CORRECTION, where: VALUATION_ONE }), value, consequences: [], yearClosed: false }).adminOverride.value;

    expect([valueOf(AdminOverrideFact.SLOT_VALUATION_TIER, 'TIER_2'), valueOf(AdminOverrideFact.SLOT_VALUATION_PRICE, 750)]).toEqual([
      { fact: AdminOverrideFact.SLOT_VALUATION_TIER, tierKey: 'TIER_2' },
      { fact: AdminOverrideFact.SLOT_VALUATION_PRICE, price: 750 },
    ]);
  });
});

describe('adminOverrideKeyOf', () => {
  it('names an override\'s fact and the row it is keyed by, for each fact', () => {
    expect(adminOverrideKeyOf({ fact: AdminOverrideFact.GAME_KICKOFF, subjectId: 'game-1' })).toEqual({ fact: AdminOverrideFact.GAME_KICKOFF, subjectId: 'game-1' });
    expect(adminOverrideKeyOf({ fact: AdminOverrideFact.GAME_PERIOD_SCORES, subjectId: 'side-result-1' })).toEqual({ fact: AdminOverrideFact.GAME_PERIOD_SCORES, subjectId: 'side-result-1' });
    expect(adminOverrideKeyOf({ fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: 'field-row-1' })).toEqual({ fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: 'field-row-1' });
  });
});

describe('toStandingAdminOverridesResponse', () => {
  it('lists each standing override with its event or Season named, linked out by its Game, its side, a player\'s stat in a Game, its Event Field row, its Season, its Season slot, its participant or the event itself (#3285), or its row\'s valuation in a slot (#3287)', () => {
    const sportEventName = { name: 'The Open', weekName: null };
    const listed = (id: string, at: AdminOverrideFactAt) => {
      const { kind, subjectId, enteredByUserId, enteredAt, note, keptAgainstFeedValue, heldFeedValue, heldFeedValueAt } = record({ id, ...at });
      return {
        override: {
          id, ...at, kind, subjectId, enteredByUserId, enteredAt, note, keptAgainstFeedValue, heldFeedValue, heldFeedValueAt,
          status: AdminOverrideStatus.OPEN,
          named: namedAt(at.where, { sportEventName: sportEventName.name, sportLeagueSeasonName: '2026' }),
          sportLeague: { id: 'league-1', name: 'PGA TOUR', sport: Sport.GOLF, sportUrlSegment: 'golf' },
          enteredBy: null,
          lastSyncRunId: null,
          openFindingId: null,
        },
        value: null,
      };
    };
    // Each override as the one standing override of its row: the list groups them (AdminOverrideActions.listStanding).
    const rowOf = (view: ReturnType<typeof listed>) => ({ subject: { subject: view.override.where.subject, subjectId: view.override.subjectId }, overrides: [view] });
    const response = toStandingAdminOverridesResponse([
      rowOf(listed('kickoff', { fact: AdminOverrideFact.GAME_KICKOFF, where: { subject: AdminOverrideSubject.GAME, sportEventId: EVENT_ID, gameId: GAME_ID } })),
      rowOf(listed('periods', { fact: AdminOverrideFact.GAME_PERIOD_SCORES, where: SIDE_ONE })),
      rowOf(listed('stat', { fact: AdminOverrideFact.GAME_PLAYER_STAT, where: { subject: AdminOverrideSubject.GAME_PLAYER_STAT, sportEventId: EVENT_ID, gameId: GAME_ID, participantId: 'player-1', stat: SportStat.RUSHING_YARDS } })),
      rowOf(listed('ranking', { fact: AdminOverrideFact.FIELD_ROW_RANKING, where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: EVENT_ID, sportEventParticipantId: 'row-1' } })),
      rowOf(listed('schedule', { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, where: { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' } })),
      rowOf(listed('slot-start', { fact: AdminOverrideFact.SEASON_SLOT_START, where: { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId: 'slot-1' } })),
      rowOf(listed('name', { fact: AdminOverrideFact.PARTICIPANT_NAME, where: { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: 'league-1', participantId: 'participant-1' } })),
      rowOf(listed('tier', { fact: AdminOverrideFact.SLOT_VALUATION_TIER, where: VALUATION_ONE })),
      rowOf(listed('venue', { fact: AdminOverrideFact.EVENT_VENUE, where: { subject: AdminOverrideSubject.EVENT, sportEventId: EVENT_ID, sportLeagueId: 'league-1' } })),
    ]);
    const sportEvent = { id: EVENT_ID, ...sportEventName };
    expect(response.rows.map((row) => [row.subject, row.standingOverrides.length])).toEqual([
      [AdminOverrideSubject.GAME, 1], [AdminOverrideSubject.GAME_SIDE, 1], [AdminOverrideSubject.GAME_PLAYER_STAT, 1], [AdminOverrideSubject.FIELD_ROW, 1], [AdminOverrideSubject.SEASON, 1], [AdminOverrideSubject.SEASON_SLOT, 1], [AdminOverrideSubject.PARTICIPANT, 1], [AdminOverrideSubject.SLOT_VALUATION, 1], [AdminOverrideSubject.EVENT, 1],
    ]);
    expect(response.rows.flatMap((row) => row.standingOverrides).map((each) => [each.id, each.where, each.enteredBy, each.value])).toEqual([
      ['kickoff', { subject: AdminOverrideSubject.GAME, sportEvent, gameId: GAME_ID }, null, null],
      ['periods', { subject: AdminOverrideSubject.GAME_SIDE, sportEvent, gameId: GAME_ID, sideNumber: 1 }, null, null],
      ['stat', { subject: AdminOverrideSubject.GAME_PLAYER_STAT, sportEvent, gameId: GAME_ID, participantId: 'player-1', stat: SportStat.RUSHING_YARDS }, null, null],
      ['ranking', { subject: AdminOverrideSubject.FIELD_ROW, sportEvent, sportEventParticipantId: 'row-1' }, null, null],
      ['schedule', { subject: AdminOverrideSubject.SEASON, sportLeagueSeason: { id: 'season-1', name: '2026' } }, null, null],
      ['slot-start', { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueSeason: { id: 'season-1', name: '2026' }, seasonSlot: { id: 'slot-1', name: 'The Masters', slotKind: 'TOURNAMENT', weekNumber: null } }, null, null],
      ['name', { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: 'league-1', participant: { id: 'participant-1', name: 'Pat Doe' } }, null, null],
      ['tier', { subject: AdminOverrideSubject.SLOT_VALUATION, sportEvent, sportEventParticipantId: 'row-1', seasonSlotId: 'slot-1' }, null, null],
      ['venue', { subject: AdminOverrideSubject.EVENT, sportEvent }, null, null],
    ]);
  });
});
