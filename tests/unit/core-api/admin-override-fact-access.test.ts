import { recordingDerivations } from '../../support/event-derivations';
import { jest } from '@jest/globals';
import {
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  AdminOverrideSubject,
  gameNumbered,
  MatchStatus,
  PeriodKind,
  ProviderCode,
  ProviderSyncKind,
  SeasonScheduleState,
  SeasonSlotStatus,
  SportEventParticipantStatus,
  StartPrecision,
  type AdminOverrideFactsOf,
  type AdminOverrideRecord,
  type BackgroundJobRequest,
  type FactSource,
  type FeedFactSource,
  type Contest,
  type GamePeriodScore,
  type SportEventParticipant,
  type SportEventRoundMatch,
} from '@poolmaster/shared/domain';
import type { AdminOverrideFactAccess } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-actions';
import type { SlotStatusState, SportEventRoundMatchGameSync, ValuationTierKeyAndPrice } from '@poolmaster/shared/db';
import { createAdminOverrideFactAccesses } from '../../../packages/core-api/src/modules/events/admin-override-fact-access';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';

// Where each fact a root admin may override lives, on a Game (#3281) or an Event Field row (#3286): read from its owner's rows, and
// written through the fact's own owner writer, the one the admin's entry uses.

const EVENT_ID = 'event-bracket';
const KICKOFF = new Date('2027-01-12T01:30:00.000Z');
const AT = new Date('2027-01-10T12:00:00.000Z');
const ADMIN: Extract<FactSource, { kind: 'ADMIN' }> = { kind: 'ADMIN', userId: 'admin-1', note: 'The league published it.' };
const FEED: FeedFactSource = { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE };
/** The facts of one side of a Game, and of an Event Field row. */
type SideFact = AdminOverrideFactsOf<typeof AdminOverrideSubject.GAME_SIDE>;
type FieldRowFact = AdminOverrideFactsOf<typeof AdminOverrideSubject.FIELD_ROW>;
/** An Event Field row ranked 3, seeded 2, at odds of 12.5, and withdrawn. */
const FIELD_ROW: SportEventParticipant = {
  id: 'field-row-1', sportEventId: EVENT_ID, participantId: 'participant-1', status: SportEventParticipantStatus.WITHDRAWN, ranking: 3, seedNumber: 2, oddsToWin: 12.5,
  createdAt: AT, updatedAt: AT,
};
const QUARTERS: GamePeriodScore[] = [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }, { kind: PeriodKind.REGULAR, periodNumber: 2, score: 3 }];
const SETTLED_SLOT: SlotStatusState = {
  sportEventId: EVENT_ID, seasonSlotId: 'slot-1', sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1',
  status: SeasonSlotStatus.COMPLETED, isTestData: false, feedFinal: true, matchStatuses: [],
};
const SHOOTOUT: GamePeriodScore = { kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: 4 };

/** The bracket with match 1 decided, kicking off at `KICKOFF`, its Game 1's side 1 holding a final of 17, two quarters and a shoot-out, and a Game 2 with no kickoff. */
function bracket(): SportEventRoundMatch[] {
  return eightTeamBracket(EVENT_ID).map((match) => {
    if (match.matchNumber !== 1 || match.roundNumber !== 1) return match;
    const first = expectDefined(gameNumbered(match, 1), 'game 1');
    const played = { ...first, status: MatchStatus.COMPLETED, sideResults: first.sideResults.map((result) => (result.sideNumber === 1 ? { ...result, score: 17, periodScores: [...QUARTERS, SHOOTOUT] } : { ...result, score: null, periodScores: [] })) };
    return { ...match, status: MatchStatus.COMPLETED, scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME, games: [played, { ...first, id: 'game-2', gameNumber: 2, scheduledDate: null, scheduledDatePrecision: null }] };
  });
}

/** How the feed writes the fact back after a correction's removal; null for a fact no feed writes back. */
function feedOf<Value, Fact extends AdminOverrideFact>(access: AdminOverrideFactAccess<Value, Fact>) {
  return access.afterRemoval.kind === 'FEED' ? access.afterRemoval : null;
}

