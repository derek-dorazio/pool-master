import { jest } from '@jest/globals';
import { AdminEntryReach, ProviderSyncKind, AdminOverrideFact, AdminOverrideKind, AdminOverrideLockScope, GameSideStatus, MatchStatus, type AdminOverrideKey, type AdminOverrideScope, type AdminOverrideStoredValue, type FactSource, type StandingAdminOverride } from '@poolmaster/shared/domain';
import type { FieldSideResult } from '@poolmaster/shared/db';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import type { RaceResult } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { RaceResultEntry } from '../../../packages/core-api/src/modules/events/race-result-entry';
import { RaceResultError } from '../../../packages/core-api/src/modules/scoring-families/finish-position/race-result-service';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { NOTHING_SETTLED, recordingEntryConsequences, settledAskedOf } from '../../support/admin-entry-consequences';
import type { SettledSlotsAsked } from '../../../packages/core-api/src/modules/scoring-families/settled-slot-corrections';
import type { SettledResultEntryConsequence } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry-consequence';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// A root admin's result for one runner in one session of a race (#3284): on every event, a test
// event included (#3870), a correction over the feed, or a fill where
// the runner's side holds none yet, with one RACE_RESULT override on the side result.

const EVENT_ID = 'event-race';
const RUNNER = 'field-row-drift';
const NOW = new Date('2027-05-01T22:00:00.000Z');
const NOTE = 'The stewards placed him third.';
const SLOT_ID = 'season-slot-1';

/** Drift's side in the race's session 1 as the feed stored it: finished fourth, or no result yet. */
function fedSide(status: GameSideStatus | null = GameSideStatus.FINISHED, position: number | null = 4): FieldSideResult {
  return {
    sideResultId: 'side-result-1', gameId: 'game-1', sideNumber: 3, roundNumber: 1, seasonSlotId: SLOT_ID, gameStatus: MatchStatus.COMPLETED, gameCompletedAt: NOW, updatedAt: NOW,
    sportEventParticipantId: RUNNER, score: null, scoreToPar: null, periodsCompleted: null, position, startPosition: 7, status,
  };
}

/** The entry over an event that is a test event or not, with Drift's side holding the feed's result, or none. */
function entry({ isTest = false, stored = true, standing = null, consequence = NOTHING_SETTLED, keepsRaces = true }: { isTest?: boolean; stored?: boolean; standing?: StandingAdminOverride | null; consequence?: SettledResultEntryConsequence; keepsRaces?: boolean } = {}) {
  const settled = recordingEntryConsequences(consequence);
  const sides: FieldSideResult[] = [stored ? fedSide() : fedSide(null, null)];
  // The write answers the side result as written: a free row is inserted again with a new id.
  const correctResult = jest.fn(async (_eventId: string, _at: { gameId: string; sideNumber: number }, _result: RaceResult | null, _source: FactSource, _when: Date, _settled?: SettledSlotsAsked | null) => ({ sideResultId: 'side-result-written' }));
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; enteredByUserId: string | null; note: string }> = [];
  // Each step in order: the event's lock and each read of the runner's side, so a test can see the lock comes first.
  const steps: string[] = [];
  const overrides = {
    lock: async (scope: AdminOverrideScope) => { steps.push(`lock ${scope.kind} ${scope.kind === AdminOverrideLockScope.SPORT_EVENT ? scope.sportEventId : ''}`); },
    standingOverride: async (_subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => standing,
    open: async (opening: (typeof opened)[number]) => { opened.push(opening); return standingOverrideOn('game-1', { id: 'opened', kind: opening.kind, ...factAt(AdminOverrideFact.RACE_RESULT) }); },
    closeByAdmin: async (_id: string, _close: { reason: string; closedValue: AdminOverrideStoredValue | null }) => true,
    openMany: async () => { throw new Error('A race result entry opens one override'); },
    closeManyByAdmin: async () => { throw new Error('A race result entry closes no overrides together'); },
  };
  const raceResultEntry = new RaceResultEntry({
    sportEvents: { findHandEntryState: async () => ({ testEvent: isTest, fedKinds: isTest ? [] : [ProviderSyncKind.SCORES] }) },
    results: {
      correctResult,
      requireRaceScoredEvent: async () => {
        if (!keepsRaces) throw new RaceResultError('Not a race.', 'EVENT_SCORING_FAMILY_MISMATCH', 422);
        return null;
      },
    },
    fieldGames: {
      findResults: async () => { steps.push('read sides'); return sides; },
    },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides, scopeLocks: overrides }),
    consequences: settled.consequences,
    now: () => NOW,
  });
  return { raceResultEntry, correctResult, opened, steps, asked: settled.asked };
}

const THIRD: RaceResult = { status: GameSideStatus.FINISHED, position: 3 };
const ADMIN = { userId: 'admin-1', note: NOTE };

