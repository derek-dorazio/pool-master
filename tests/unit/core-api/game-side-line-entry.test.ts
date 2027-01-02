import { CodedError, AdminEntryReach, ProviderSyncKind } from '@poolmaster/shared/domain';
import { jest } from '@jest/globals';
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideLockScope, gameNumbered, MatchStatus, SeriesFormat, PeriodKind, type AdminOverrideScope, type AdminOverrideStoredValue, type AdminOverrideKey, type SportEventRoundMatchResults, type StandingAdminOverride } from '@poolmaster/shared/domain';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { GameSideLineEntry } from '../../../packages/core-api/src/modules/events/game-side-line-entry';
import type { SideLineWrite } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { gameReadersOver, inMemoryMatchReads, scheduleOf } from '../../support/in-memory-match-reads';
import { expectDefined } from '../../support/expect-defined';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { NOTHING_SETTLED, recordingEntryConsequences } from '../../support/admin-entry-consequences';
import type { AdminEntryConsequences, SettledResultEntryConsequence } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry-consequence';
import { sideFinalChangeOf, sidePeriodScoresChangeOf } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// A root admin's line for one side of one Game (#3284): on every event, a test event included
// (#3870), the one write, after which each value sent (the side's whole set of
// periods, its final score) holds its own AdminOverride on the side's Game result, with one note.

const EVENT_ID = 'event-bracket';
const SIDE = 1;
const NOW = new Date('2027-01-10T12:00:00.000Z');
const ADMIN = { userId: 'admin-1', note: 'The scoreboard showed it.' };
const PERIODS = [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 3 }];
const FINAL = { score: 17, shootoutScore: null };

/** What side 1 of match 1's Game 1 holds: its first-period points and its final score, each null for none. */
interface SideHolds { firstPeriod: number | null; score: number | null }

/** The bracket with match 1's Game 1 side 1 holding `holds`. */
function bracketWith({ firstPeriod, score }: SideHolds): SportEventRoundMatchResults[] {
  return eightTeamBracket(EVENT_ID).map((match) => {
    if (match.matchNumber !== 1 || match.roundNumber !== 1) return match;
    return {
      ...match,
      games: match.games.map((game) => ({
        ...game,
        sideResults: game.sideResults.map((result) => (result.sideNumber !== SIDE ? result : {
          ...result,
          score,
          periodScores: firstPeriod === null ? [] : [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: firstPeriod }],
        })),
      })),
    };
  });
}

