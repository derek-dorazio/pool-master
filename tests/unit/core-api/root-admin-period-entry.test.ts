import { jest } from '@jest/globals';
import { AdminOverrideFact, AdminOverrideKind, gameNumbered, PeriodKind, type AdminOverrideStoredValue, type AdminOverrideSubject, type SportEventRoundMatch, type StandingAdminOverride } from '@poolmaster/shared/domain';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { RootAdminPeriodEntry } from '../../../packages/core-api/src/modules/events/root-admin-period-entry';
import { SportEventError } from '../../../packages/core-api/src/modules/events/errors';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { expectDefined } from '../../support/expect-defined';
import { standingOverrideOn } from '../../support/standing-overrides';

// A root admin's score at the end of a period (#2476, #3281): on a test event the admin's own
// result path; on a synced event the same write, after which each side whose periods changed
// holds an AdminOverride on its Game side result.

const EVENT_ID = 'event-bracket';
const PLACE = { roundNumber: 1, matchNumber: 1 };
const SIDES = [{ sideNumber: 1, score: 3 }, { sideNumber: 2, score: 7 }];
const NOW = new Date('2027-01-10T12:00:00.000Z');
const ADMIN = { userId: 'admin-1', note: 'The scoreboard showed it.' };

/** The bracket with match 1's Game 1 holding each side's first-period points given; null for a side with no periods. */
function bracketWith(firstPeriod: readonly [number | null, number | null]): SportEventRoundMatch[] {
  return eightTeamBracket(EVENT_ID).map((match) => {
    if (match.matchNumber !== 1 || match.roundNumber !== 1) return match;
    return {
      ...match,
      games: match.games.map((game) => ({
        ...game,
        sideResults: game.sideResults.map((result) => {
          const points = firstPeriod[result.sideNumber - 1];
          return { ...result, periodScores: points === null ? [] : [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: points }] };
        }),
      })),
    };
  });
}

/** The entry whose write turns the `before` bracket into `after`, with the side results in `standing` already the admin's. */
function entry({ isTest = false, before = [null, null], after = [3, 7], standing = [] }: {
  isTest?: boolean | null;
  before?: readonly [number | null, number | null];
  after?: readonly [number | null, number | null];
  standing?: readonly string[];
} = {}) {
  const written = bracketWith(after);
  const recordPeriodScore = jest.fn(async () => written);
  const opened: Array<{ subject: AdminOverrideSubject; kind: AdminOverrideKind; enteredByUserId: string | null; enteredAt: Date; note: string }> = [];
  const closed: Array<{ id: string; reason: string; closedValue: AdminOverrideStoredValue | null }> = [];
  const overrides = {
    standingOverride: async (subject: AdminOverrideSubject): Promise<StandingAdminOverride | null> => (standing.includes(subject.subjectId)
      ? standingOverrideOn('game-1', { id: `override-${subject.subjectId}`, fact: subject.fact, kind: AdminOverrideKind.CORRECTION, subjectId: subject.subjectId })
      : null),
    open: async (opening: (typeof opened)[number]) => { opened.push(opening); return standingOverrideOn('game-1', { id: 'opened', kind: opening.kind, fact: opening.subject.fact, subjectId: opening.subject.subjectId }); },
    closeByAdmin: async (id: string, close: { reason: string; closedValue: AdminOverrideStoredValue | null }) => { closed.push({ id, reason: close.reason, closedValue: close.closedValue }); return true; },
  };
  const findSideResultIds = jest.fn(async () => [{ sideNumber: 1, id: 'side-result-1' }, { sideNumber: 2, id: 'side-result-2' }]);
  const periodEntry = new RootAdminPeriodEntry({
    sportEvents: { isTestEvent: async () => isTest },
    results: { recordPeriodScore },
    matches: { findBySportEvent: async () => bracketWith(before) },
    games: { findSideResultIds },
    overrides,
    entries: new AdminOverrideEntries({ overrides }),
    now: () => NOW,
  });
  const gameId = expectDefined(gameNumbered(expectDefined(written.find((match) => match.matchNumber === 1 && match.roundNumber === 1), 'match 1'), 1), 'game 1').id;
  return { periodEntry, written, recordPeriodScore, findSideResultIds, opened, closed, gameId };
}

