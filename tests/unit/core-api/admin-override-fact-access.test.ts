import { recordingDerivations } from '../../support/event-derivations';
import { jest } from '@jest/globals';
import {
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  gameNumbered,
  MatchStatus,
  PeriodKind,
  ProviderSyncKind,
  SeasonSlotStatus,
  StartPrecision,
  type AdminOverrideRecord,
  type BackgroundJobRequest,
  type FactSource,
  type GamePeriodScore,
  type Contest,
  type SportEventRoundMatch,
} from '@poolmaster/shared/domain';
import type { SlotStatusState, SportEventRoundMatchGameSync } from '@poolmaster/shared/db';
import { createAdminOverrideFactAccesses } from '../../../packages/core-api/src/modules/events/admin-override-fact-access';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';

// Where each fact a root admin may override lives on a Game (#3281): read from the bracket, and
// written through the fact's own owner writer, the one the admin's entry uses.

const EVENT_ID = 'event-bracket';
const KICKOFF = new Date('2027-01-12T01:30:00.000Z');
const AT = new Date('2027-01-10T12:00:00.000Z');
const ADMIN: Extract<FactSource, { kind: 'ADMIN' }> = { kind: 'ADMIN', userId: 'admin-1', note: 'The league published it.' };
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
  const accesses = createAdminOverrideFactAccesses({
    derivations: recordingDerivations(),
    matches: { findBySportEvent, findBySportEvents },
    bracket: { updateMatch },
    games: { applySync },
    results: { saveSidePeriodScores, saveSideFinal },
    slots: { findBySportEvents: slotsOf },
    contests: { findSquaresOnGames: squaresOn },
    domainEvents: testDomainEvents(),
  });
  const override = (overrides: Partial<AdminOverrideRecord> = {}): AdminOverrideRecord => ({
    id: 'override-1',
    fact: AdminOverrideFact.GAME_KICKOFF,
    kind: AdminOverrideKind.FILL,
    status: AdminOverrideStatus.OPEN,
    subjectId: gameOneId,
    gameId: gameOneId,
    sideNumber: null,
    sportEventId: EVENT_ID,
    enteredByUserId: 'admin-1',
    enteredBy: null,
    enteredAt: AT,
    note: 'The league published it.',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    closeReason: null,
    closedValue: null,
    ...overrides,
  });
  return { accesses, override, match, updateMatch, applySync, saveSidePeriodScores, saveSideFinal, findBySportEvent, findBySportEvents, slotsOf, squaresOn };
}

describe('a Game\'s kickoff, for the override actions', () => {
  it('reads Game 1\'s kickoff from its match with its precision, a later Game\'s none as null, and refuses a Game the event does not hold with 404', async () => {
    const { accesses, override } = setup();
    const kickoff = accesses[AdminOverrideFact.GAME_KICKOFF];

    expect((await kickoff.read(override())).value).toEqual({ at: KICKOFF, precision: StartPrecision.DATE_TIME });
    expect((await kickoff.read(override({ gameId: 'game-2', subjectId: 'game-2' }))).value).toBeNull();
    await expect(kickoff.read(override({ gameId: 'no-such-game' }))).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND', statusCode: 404 });
  });

  it('reads many overrides\' kickoffs by override id in one read of their events\' brackets, none read for no overrides, and fails on an override whose Game the events do not hold, naming it', async () => {
    const { accesses, override, findBySportEvents } = setup();
    const kickoff = accesses[AdminOverrideFact.GAME_KICKOFF];

    const values = await kickoff.readValues([override(), override({ id: 'override-2', gameId: 'game-2', subjectId: 'game-2' })]);

    expect([...values]).toEqual([['override-1', { at: KICKOFF, precision: StartPrecision.DATE_TIME }], ['override-2', null]]);
    expect(findBySportEvents.mock.calls).toEqual([[[EVENT_ID]]]);
    await expect(kickoff.readValues([])).resolves.toEqual(new Map());
    expect(findBySportEvents).toHaveBeenCalledTimes(1);
    await expect(kickoff.readValues([override({ gameId: 'no-such-game' })])).rejects.toThrow(/Override override-1 names Game no-such-game/);
  });

  it('clears Game 1\'s kickoff on its match and a later Game\'s on the Game itself, as the admin\'s write, and writes a kickoff back the same two ways', async () => {
    const { accesses, override, updateMatch, applySync } = setup();
    // A root admin writes an override through the admin routes.
    const kickoff = calledVia(accesses[AdminOverrideFact.GAME_KICKOFF], { write: viaAdmin() });

    await kickoff.write(override(), null, ADMIN, AT);
    await kickoff.write(override({ gameId: 'game-2', subjectId: 'game-2' }), null, ADMIN, AT);
    await kickoff.write(override(), { at: KICKOFF, precision: StartPrecision.DATE_TIME }, ADMIN, AT);
    await kickoff.write(override({ gameId: 'game-2', subjectId: 'game-2' }), { at: KICKOFF, precision: StartPrecision.DATE_TIME }, ADMIN, AT);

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
    const { accesses, override } = setup();

    const settled = await accesses[AdminOverrideFact.GAME_KICKOFF].settledSlotsOf([override()]);

    expect([...settled]).toEqual([['override-1', null]]);
    expect(accesses[AdminOverrideFact.GAME_KICKOFF].syncKinds).toEqual([]);
  });
});