/** The entry over a bracket whose side 1 holds `before`, with the facts in `standing` already the admin's. */
function entry({ isTest = false, before = { firstPeriod: null, score: null }, standing = [], consequence = NOTHING_SETTLED, completed = false, tiebreakerSeries = false, refusal }: {
  isTest?: boolean | null;
  before?: SideHolds;
  standing?: readonly AdminOverrideFact[];
  consequence?: SettledResultEntryConsequence;
  /** Whether match 1 and its Game are COMPLETED, so a change to them is one the settled rule asks about. */
  completed?: boolean;
  /** Whether match 1 is a best of three its slot's tiebreakers are measured against. */
  tiebreakerSeries?: boolean;
  /** What the settled-slot step refuses the entry with, before it writes (a closed year). */
  refusal?: Error;
} = {}) {
  const written = bracketWith({ firstPeriod: 3, score: 17 });
  const saveSideLine = jest.fn(async () => { stored = written; });
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; enteredByUserId: string | null; enteredAt: Date; note: string }> = [];
  const closed: Array<{ id: string; reason: string; closedValue: AdminOverrideStoredValue | null }> = [];
  // Each lock taken, and how many values the entry had read when it was: an entry reads under the lock (#3501).
  const locked: Array<{ scope: AdminOverrideScope; standingReadsBefore: number }> = [];
  let standingReads = 0;
  const overrides = {
    lockScope: async (scope: AdminOverrideScope) => { locked.push({ scope, standingReadsBefore: standingReads }); },
    standingOverride: async (subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => {
      standingReads += 1;
      return standing.includes(subject.fact)
        ? standingOverrideOn('game-1', { id: `override-${subject.fact}`, ...factAt(subject.fact, { gameId: 'game-1' }), kind: AdminOverrideKind.CORRECTION, subjectId: subject.subjectId })
        : null;
    },
    open: async (opening: (typeof opened)[number]) => { opened.push(opening); return standingOverrideOn('game-1', { id: 'opened', kind: opening.kind, ...factAt(opening.subject.fact, { gameId: 'game-1' }), subjectId: opening.subject.subjectId }); },
    closeByAdmin: async (id: string, close: { reason: string; closedValue: AdminOverrideStoredValue | null }) => { closed.push({ id, reason: close.reason, closedValue: close.closedValue }); return true; },
    // A Game's line enters one fact at a time: no batch of entries.
    openMany: async () => { throw new Error('A Game entry opens one override at a time.'); },
    closeManyByAdmin: async () => { throw new Error('A Game entry closes one override at a time.'); },
  };
  const findSideResultId = jest.fn(async (_gameId: string, sideNumber: number): Promise<string | null> => `side-result-${String(sideNumber)}`);
  const recording = recordingEntryConsequences(consequence);
  const settled: { consequences: Pick<AdminEntryConsequences, 'beforeWrite' | 'afterWrite' | 'resolveFeedCorrection'> } = refusal === undefined
    ? recording
    : { consequences: { ...recording.consequences, beforeWrite: async () => { throw refusal; } } };
  const played = completed ? completeMatchOne(bracketWith(before)) : bracketWith(before);
  const bracketBefore = tiebreakerSeries ? matchOneAsTiebreakerSeries(played) : played;
  // The event's games as stored: the line's write leaves `written`.
  let stored = bracketBefore;
  const lineEntry = new GameSideLineEntry({
    sportEvents: { findHandEntryState: async () => (isTest === null ? null : { testEvent: isTest, fedKinds: isTest ? [] : [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES] }) },
    results: { saveSideLine },
    ...gameReadersOver(inMemoryMatchReads(async () => stored)),
    games: { findSideResultId },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides }),
    consequences: settled.consequences,
    now: () => NOW,
  });
  const writtenMatch = expectDefined(written.find((match) => match.matchNumber === 1 && match.roundNumber === 1), 'match 1');
  const gameId = expectDefined(gameNumbered(writtenMatch, 1), 'game 1').id;
  const enter = (line: SideLineWrite, admin: { userId: string; note: string | null } = ADMIN, game = gameId) => lineEntry.enter(EVENT_ID, game, SIDE, line, admin);
  return { enter, writtenMatch, saveSideLine, findSideResultId, opened, closed, gameId, locked, asked: recording.asked, bracketBefore };
}

const subjectOf = (fact: AdminOverrideFact) => ({ fact, subjectId: 'side-result-1' });

/** The bracket with match 1 and its Games COMPLETED. */
function completeMatchOne(bracket: SportEventRoundMatchResults[]): SportEventRoundMatchResults[] {
  return bracket.map((match) => (match.matchNumber !== 1 || match.roundNumber !== 1 ? match : {
    ...match, status: MatchStatus.COMPLETED, games: match.games.map((game) => ({ ...game, status: MatchStatus.COMPLETED })),
  }));
}

/** The bracket with match 1 a best of three its slot's tiebreakers are measured against. */
function matchOneAsTiebreakerSeries(bracket: SportEventRoundMatchResults[]): SportEventRoundMatchResults[] {
  return bracket.map((match) => (match.matchNumber !== 1 || match.roundNumber !== 1 ? match : {
    ...match, slot: { ...match.slot, seriesGames: 3, seriesFormat: SeriesFormat.BEST_OF, tiebreakerMatchId: match.id },
  }));
}