const subjectOf = (sideResultId: string) => ({ fact: AdminOverrideFact.GAME_PERIOD_SCORES, subjectId: sideResultId });

describe('RootAdminPeriodEntry', () => {
  it('saves a test event\'s period score as the admin\'s own result path, with no note and no override', async () => {
    const { periodEntry, written, recordPeriodScore, opened } = entry({ isTest: true });

    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, { userId: 'admin-1', note: null })).resolves.toBe(written);

    expect(recordPeriodScore).toHaveBeenCalledWith(EVENT_ID, PLACE, 1, SIDES, { kind: 'TEST_DATA', userId: 'admin-1' });
    expect(opened).toEqual([]);
  });

  it('saves a synced event\'s period score and opens a FILL on each side result that had no periods, with the admin, the moment and the note', async () => {
    const { periodEntry, written, recordPeriodScore, findSideResultIds, opened, closed, gameId } = entry();

    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, ADMIN)).resolves.toBe(written);

    expect(recordPeriodScore).toHaveBeenCalledWith(EVENT_ID, PLACE, 1, SIDES, { kind: 'ADMIN', ...ADMIN });
    expect(findSideResultIds).toHaveBeenCalledWith(gameId);
    const entered = { kind: AdminOverrideKind.FILL, enteredByUserId: 'admin-1', enteredAt: NOW, note: ADMIN.note };
    expect(opened).toEqual([{ subject: subjectOf('side-result-1'), ...entered }, { subject: subjectOf('side-result-2'), ...entered }]);
    expect(closed).toEqual([]);
  });

  it('opens a CORRECTION only on the side whose fed periods the entry changed, leaving the side it agrees with to the feed', async () => {
    const { periodEntry, opened } = entry({ before: [0, 7], after: [3, 7] });

    await periodEntry.record(EVENT_ID, PLACE, 1, SIDES, ADMIN);

    expect(opened.map((each) => [each.subject.subjectId, each.kind])).toEqual([['side-result-1', AdminOverrideKind.CORRECTION]]);
  });

  it('replaces the admin\'s own standing entry on a side: the old override closes as superseded carrying the periods it held, and a new one of its kind opens', async () => {
    const { periodEntry, opened, closed } = entry({ before: [1, 7], after: [3, 7], standing: ['side-result-1'] });

    await periodEntry.record(EVENT_ID, PLACE, 1, SIDES, ADMIN);

    expect(closed).toEqual([{ id: 'override-side-result-1', reason: 'SUPERSEDED_BY_ADMIN', closedValue: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 1 }] }]);
    expect(opened.map((each) => [each.subject.subjectId, each.kind])).toEqual([['side-result-1', AdminOverrideKind.CORRECTION]]);
  });

  it('refuses a synced entry with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED before saving anything', async () => {
    const { periodEntry, recordPeriodScore } = entry();

    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });

    expect(recordPeriodScore).not.toHaveBeenCalled();
  });

  it('refuses a synced entry that changes neither side\'s periods with 409 ADMIN_OVERRIDE_SAME_AS_FEED, opening no override', async () => {
    const { periodEntry, opened } = entry({ before: [3, 7], after: [3, 7] });

    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });

    expect(opened).toEqual([]);
  });

  it('refuses an event that does not exist with 404 EVENT_NOT_FOUND, saving nothing', async () => {
    const { periodEntry, recordPeriodScore } = entry({ isTest: null });

    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, ADMIN)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, ADMIN)).rejects.toBeInstanceOf(SportEventError);
    expect(recordPeriodScore).not.toHaveBeenCalled();
  });

  it('opens no override when the place holds no Game whose periods the entry could be read from, answering the bracket the write returned', async () => {
    const { periodEntry, written, opened, findSideResultIds } = entry();

    await expect(periodEntry.record(EVENT_ID, { roundNumber: 9, matchNumber: 9 }, 1, SIDES, ADMIN)).resolves.toBe(written);

    expect(findSideResultIds).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('fails, opening no override, when the saved Game has no result row for a side, which the write itself always leaves', async () => {
    const { periodEntry, findSideResultIds, opened } = entry();
    findSideResultIds.mockResolvedValueOnce([{ sideNumber: 2, id: 'side-result-2' }]);

    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, ADMIN)).rejects.toThrow(/has no result row for side 1 after its period score was saved/);
    expect(opened).toEqual([]);
  });
});