function setup() {
  const matches = bracket();
  const match = expectDefined(matches.find((each) => each.roundNumber === 1 && each.matchNumber === 1), 'match 1');
  const gameOneId = expectDefined(gameNumbered(match, 1), 'game 1').id;
  const updateMatch = jest.fn(async () => match);
  const applySync = jest.fn(async (_sync: SportEventRoundMatchGameSync, _jobs?: readonly BackgroundJobRequest[]) => undefined);
  const saveSidePeriodScores = jest.fn(async () => undefined);
  const saveSideFinal = jest.fn(async () => undefined);
  const findBySportEvents = jest.fn(async (_ids: readonly string[]) => matches);
  const findBySportEvent = jest.fn(async (_id: string) => matches);
  // The decided match's slot is COMPLETED, and a COMPLETED squares contest was played on its Game 1.
  const slotsOf = jest.fn(async (_ids: readonly string[]) => [{ ...SETTLED_SLOT, seasonSlotId: match.slot.seasonSlotId }]);
  const squaresOn = jest.fn(async (gameIds: readonly string[]) => gameIds.includes(gameOneId) ? [{ squaresGame: { sportEventRoundMatchGameId: gameOneId } } as Contest] : []);
  const fieldRows: SportEventParticipant[] = [FIELD_ROW];
  const findByIds = jest.fn(async (ids: readonly string[]) => fieldRows.filter((row) => ids.includes(row.id)));
  const writeNumberValue = jest.fn(async () => undefined);
  const writeStatus = jest.fn(async () => undefined);
  const event = new InMemorySportEvents().addEvent({ id: EVENT_ID });
  const requireEvent = jest.fn(async (_sportEventId: string) => event);
  // Season season-1 is stated complete; any other Season is unstated.
  const findScheduleStates = jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, id === 'season-1' ? SeasonScheduleState.COMPLETE : null] as const)));
  const writeByAdmin = jest.fn(async () => undefined);
  const findTierKeysAndPrices = jest.fn(async (ids: readonly string[]): Promise<ValuationTierKeyAndPrice[]> => ids.map((id) => ({ id, tierKey: 'TIER_2', price: 750 })));
  const writeValuationByHand = jest.fn(async () => undefined);
  const recalculateValuation = jest.fn(async () => undefined);
  const accesses = createAdminOverrideFactAccesses({
    derivations: recordingDerivations(),
    matches: { findBySportEvent, findBySportEvents },
    bracket: { updateMatch },
    games: { applySync },
    results: { saveSidePeriodScores, saveSideFinal },
    slots: { findBySportEvents: slotsOf },
    contests: { findSquaresOnGames: squaresOn },
    domainEvents: testDomainEvents(),
    fieldRows: { findByIds },
    field: { writeNumberValue, writeStatus, requireEvent },
    seasons: { findScheduleStates },
    seasonSchedule: { writeByAdmin },
    valuations: { findTierKeysAndPrices },
    tiering: { writeValuationByHand, recalculateValuation },
  });
  const base: Omit<AdminOverrideRecord, 'where'> = {
    id: 'override-1',
    fact: AdminOverrideFact.GAME_KICKOFF,
    kind: AdminOverrideKind.FILL,
    status: AdminOverrideStatus.OPEN,
    subjectId: gameOneId,
    enteredByUserId: 'admin-1',
    enteredBy: null,
    enteredAt: AT,
    note: 'The league published it.',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    closeReason: null,
    closedValue: null,
  };
  /** A kickoff override of the Game (Game 1 unless named). */
  const atGame = (gameId = gameOneId, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.GAME_KICKOFF> => ({
    ...base, subjectId: gameId, ...overrides, fact: AdminOverrideFact.GAME_KICKOFF, where: { subject: AdminOverrideSubject.GAME, sportEventId: EVENT_ID, gameId },
  });
  /** A correction of one side of Game 1's fact. */
  const sideOverride = <Fact extends SideFact>(fact: Fact, sideNumber: number, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>>): AdminOverrideRecord<Fact> => ({
    ...base, kind: AdminOverrideKind.CORRECTION, subjectId: 'side-result', ...overrides, fact,
    where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: EVENT_ID, gameId: gameOneId, sideNumber },
  });
  /** A period-scores correction of one side of Game 1. */
  const atSide = (sideNumber: number, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}) => sideOverride(AdminOverrideFact.GAME_PERIOD_SCORES, sideNumber, overrides);
  /** A final-score correction of one side of Game 1. */
  const atSideFinal = (sideNumber: number, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}) => sideOverride(AdminOverrideFact.GAME_SIDE_SCORE, sideNumber, overrides);
  /** An override of one of the Event Field row's facts (the ranked row unless named). */
  const atFieldRow = <Fact extends FieldRowFact>(fact: Fact, sportEventParticipantId = FIELD_ROW.id, overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<Fact> => ({
    ...base, subjectId: sportEventParticipantId, ...overrides, fact,
    where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: EVENT_ID, sportEventParticipantId },
  });
  /** A stated schedule of a Season (season-1 unless named). */
  const atSeason = (sportLeagueSeasonId = 'season-1', overrides: Partial<Omit<AdminOverrideRecord, 'fact' | 'where'>> = {}): AdminOverrideRecord<typeof AdminOverrideFact.SEASON_SCHEDULE_STATE> => ({
    ...base, subjectId: sportLeagueSeasonId, ...overrides, fact: AdminOverrideFact.SEASON_SCHEDULE_STATE,
    where: { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId },
  });
  /** An override of the Event Field row's tier or price in slot slot-1's set. */
  const atValuation = <Fact extends typeof AdminOverrideFact.SLOT_VALUATION_TIER | typeof AdminOverrideFact.SLOT_VALUATION_PRICE>(fact: Fact): AdminOverrideRecord<Fact> => ({
    ...base, subjectId: 'valuation-1', fact,
    where: { subject: AdminOverrideSubject.SLOT_VALUATION, sportEventId: EVENT_ID, sportEventParticipantId: FIELD_ROW.id, seasonSlotId: 'slot-1', valuationId: 'valuation-1' },
  });
  return { accesses, atSeason, findScheduleStates, writeByAdmin, atGame, atSide, atSideFinal, atFieldRow, atValuation, findTierKeysAndPrices, writeValuationByHand, recalculateValuation, match, updateMatch, applySync, saveSidePeriodScores, saveSideFinal, findBySportEvent, findBySportEvents, slotsOf, squaresOn, findByIds, writeNumberValue, writeStatus, requireEvent, event };
}