describe('a side\'s period scores, for the override actions', () => {
  const ofSide = (sideNumber: number | null) => ({ fact: AdminOverrideFact.GAME_PERIOD_SCORES, kind: AdminOverrideKind.CORRECTION, subjectId: 'side-result', sideNumber });

  it('reads the side\'s periods of play without its shoot-out, and null for a side with none or a side the Game does not hold', async () => {
    const { accesses, override } = setup();
    const periods = accesses[AdminOverrideFact.GAME_PERIOD_SCORES];

    expect((await periods.read(override(ofSide(1)))).value).toEqual(QUARTERS);
    expect((await periods.read(override(ofSide(2)))).value).toBeNull();
    expect((await periods.read(override(ofSide(9)))).value).toBeNull();
  });

  it('reads many sides\' periods of play by override id in one read, each without its shoot-out and null for a side with none', async () => {
    const { accesses, override, findBySportEvents } = setup();

    const values = await accesses[AdminOverrideFact.GAME_PERIOD_SCORES].readValues([override(ofSide(1)), override({ ...ofSide(2), id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', QUARTERS], ['override-2', null]]);
    expect(findBySportEvents).toHaveBeenCalledTimes(1);
  });

  it('writes the side\'s whole set through the match results\' one-side write, an empty set for none, and fails for an override naming no side, which the database never holds', async () => {
    const { accesses, override, saveSidePeriodScores } = setup();
    const periods = accesses[AdminOverrideFact.GAME_PERIOD_SCORES];
    const one = override(ofSide(1));

    await periods.write(one, QUARTERS, ADMIN, AT);
    await periods.write(one, null, ADMIN, AT);

    expect(saveSidePeriodScores.mock.calls).toEqual([[EVENT_ID, one.gameId, 1, QUARTERS, ADMIN], [EVENT_ID, one.gameId, 1, [], ADMIN]]);
    await expect(periods.write(override(ofSide(null)), QUARTERS, ADMIN, AT)).rejects.toThrow(/override-1 of a side's value names no side/);
  });

  it('answers the settled slot each side\'s write leaves behind by override id, a decided Game\'s slot where a COMPLETED squares contest was played on it, in one read of the brackets, the squares contests and the slots, and waits on the scores sync', async () => {
    const { accesses, override, match, findBySportEvents, slotsOf, squaresOn } = setup();

    const settled = await accesses[AdminOverrideFact.GAME_PERIOD_SCORES].settledSlotsOf([override(ofSide(1)), override({ ...ofSide(1), id: 'override-2', gameId: 'game-2', subjectId: 'game-2' })]);

    expect([...settled].map(([id, slot]) => [id, slot?.seasonSlotId ?? null])).toEqual([['override-1', match.slot.seasonSlotId], ['override-2', null]]);
    expect([findBySportEvents.mock.calls.length, squaresOn.mock.calls.length, slotsOf.mock.calls.length]).toEqual([1, 1, 1]);
    expect(accesses[AdminOverrideFact.GAME_PERIOD_SCORES].syncKinds).toEqual([ProviderSyncKind.SCORES]);
  });
});

describe('the settled slot an override\'s read answers', () => {
  it('is the slot settledSlotsOf answers for the same override, each fact, read from the bracket the read already holds and only when asked', async () => {
    const { accesses, override, match, findBySportEvent } = setup();

    const asked = [AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE, AdminOverrideFact.GAME_KICKOFF] as const;
    const answers = [];
    for (const fact of asked) {
      const one = override({ fact, kind: AdminOverrideKind.CORRECTION, subjectId: 'side-result', sideNumber: fact === AdminOverrideFact.GAME_KICKOFF ? null : 1 });
      const state = await accesses[fact].read(one);
      const bracketsRead = findBySportEvent.mock.calls.length;
      const fromRead = await state.settledSlot();
      answers.push({ fact, fromRead: fromRead?.seasonSlotId ?? null, fromBatch: (await accesses[fact].settledSlotsOf([one])).get(one.id)?.seasonSlotId ?? null, bracketReadAgain: findBySportEvent.mock.calls.length > bracketsRead });
    }

    expect(answers).toEqual([
      { fact: AdminOverrideFact.GAME_PERIOD_SCORES, fromRead: match.slot.seasonSlotId, fromBatch: match.slot.seasonSlotId, bracketReadAgain: false },
      { fact: AdminOverrideFact.GAME_SIDE_SCORE, fromRead: match.slot.seasonSlotId, fromBatch: match.slot.seasonSlotId, bracketReadAgain: false },
      { fact: AdminOverrideFact.GAME_KICKOFF, fromRead: null, fromBatch: null, bracketReadAgain: false },
    ]);
  });
});

describe('a side\'s final score, for the override actions (#3284)', () => {
  const ofSide = (sideNumber: number | null) => ({ fact: AdminOverrideFact.GAME_SIDE_SCORE, kind: AdminOverrideKind.CORRECTION, subjectId: 'side-result', sideNumber });

  it('reads the side\'s final with its shoot-out kicks apart, and null for a side with no score yet or a side the Game does not hold', async () => {
    const { accesses, override } = setup();
    const finals = accesses[AdminOverrideFact.GAME_SIDE_SCORE];

    expect((await finals.read(override(ofSide(1)))).value).toEqual({ score: 17, shootoutScore: 4 });
    expect((await finals.read(override(ofSide(2)))).value).toBeNull();
    expect((await finals.read(override(ofSide(9)))).value).toBeNull();
  });

  it('reads many sides\' finals by override id in one read', async () => {
    const { accesses, override, findBySportEvents } = setup();

    const values = await accesses[AdminOverrideFact.GAME_SIDE_SCORE].readValues([override(ofSide(1)), override({ ...ofSide(2), id: 'override-2' })]);

    expect([...values]).toEqual([['override-1', { score: 17, shootoutScore: 4 }], ['override-2', null]]);
    expect(findBySportEvents).toHaveBeenCalledTimes(1);
  });

  it('writes the side\'s final through the match results\' one-side final write, null clearing it, and fails for an override naming no side', async () => {
    const { accesses, override, saveSideFinal } = setup();
    const finals = accesses[AdminOverrideFact.GAME_SIDE_SCORE];
    const one = override(ofSide(1));

    await finals.write(one, { score: 20, shootoutScore: null }, ADMIN, AT);
    await finals.write(one, null, ADMIN, AT);

    expect(saveSideFinal.mock.calls).toEqual([[EVENT_ID, one.gameId, 1, { score: 20, shootoutScore: null }, ADMIN], [EVENT_ID, one.gameId, 1, null, ADMIN]]);
    await expect(finals.write(override(ofSide(null)), null, ADMIN, AT)).rejects.toThrow(/override-1 of a side's value names no side/);
  });

  it('answers the settled slot each final\'s write leaves behind by override id, a decided single game\'s slot, and waits on the scores sync', async () => {
    const { accesses, override, match } = setup();

    const settled = await accesses[AdminOverrideFact.GAME_SIDE_SCORE].settledSlotsOf([override(ofSide(1))]);

    expect([...settled].map(([id, slot]) => [id, slot?.seasonSlotId ?? null])).toEqual([['override-1', match.slot.seasonSlotId]]);
    expect(accesses[AdminOverrideFact.GAME_SIDE_SCORE].syncKinds).toEqual([ProviderSyncKind.SCORES]);
  });
});
