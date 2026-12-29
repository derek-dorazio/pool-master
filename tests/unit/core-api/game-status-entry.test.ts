import { jest } from '@jest/globals';
import {
  AdminEntryReach,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  ContestStatus,
  gameNumbered,
  MatchStatus,
  ProviderSyncKind,
  type AdminOverrideKey,
  type AdminOverrideScope,
  type AdminOverrideStoredValue,
  type SportEventRoundMatchResults,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { GameStatusEntry } from '../../../packages/core-api/src/modules/events/game-status-entry';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { gameReadersOver, inMemoryMatchReads, scheduleOf } from '../../support/in-memory-match-reads';
import { expectDefined } from '../../support/expect-defined';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { recordingEntryConsequences } from '../../support/admin-entry-consequences';
import { standingOverrideOn } from '../../support/standing-overrides';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// A root admin calls a single game off (#3284): written through the status owner's move, with an
// AdminOverride on the Game on every event, a test event included (#3870), answering what the cancellation reaches.

const EVENT_ID = 'event-bracket';
const NOW = new Date('2027-01-10T12:00:00.000Z');
const ADMIN = { userId: 'admin-1', note: 'Called off for weather.' };

/** The entry over a bracket whose match 1 is in `status`. */
function entry({ isTest = false, status = MatchStatus.SCHEDULED }: { isTest?: boolean | null; status?: MatchStatus } = {}) {
  const bracket: SportEventRoundMatchResults[] = eightTeamBracket(EVENT_ID).map((match) => (match.roundNumber === 1 && match.matchNumber === 1 ? { ...match, status } : match));
  const match = expectDefined(bracket.find((each) => each.roundNumber === 1 && each.matchNumber === 1), 'match 1');
  const gameOneId = expectDefined(gameNumbered(match, 1), 'game 1').id;
  const enterGameStatus = jest.fn(async (_sportEventId: string, _gameId: string, _status: MatchStatus) => undefined);
  const countCancellationReach = jest.fn(async (_input: { sportEventRoundMatchId: string; gameOneId: string | null; squaresStatuses: readonly ContestStatus[] }) => ({ pickContestCount: 2, pickCount: 7, squaresContestCount: 1 }));
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; note: string }> = [];
  const closed: Array<{ id: string; reason: string; closedValue: AdminOverrideStoredValue | null }> = [];
  // Each lock taken, and how many reads came before it: the entry reads under the lock (#3501).
  const locked: Array<{ scope: AdminOverrideScope; readsBefore: number }> = [];
  let reads = 0;
  const overrides = {
    lock: async (scope: AdminOverrideScope) => { locked.push({ scope, readsBefore: reads }); },
    // No status override stands on the game yet.
    standingOverride: async (_subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => {
      reads += 1;
      return null;
    },
    open: async (opening: (typeof opened)[number]) => { opened.push({ subject: opening.subject, kind: opening.kind, note: opening.note }); return standingOverrideOn(opening.subject.subjectId, { id: 'opened', kind: opening.kind }); },
    closeByAdmin: async (id: string, close: { reason: string; closedValue: AdminOverrideStoredValue | null }) => { closed.push({ id, reason: close.reason, closedValue: close.closedValue }); return true; },
    // A Game's status enters one fact at a time: no batch of entries.
    openMany: async () => { throw new Error('A Game entry opens one override at a time.'); },
    closeManyByAdmin: async () => { throw new Error('A Game entry closes one override at a time.'); },
  };
  const recording = recordingEntryConsequences();
  const statusEntry = calledVia(new GameStatusEntry({
    sportEvents: { findHandEntryState: async () => (isTest === null ? null : { testEvent: isTest, fedKinds: isTest ? [] : [ProviderSyncKind.SCORES] }) },
    results: { enterGameStatus },
    ...gameReadersOver(inMemoryMatchReads(async () => bracket)),
    contests: { countCancellationReach },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides, scopeLocks: overrides }),
    consequences: recording.consequences,
    now: () => NOW,
  }), viaAdmin());
  return { statusEntry, bracket, match, gameOneId, enterGameStatus, countCancellationReach, opened, closed, locked, feedCorrectionsResolved: recording.feedCorrectionsResolved };
}

const CANCELLED_REACH = { reach: AdminEntryReach.GAME_CANCELLED, pickContestCount: 2, pickCount: 7, squaresContestCount: 1 };