describe('RaceResultEntry', () => {
  it('saves a corrected place on a synced event as the admin\'s on the runner\'s side, and opens a CORRECTION override on its side result with the admin and the note', async () => {
    const { raceResultEntry, correctResult, opened } = entry();

    await raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, ADMIN);

    // The session's settled slots, read under the event's lock, go down to the write (#3731).
    expect(correctResult).toHaveBeenCalledWith(EVENT_ID, expect.objectContaining({ gameId: 'game-1', sideNumber: 3 }), THIRD, { kind: 'ADMIN', userId: 'admin-1', note: NOTE }, NOW, settledAskedOf([{ sportEventId: EVENT_ID, seasonSlotIds: [SLOT_ID], changedGames: [] }]));
    expect(opened).toEqual([expect.objectContaining({ subject: { fact: AdminOverrideFact.RACE_RESULT, subjectId: 'side-result-written' }, kind: AdminOverrideKind.CORRECTION, enteredByUserId: 'admin-1', note: NOTE })]);
  });

  it('takes the event\'s lock before it reads the runner\'s side on a synced event, so the score sync\'s write never comes between the read and the entry', async () => {
    const { raceResultEntry, steps } = entry();

    await raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, ADMIN);

    expect(steps).toEqual([`lock SPORT_EVENT ${EVENT_ID}`, 'read sides']);
  });

  it('opens a FILL override for a runner whose side the feed has given no result yet', async () => {
    const { raceResultEntry, opened } = entry({ stored: false });

    await raceResultEntry.enter(EVENT_ID, 1, RUNNER, { status: GameSideStatus.DID_NOT_FINISH, position: null }, ADMIN);

    expect(opened).toEqual([expect.objectContaining({ subject: { fact: AdminOverrideFact.RACE_RESULT, subjectId: 'side-result-written' }, kind: AdminOverrideKind.FILL })]);
  });

  it('takes a result entered on a test event no provider feeds as on a synced one: the note is required, and the entry opens the same override', async () => {
    const test = entry({ isTest: true });
    const synced = entry();

    await expect(test.raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await test.raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, ADMIN);
    await synced.raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, ADMIN);

    expect(test.opened.length).toBe(1);
    expect(test.opened).toEqual(synced.opened);
  });

  it('asks the settled-slot step about the session\'s own Season slot before it writes, and answers what the entry did', async () => {
    const resettle = { reach: AdminEntryReach.SETTLED_RESULT, automaticResettle: { seasonSlotId: SLOT_ID, resettles: { contests: 1, leagues: 1 } }, resettleQueued: { seasonSlotId: SLOT_ID, dueAt: NOW } };
    const { raceResultEntry, asked } = entry({ consequence: resettle });

    await expect(raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, ADMIN)).resolves.toEqual(resettle);

    expect(asked).toEqual([[{ sportEventId: EVENT_ID, seasonSlotIds: [SLOT_ID], changedGames: [] }]]);
  });

  it('refuses a result on an event whose scoring family keeps no race results with 422 EVENT_SCORING_FAMILY_MISMATCH, before its lock or any read', async () => {
    const { raceResultEntry, correctResult, steps } = entry({ keepsRaces: false });

    await expect(raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, ADMIN)).rejects.toMatchObject({ code: 'EVENT_SCORING_FAMILY_MISMATCH', statusCode: 422 });
    expect(steps).toEqual([]);
    expect(correctResult).not.toHaveBeenCalled();
  });

  it('refuses a place on a runner that did not finish with 422 RACE_RESULT_ROWS_INVALID, saving nothing', async () => {
    const { raceResultEntry, correctResult, opened } = entry();

    await expect(raceResultEntry.enter(EVENT_ID, 1, RUNNER, { status: GameSideStatus.DID_NOT_FINISH, position: 5 }, ADMIN)).rejects.toMatchObject({ code: 'RACE_RESULT_ROWS_INVALID', statusCode: 422 });
    expect(correctResult).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses a synced event\'s result with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED, saving nothing', async () => {
    const { raceResultEntry, correctResult, opened } = entry();

    await expect(raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    expect(correctResult).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses the result the runner already holds with 409 ADMIN_OVERRIDE_SAME_AS_FEED, saving nothing', async () => {
    const { raceResultEntry, correctResult, opened } = entry();

    await expect(raceResultEntry.enter(EVENT_ID, 1, RUNNER, { status: GameSideStatus.FINISHED, position: 4 }, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });
    expect(correctResult).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses a runner with no side in that session with 404 EVENT_PARTICIPANT_NOT_FOUND, saving nothing', async () => {
    const { raceResultEntry, correctResult, opened } = entry();

    await expect(raceResultEntry.enter(EVENT_ID, 2, RUNNER, THIRD, ADMIN)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND', statusCode: 404 });
    expect(correctResult).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('opens the override on the side result the write answers, reading the runner\'s side no second time (#3731)', async () => {
    const { raceResultEntry, opened, steps } = entry();

    await raceResultEntry.enter(EVENT_ID, 1, RUNNER, THIRD, ADMIN);

    expect(steps).toEqual([`lock SPORT_EVENT ${EVENT_ID}`, 'read sides']);
    expect(opened).toEqual([expect.objectContaining({ subject: { fact: AdminOverrideFact.RACE_RESULT, subjectId: 'side-result-written' } })]);
  });
});