describe('a Game\'s kickoff, for the override actions', () => {
  it('reads Game 1\'s kickoff from its match with its precision, a later Game\'s none as null, and refuses a Game the event does not hold with 404', async () => {
    const { accesses, atGame } = setup();
    const kickoff = accesses[AdminOverrideFact.GAME_KICKOFF];

    expect((await kickoff.read(atGame())).value).toEqual({ at: KICKOFF, precision: StartPrecision.DATE_TIME });
    expect((await kickoff.read(atGame('game-2'))).value).toBeNull();
    await expect(kickoff.read(atGame('no-such-game'))).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND', statusCode: 404 });
  });

  it('reads many overrides\' kickoffs by override id in one read of their events\' brackets, none read for no overrides, and fails on an override whose Game the events do not hold, naming it', async () => {
    const { accesses, atGame, findBySportEvents } = setup();
    const kickoff = accesses[AdminOverrideFact.GAME_KICKOFF];

    const values = await kickoff.readValues([atGame(), atGame('game-2', { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', { at: KICKOFF, precision: StartPrecision.DATE_TIME }], ['override-2', null]]);
    expect(findBySportEvents.mock.calls).toEqual([[[EVENT_ID]]]);
    await expect(kickoff.readValues([])).resolves.toEqual(new Map());
    expect(findBySportEvents).toHaveBeenCalledTimes(1);
    await expect(kickoff.readValues([atGame('no-such-game')])).rejects.toThrow(/Override override-1 names Game no-such-game/);
  });

  it('clears Game 1\'s kickoff on its match and a later Game\'s on the Game itself, as the admin\'s write, and writes a kickoff back the same two ways', async () => {
    const { accesses, atGame, updateMatch, applySync } = setup();
    // A root admin writes an override through the admin routes.
    const kickoff = calledVia(accesses[AdminOverrideFact.GAME_KICKOFF], { write: viaAdmin() });

    await kickoff.write(atGame(), null, ADMIN, AT);
    await kickoff.write(atGame('game-2'), null, ADMIN, AT);
    await kickoff.write(atGame(), { at: KICKOFF, precision: StartPrecision.DATE_TIME }, ADMIN, AT);
    await kickoff.write(atGame('game-2'), { at: KICKOFF, precision: StartPrecision.DATE_TIME }, ADMIN, AT);

    expect(updateMatch.mock.calls).toEqual([
      [EVENT_ID, { roundNumber: 1, matchNumber: 1 }, { kickoff: { scheduled: null, source: ADMIN } }],
      [EVENT_ID, { roundNumber: 1, matchNumber: 1 }, { kickoff: { scheduled: { at: KICKOFF, precision: StartPrecision.DATE_TIME }, source: ADMIN } }],
    ]);
    expect(applySync.mock.calls.map(([sync]) => [sync.rescheduled, sync.enterableFacts])).toEqual([
      [[{ id: 'game-2', scheduledDate: null, scheduledDatePrecision: null }], { source: ADMIN, at: AT, overrideEffects: [] }],
      [[{ id: 'game-2', scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME }], { source: ADMIN, at: AT, overrideEffects: [] }],
    ]);
  });

  it('settles nothing again and waits on no event sync, since a kickoff is fill-only and comes with the league\'s slate', async () => {
    const { accesses, atGame } = setup();

    const settled = await accesses[AdminOverrideFact.GAME_KICKOFF].settledSlotsOf([atGame()]);

    expect([...settled]).toEqual([['override-1', null]]);
    expect(feedOf(accesses[AdminOverrideFact.GAME_KICKOFF])).toBeNull();
  });
});

describe('a side\'s period scores, for the override actions', () => {

  it('reads the side\'s periods of play without its shoot-out, and null for a side with none or a side the Game does not hold', async () => {
    const { accesses, atSide } = setup();
    const periods = accesses[AdminOverrideFact.GAME_PERIOD_SCORES];

    expect((await periods.read(atSide(1))).value).toEqual(QUARTERS);
    expect((await periods.read(atSide(2))).value).toBeNull();
    expect((await periods.read(atSide(9))).value).toBeNull();
  });

  it('reads many sides\' periods of play by override id in one read, each without its shoot-out and null for a side with none', async () => {
    const { accesses, atSide, findBySportEvents } = setup();

    const values = await accesses[AdminOverrideFact.GAME_PERIOD_SCORES].readValues([atSide(1), atSide(2, { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', QUARTERS], ['override-2', null]]);
    expect(findBySportEvents).toHaveBeenCalledTimes(1);
  });

  it('writes the side\'s whole set through the match results\' one-side write, an empty set for none, and fails for an override naming no side, which the database never holds', async () => {
    const { accesses, atSide, saveSidePeriodScores } = setup();
    const periods = accesses[AdminOverrideFact.GAME_PERIOD_SCORES];
    const one = atSide(1);

    await periods.write(one, QUARTERS, ADMIN, AT);
    await periods.write(one, null, ADMIN, AT);

    expect(saveSidePeriodScores.mock.calls).toEqual([[EVENT_ID, one.where.gameId, 1, QUARTERS, ADMIN], [EVENT_ID, one.where.gameId, 1, [], ADMIN]]);
  });

  it('writes the feed\'s scores a removed correction held out through the same one-side write, as the feed\'s (#3502)', async () => {
    const { accesses, atSide, saveSidePeriodScores } = setup();
    const one = atSide(1);

    await feedOf(accesses[AdminOverrideFact.GAME_PERIOD_SCORES])?.write(one, QUARTERS, FEED, AT);

    expect(saveSidePeriodScores.mock.calls).toEqual([[EVENT_ID, one.where.gameId, 1, QUARTERS, FEED]]);
  });

  it('answers the settled slot each side\'s write leaves behind by override id, a decided Game\'s slot where a COMPLETED squares contest was played on it, in one read of the brackets, the squares contests and the slots, and waits on the scores sync', async () => {
    const { accesses, atSide, match, findBySportEvents, slotsOf, squaresOn } = setup();
    const gameTwo = atSide(1, { id: 'override-2' });

    const settled = await accesses[AdminOverrideFact.GAME_PERIOD_SCORES].settledSlotsOf([atSide(1), { ...gameTwo, where: { ...gameTwo.where, gameId: 'game-2' } }]);

    expect([...settled].map(([id, slot]) => [id, slot?.seasonSlotId ?? null])).toEqual([['override-1', match.slot.seasonSlotId], ['override-2', null]]);
    expect([findBySportEvents.mock.calls.length, squaresOn.mock.calls.length, slotsOf.mock.calls.length]).toEqual([1, 1, 1]);
    expect(feedOf(accesses[AdminOverrideFact.GAME_PERIOD_SCORES])?.syncKinds).toEqual([ProviderSyncKind.SCORES]);
  });
});

describe('an Event Field row\'s ranking, seed, odds and status, for the override actions (#3286)', () => {
  it('reads each number fact from the override\'s row, and null for a value the row does not hold', async () => {
    const { accesses, atFieldRow } = setup();

    expect((await accesses[AdminOverrideFact.FIELD_ROW_RANKING].read(atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING))).value).toBe(3);
    expect((await accesses[AdminOverrideFact.FIELD_ROW_SEED].read(atFieldRow(AdminOverrideFact.FIELD_ROW_SEED))).value).toBe(2);
    expect((await accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN].read(atFieldRow(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN))).value).toBe(12.5);
    expect((await accesses[AdminOverrideFact.FIELD_ROW_STATUS].read(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS))).value).toBe(SportEventParticipantStatus.WITHDRAWN);
  });

  it('reads many overrides\' values in one read of their rows, none for no overrides, and fails naming an override whose row is gone', async () => {
    const { accesses, atFieldRow, findByIds } = setup();
    const ranking = accesses[AdminOverrideFact.FIELD_ROW_RANKING];

    const values = await ranking.readValues([atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING), atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING, FIELD_ROW.id, { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', 3], ['override-2', 3]]);
    expect(findByIds).toHaveBeenCalledTimes(1);
    await expect(ranking.readValues([])).resolves.toEqual(new Map());
    expect(findByIds).toHaveBeenCalledTimes(1);
    await expect(ranking.readValues([atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING, 'no-such-row')])).rejects.toThrow(/Override override-1 names field row no-such-row/);
  });

  it('writes a number fact, a cleared one too, through the field\'s one hand write of that column, and queues no sync for a fill\'s removal', async () => {
    const { accesses, atFieldRow, writeNumberValue } = setup();

    await accesses[AdminOverrideFact.FIELD_ROW_SEED].write(atFieldRow(AdminOverrideFact.FIELD_ROW_SEED), 4, ADMIN, AT);
    await accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN].write(atFieldRow(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN), null, ADMIN, AT);

    expect(writeNumberValue.mock.calls).toEqual([[EVENT_ID, FIELD_ROW.id, 'seedNumber', 4, ADMIN, AT], [EVENT_ID, FIELD_ROW.id, 'oddsToWin', null, ADMIN, AT]]);
    expect([AdminOverrideFact.FIELD_ROW_RANKING, AdminOverrideFact.FIELD_ROW_SEED, AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN].map((fact) => accesses[fact].afterRemoval.kind)).toEqual(['CLEARS', 'CLEARS', 'CLEARS']);
  });

  it('writes a status back through the field\'s status write on the override\'s event, refuses to clear one, and waits on the field sync for a correction\'s removal', async () => {
    const { accesses, atFieldRow, writeStatus, requireEvent, event } = setup();
    const status = accesses[AdminOverrideFact.FIELD_ROW_STATUS];

    await status.write(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS), SportEventParticipantStatus.ACTIVE, ADMIN, AT);

    expect(requireEvent.mock.calls).toEqual([[EVENT_ID]]);
    expect(writeStatus.mock.calls).toEqual([[event, FIELD_ROW.id, SportEventParticipantStatus.ACTIVE, ADMIN, AT]]);
    await expect(status.write(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS), null, ADMIN, AT)).rejects.toThrow(/override-1 of a field row's status was asked to clear it/);
    expect(feedOf(status)?.syncKinds).toEqual([ProviderSyncKind.FIELD]);

    await feedOf(status)?.write(atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS), SportEventParticipantStatus.WITHDRAWN, FEED, AT);

    expect(writeStatus.mock.calls[1]).toEqual([event, FIELD_ROW.id, SportEventParticipantStatus.WITHDRAWN, FEED, AT]);
  });
});

describe('the settled slot an override\'s read answers', () => {
  it('is the slot settledSlotsOf answers for the same override, each fact, read from the bracket the read already holds and only when asked; a field row\'s fact settles nothing', async () => {
    const { accesses, atGame, atSide, atSideFinal, atFieldRow, match, findBySportEvent } = setup();

    /** The read's settled slot and the batch's for the same override, and whether answering the read's read the bracket again. */
    const agreement = async <Value, Fact extends AdminOverrideFact>(fact: Fact, access: AdminOverrideFactAccess<Value, Fact>, one: AdminOverrideRecord<Fact>) => {
      const state = await access.read(one);
      const bracketsRead = findBySportEvent.mock.calls.length;
      const fromRead = await state.settledSlot();
      return { fact, fromRead: fromRead?.seasonSlotId ?? null, fromBatch: (await access.settledSlotsOf([one])).get(one.id)?.seasonSlotId ?? null, bracketReadAgain: findBySportEvent.mock.calls.length > bracketsRead };
    };

    const answers = [
      await agreement(AdminOverrideFact.GAME_PERIOD_SCORES, accesses[AdminOverrideFact.GAME_PERIOD_SCORES], atSide(1)),
      await agreement(AdminOverrideFact.GAME_SIDE_SCORE, accesses[AdminOverrideFact.GAME_SIDE_SCORE], atSideFinal(1)),
      await agreement(AdminOverrideFact.GAME_KICKOFF, accesses[AdminOverrideFact.GAME_KICKOFF], atGame()),
      await agreement(AdminOverrideFact.FIELD_ROW_RANKING, accesses[AdminOverrideFact.FIELD_ROW_RANKING], atFieldRow(AdminOverrideFact.FIELD_ROW_RANKING)),
      await agreement(AdminOverrideFact.FIELD_ROW_SEED, accesses[AdminOverrideFact.FIELD_ROW_SEED], atFieldRow(AdminOverrideFact.FIELD_ROW_SEED)),
      await agreement(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, accesses[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], atFieldRow(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN)),
      await agreement(AdminOverrideFact.FIELD_ROW_STATUS, accesses[AdminOverrideFact.FIELD_ROW_STATUS], atFieldRow(AdminOverrideFact.FIELD_ROW_STATUS)),
    ];

    const settles = (fact: AdminOverrideFact, slot: string | null) => ({ fact, fromRead: slot, fromBatch: slot, bracketReadAgain: false });
    expect(answers).toEqual([
      settles(AdminOverrideFact.GAME_PERIOD_SCORES, match.slot.seasonSlotId),
      settles(AdminOverrideFact.GAME_SIDE_SCORE, match.slot.seasonSlotId),
      settles(AdminOverrideFact.GAME_KICKOFF, null),
      settles(AdminOverrideFact.FIELD_ROW_RANKING, null),
      settles(AdminOverrideFact.FIELD_ROW_SEED, null),
      settles(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, null),
      settles(AdminOverrideFact.FIELD_ROW_STATUS, null),
    ]);
  });
});

describe('a side\'s final score, for the override actions (#3284)', () => {
  it('reads the side\'s final with its shoot-out kicks apart, and null for a side with no score yet or a side the Game does not hold', async () => {
    const { accesses, atSideFinal } = setup();
    const finals = accesses[AdminOverrideFact.GAME_SIDE_SCORE];
    const at = (sideNumber: number) => atSideFinal(sideNumber);

    expect((await finals.read(at(1))).value).toEqual({ score: 17, shootoutScore: 4 });
    expect((await finals.read(at(2))).value).toBeNull();
    expect((await finals.read(at(9))).value).toBeNull();
  });

  it('reads many sides\' finals by override id in one read', async () => {
    const { accesses, atSideFinal, findBySportEvents } = setup();

    const values = await accesses[AdminOverrideFact.GAME_SIDE_SCORE].readValues([atSideFinal(1), atSideFinal(2, { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', { score: 17, shootoutScore: 4 }], ['override-2', null]]);
    expect(findBySportEvents).toHaveBeenCalledTimes(1);
  });

  it('writes the side\'s final through the match results\' one-side final write, null clearing it', async () => {
    const { accesses, atSideFinal, saveSideFinal } = setup();
    const finals = accesses[AdminOverrideFact.GAME_SIDE_SCORE];
    const one = atSideFinal(1);

    await finals.write(one, { score: 20, shootoutScore: null }, ADMIN, AT);
    await finals.write(one, null, ADMIN, AT);

    expect(saveSideFinal.mock.calls).toEqual([[EVENT_ID, one.where.gameId, 1, { score: 20, shootoutScore: null }, ADMIN], [EVENT_ID, one.where.gameId, 1, null, ADMIN]]);

    await feedOf(finals)?.write(one, { score: 17, shootoutScore: null }, FEED, AT);

    expect(saveSideFinal.mock.calls[2]).toEqual([EVENT_ID, one.where.gameId, 1, { score: 17, shootoutScore: null }, FEED]);
  });

  it('answers the settled slot each final\'s write leaves behind by override id, a decided single game\'s slot, and waits on the scores sync', async () => {
    const { accesses, atSideFinal, match } = setup();

    const settled = await accesses[AdminOverrideFact.GAME_SIDE_SCORE].settledSlotsOf([atSideFinal(1)]);

    expect([...settled].map(([id, slot]) => [id, slot?.seasonSlotId ?? null])).toEqual([['override-1', match.slot.seasonSlotId]]);
    expect(feedOf(accesses[AdminOverrideFact.GAME_SIDE_SCORE])?.syncKinds).toEqual([ProviderSyncKind.SCORES]);
  });

  it('reads a hand-set tier and price from the valuation row by its key, writes them through the tier set\'s owner, refuses to clear one, and calculates the row again on removal (#3287)', async () => {
    const { accesses, atValuation, findTierKeysAndPrices, writeValuationByHand, recalculateValuation } = setup();
    const tier = accesses[AdminOverrideFact.SLOT_VALUATION_TIER];
    const price = accesses[AdminOverrideFact.SLOT_VALUATION_PRICE];
    const onTier = atValuation(AdminOverrideFact.SLOT_VALUATION_TIER);
    const onPrice = atValuation(AdminOverrideFact.SLOT_VALUATION_PRICE);

    expect((await tier.read(onTier)).value).toBe('TIER_2');
    expect((await price.read(onPrice)).value).toBe(750);
    expect(findTierKeysAndPrices.mock.calls).toEqual([[['valuation-1']], [['valuation-1']]]);
    await tier.write(onTier, 'TIER_1', ADMIN, AT);
    await price.write(onPrice, 500, ADMIN, AT);
    await expect(price.write(onPrice, null, ADMIN, AT)).rejects.toThrow(/override-1 of a calculated SLOT_VALUATION_PRICE was asked to clear it/);
    expect(writeValuationByHand.mock.calls).toEqual([[onTier.where, AdminOverrideFact.SLOT_VALUATION_TIER, 'TIER_1'], [onPrice.where, AdminOverrideFact.SLOT_VALUATION_PRICE, 500]]);

    if (tier.afterRemoval.kind !== 'RECALCULATES') throw new Error('a tier is calculated again on removal');
    await tier.afterRemoval.recalculate(onTier, AT);

    expect(recalculateValuation.mock.calls).toEqual([[onTier.where, AdminOverrideFact.SLOT_VALUATION_TIER, AT]]);
    expect(price.afterRemoval.kind).toBe('RECALCULATES');
  });

  it('reads many hand values in one read of their valuations, null for a value the row does not hold, and fails naming an override whose valuation is gone (#3287)', async () => {
    const { accesses, atValuation, findTierKeysAndPrices } = setup();
    const price = accesses[AdminOverrideFact.SLOT_VALUATION_PRICE];
    const onPrice = atValuation(AdminOverrideFact.SLOT_VALUATION_PRICE);
    findTierKeysAndPrices.mockResolvedValueOnce([{ id: 'valuation-1', tierKey: 'TIER_2', price: null }]);

    await expect(price.readValues([onPrice])).resolves.toEqual(new Map([[onPrice.id, null]]));
    findTierKeysAndPrices.mockResolvedValueOnce([]);
    await expect(price.readValues([onPrice])).rejects.toThrow(`Override ${onPrice.id} names valuation valuation-1, which does not exist.`);
    await expect(price.settledSlotsOf([onPrice])).resolves.toEqual(new Map([[onPrice.id, null]]));
  });
});

describe('a Season\'s stated schedule, for the override actions (#2644)', () => {
  it('reads the Season\'s schedule state, and null for a Season with none stated', async () => {
    const { accesses, atSeason } = setup();
    const schedule = accesses[AdminOverrideFact.SEASON_SCHEDULE_STATE];

    expect((await schedule.read(atSeason())).value).toBe(SeasonScheduleState.COMPLETE);
    expect((await schedule.read(atSeason('season-2'))).value).toBeNull();
  });

  it('reads many Seasons\' states by override id in one read, and none for no overrides', async () => {
    const { accesses, atSeason, findScheduleStates } = setup();

    const values = await accesses[AdminOverrideFact.SEASON_SCHEDULE_STATE].readValues([atSeason(), atSeason('season-2', { id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', SeasonScheduleState.COMPLETE], ['override-2', null]]);
    expect(findScheduleStates.mock.calls).toEqual([[['season-1', 'season-2']]]);
  });

  it('writes the state, a cleared one too, through the Season schedule\'s one admin write, settles nothing and queues no sync for a fill\'s removal', async () => {
    const { accesses, atSeason, writeByAdmin } = setup();
    const schedule = accesses[AdminOverrideFact.SEASON_SCHEDULE_STATE];

    await schedule.write(atSeason(), null, ADMIN, AT);
    await schedule.write(atSeason(), SeasonScheduleState.COMPLETE, ADMIN, AT);

    const where = { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' };
    expect(writeByAdmin.mock.calls).toEqual([[where, null, ADMIN, AT], [where, SeasonScheduleState.COMPLETE, ADMIN, AT]]);
    expect([...(await schedule.settledSlotsOf([atSeason()]))]).toEqual([['override-1', null]]);
    expect(schedule.afterRemoval.kind).toBe('CLEARS');
  });
});