describe('GameStatusEntry', () => {
  it('takes the event\'s lock once, before it reads the override on the Game, so the score sync\'s write cannot come between (#3501)', async () => {
    const { statusEntry, gameOneId, locked } = entry();

    await statusEntry.enter(EVENT_ID, gameOneId, MatchStatus.CANCELLED, ADMIN);

    expect(locked).toEqual([{ scope: { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: EVENT_ID }, readsBefore: 0 }]);
  });

  it('cancels a game through the status owner, opens a CORRECTION on the Game with the note, resolves the event\'s feed correction past the window (#3798), and answers the match with the picks and contests the cancellation reaches', async () => {
    const { statusEntry, match, gameOneId, enterGameStatus, countCancellationReach, opened, feedCorrectionsResolved } = entry();

    const answer = await statusEntry.enter(EVENT_ID, gameOneId, MatchStatus.CANCELLED, ADMIN);

    expect(answer).toEqual({ match: scheduleOf(match), entry: CANCELLED_REACH });
    expect(enterGameStatus).toHaveBeenCalledWith(EVENT_ID, gameOneId, MatchStatus.CANCELLED);
    // One read of the reach: the match's picks, and only the squares contests on its Game 1 not yet ended.
    expect(countCancellationReach).toHaveBeenCalledWith({ sportEventRoundMatchId: match.id, gameOneId, squaresStatuses: [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE] });
    expect(opened).toEqual([{ subject: { fact: AdminOverrideFact.GAME_STATUS, subjectId: gameOneId }, kind: AdminOverrideKind.CORRECTION, note: ADMIN.note }]);
    expect(feedCorrectionsResolved).toEqual([EVENT_ID]);
  });

  it('refuses a Game of another event with 404 BRACKET_MATCH_NOT_FOUND, writing nothing', async () => {
    const { statusEntry, gameOneId, enterGameStatus, opened } = entry();

    await expect(statusEntry.enter('event-other', gameOneId, MatchStatus.CANCELLED, ADMIN)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND', statusCode: 404 });

    expect([enterGameStatus.mock.calls.length, opened.length]).toEqual([0, 0]);
  });

  it('refuses every status but cancelled with 422 GAME_STATUS_INVALID before it reads or writes: in progress and completed follow from scores', async () => {
    const { statusEntry, gameOneId, enterGameStatus, opened, locked } = entry();

    for (const status of [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED, MatchStatus.POSTPONED]) {
      await expect(statusEntry.enter(EVENT_ID, gameOneId, status, ADMIN)).rejects.toMatchObject({ code: 'GAME_STATUS_INVALID', statusCode: 422 });
    }

    expect([enterGameStatus.mock.calls.length, opened.length, locked.length]).toEqual([0, 0, 0]);
  });

  it('refuses a synced game already cancelled with 409 ADMIN_OVERRIDE_SAME_AS_FEED, writing nothing', async () => {
    const { statusEntry, gameOneId, enterGameStatus, opened } = entry({ status: MatchStatus.CANCELLED });

    await expect(statusEntry.enter(EVENT_ID, gameOneId, MatchStatus.CANCELLED, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });

    expect([enterGameStatus.mock.calls.length, opened.length]).toEqual([0, 0]);
  });

  it('refuses a synced game\'s status with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED, writing nothing', async () => {
    const { statusEntry, gameOneId, enterGameStatus } = entry();

    await expect(statusEntry.enter(EVENT_ID, gameOneId, MatchStatus.CANCELLED, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });

    expect(enterGameStatus).not.toHaveBeenCalled();
  });

  it('takes a game cancelled on a test event no provider feeds as on a synced one: the note is required, and the entry opens the same override and answers the same reach', async () => {
    const test = entry({ isTest: true });
    const synced = entry();

    await expect(test.statusEntry.enter(EVENT_ID, test.gameOneId, MatchStatus.CANCELLED, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    const [testAnswer, syncedAnswer] = [await test.statusEntry.enter(EVENT_ID, test.gameOneId, MatchStatus.CANCELLED, ADMIN), await synced.statusEntry.enter(EVENT_ID, synced.gameOneId, MatchStatus.CANCELLED, ADMIN)];

    expect(testAnswer.entry).toEqual(syncedAnswer.entry);
    expect(test.opened.length).toBe(1);
    expect(test.opened).toEqual(synced.opened);
  });

  it('refuses a Game not in the event with 404 BRACKET_MATCH_NOT_FOUND and no such event with 404 EVENT_NOT_FOUND, writing nothing', async () => {
    const synced = entry();
    const missing = entry({ isTest: null });

    await expect(synced.statusEntry.enter(EVENT_ID, 'no-such-game', MatchStatus.CANCELLED, ADMIN)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND', statusCode: 404 });
    await expect(missing.statusEntry.enter(EVENT_ID, missing.gameOneId, MatchStatus.CANCELLED, ADMIN)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });

    expect([synced.enterGameStatus.mock.calls.length, synced.opened.length, missing.enterGameStatus.mock.calls.length]).toEqual([0, 0, 0]);
  });
});