/** An automatic Re-settle of the slot, as the settled-slot step answers it. */
const RESETTLE: SettledResultEntryConsequence = {
  reach: AdminEntryReach.SETTLED_RESULT,
  automaticResettle: { seasonSlotId: 'season-slot-1', resettles: { contests: 2, leagues: 1 } },
  resettleQueued: { seasonSlotId: 'season-slot-1', dueAt: NOW },
};

describe('GameSideLineEntry', () => {
  it('takes a line entered on a test event no provider feeds as on a synced one: the note is required, and the entry opens the same overrides', async () => {
    const test = entry({ isTest: true });
    const synced = entry();

    await expect(test.enter({ periodScores: PERIODS, final: FINAL }, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED' });
    await test.enter({ periodScores: PERIODS, final: FINAL });
    await synced.enter({ periodScores: PERIODS, final: FINAL });

    expect(test.opened.length).toBeGreaterThan(0);
    expect(test.opened).toEqual(synced.opened);
  });

  it('takes the event\'s lock once, before it reads the side\'s values or the overrides on them, so the score sync\'s write cannot come between (#3501)', async () => {
    const { enter, locked } = entry({ standing: [AdminOverrideFact.GAME_SIDE_SCORE] });

    await enter({ periodScores: PERIODS, final: FINAL });

    expect(locked).toEqual([{ scope: { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: EVENT_ID }, standingReadsBefore: 0 }]);
  });

  it('saves a synced side\'s periods and final in one request and opens two FILLs on its result, one per fact, with the one note, the admin and the moment', async () => {
    const { enter, writtenMatch, saveSideLine, opened, closed, gameId } = entry();

    await expect(enter({ periodScores: PERIODS, final: FINAL })).resolves.toEqual({ match: scheduleOf(writtenMatch), entry: NOTHING_SETTLED });

    expect(saveSideLine).toHaveBeenCalledTimes(1);
    expect(saveSideLine).toHaveBeenCalledWith(EVENT_ID, gameId, SIDE, { periodScores: PERIODS, final: FINAL }, { kind: 'ADMIN', ...ADMIN });
    const entered = { kind: AdminOverrideKind.FILL, enteredByUserId: 'admin-1', enteredAt: NOW, note: ADMIN.note };
    expect(opened).toEqual([
      { subject: subjectOf(AdminOverrideFact.GAME_PERIOD_SCORES), ...entered },
      { subject: subjectOf(AdminOverrideFact.GAME_SIDE_SCORE), ...entered },
    ]);
    expect(closed).toEqual([]);
  });

  it('opens a CORRECTION of the final alone when the line sends only the final over a fed one, leaving the side\'s periods to the feed', async () => {
    const { enter, opened } = entry({ before: { firstPeriod: 3, score: 14 } });

    await enter({ final: FINAL });

    expect(opened.map((each) => [each.subject.fact, each.kind])).toEqual([[AdminOverrideFact.GAME_SIDE_SCORE, AdminOverrideKind.CORRECTION]]);
  });

  it('replaces the admin\'s own standing final: the old override closes as superseded carrying the final it held, and a new one opens', async () => {
    const { enter, opened, closed } = entry({ before: { firstPeriod: null, score: 14 }, standing: [AdminOverrideFact.GAME_SIDE_SCORE] });

    await enter({ final: FINAL });

    expect(closed).toEqual([{ id: `override-${AdminOverrideFact.GAME_SIDE_SCORE}`, reason: 'SUPERSEDED_BY_ADMIN', closedValue: { score: 14, shootoutScore: null } }]);
    expect(opened.map((each) => [each.subject.fact, each.kind])).toEqual([[AdminOverrideFact.GAME_SIDE_SCORE, AdminOverrideKind.CORRECTION]]);
  });

  it('refuses the whole line with 409 ADMIN_OVERRIDE_SAME_AS_FEED when one value sent is the one the side holds, saving nothing and opening no override', async () => {
    const { enter, saveSideLine, opened } = entry({ before: { firstPeriod: 1, score: 17 } });

    await expect(enter({ periodScores: PERIODS, final: FINAL })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED' });

    expect(saveSideLine).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses a line of periods alone that the side already holds with 409 ADMIN_OVERRIDE_SAME_AS_FEED, naming the periods', async () => {
    const { enter, saveSideLine } = entry({ before: { firstPeriod: 3, score: null } });

    await expect(enter({ periodScores: PERIODS })).rejects.toThrow(/already holds that set of period scores/);

    expect(saveSideLine).not.toHaveBeenCalled();
  });

  it('asks the settled-slot step about the change each value sent makes to a completed Game, before it writes, and answers what it did with the match changed (#3284)', async () => {
    const { enter, writtenMatch, asked, bracketBefore } = entry({ completed: true, consequence: RESETTLE });
    const match = expectDefined(bracketBefore.find((each) => each.matchNumber === 1 && each.roundNumber === 1), 'match 1');

    await expect(enter({ periodScores: PERIODS, final: FINAL })).resolves.toEqual({ match: scheduleOf(writtenMatch), entry: RESETTLE });

    expect(asked).toEqual([[sidePeriodScoresChangeOf(match, expectDefined(gameNumbered(match, 1))), sideFinalChangeOf(match, expectDefined(gameNumbered(match, 1)), [])]]);
  });

  it('tells the settled-slot step that the last Game of a decided series moves the slot its tiebreakers were measured on, from the series\' own Games (#4622)', async () => {
    const { enter, asked, bracketBefore } = entry({ completed: true, tiebreakerSeries: true, consequence: RESETTLE });
    const match = expectDefined(bracketBefore.find((each) => each.matchNumber === 1 && each.roundNumber === 1), 'match 1');

    await enter({ final: FINAL });

    expect(asked).toEqual([[{ sportEventId: EVENT_ID, seasonSlotIds: [match.slot.seasonSlotId], changedGames: [expect.objectContaining({ id: expectDefined(gameNumbered(match, 1)).id })] }]]);
  });

  it('refuses a synced line the settled-slot step refuses (a closed championship year), saving nothing and opening no override', async () => {
    const refusal = new Error('closed year');
    const { enter, saveSideLine, opened } = entry({ completed: true, refusal });

    await expect(enter({ final: FINAL })).rejects.toBe(refusal);

    expect(saveSideLine).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses a synced line with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED before saving anything', async () => {
    const { enter, saveSideLine } = entry();

    await expect(enter({ periodScores: PERIODS }, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED' });

    expect(saveSideLine).not.toHaveBeenCalled();
  });

  it('refuses a line that sends neither value with 400 BAD_REQUEST, reading nothing', async () => {
    const { enter, saveSideLine, findSideResultId } = entry();

    await expect(enter({})).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect([saveSideLine.mock.calls.length, findSideResultId.mock.calls.length]).toEqual([0, 0]);
  });

  it('refuses an event that does not exist with 404 EVENT_NOT_FOUND, and a Game the event does not have with 404 BRACKET_MATCH_NOT_FOUND, saving nothing', async () => {
    const missingEvent = entry({ isTest: null });
    const missingGame = entry();

    await expect(missingEvent.enter({ periodScores: PERIODS })).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
    await expect(missingGame.enter({ periodScores: PERIODS }, ADMIN, 'no-such-game')).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
    await expect(missingGame.enter({ periodScores: PERIODS }, ADMIN, 'no-such-game')).rejects.toBeInstanceOf(CodedError);
    expect([missingEvent.saveSideLine.mock.calls.length, missingGame.saveSideLine.mock.calls.length]).toEqual([0, 0]);
  });

  it('fails, opening no override, when the saved Game has no result row for the side, which the write itself always leaves', async () => {
    const { enter, findSideResultId, opened } = entry();
    findSideResultId.mockResolvedValue(null);

    await expect(enter({ periodScores: PERIODS })).rejects.toThrow(/has no result row for side 1 after its line was saved/);
    expect(opened).toEqual([]);
  });
});
