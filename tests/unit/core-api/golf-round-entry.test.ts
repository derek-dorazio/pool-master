import { jest } from '@jest/globals';
import { AdminEntryReach, AdminOverrideFact, ProviderSyncKind, AdminOverrideKind, AdminOverrideLockScope, GameSideStatus, MatchStatus, type AdminOverrideKey, type AdminOverrideScope, type AdminOverrideStoredValue, type FactSource, type StandingAdminOverride } from '@poolmaster/shared/domain';
import type { FieldSideResult } from '@poolmaster/shared/db';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { GolfRoundEntry } from '../../../packages/core-api/src/modules/events/golf-round-entry';
import { StrokePlayResultError, type GolfRoundScorePatch } from '../../../packages/core-api/src/modules/scoring-families/stroke-play/stroke-play-result-service';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { NOTHING_SETTLED, recordingEntryConsequences, settledAskedOf } from '../../support/admin-entry-consequences';
import type { SettledResultEntryConsequence } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry-consequence';
import { SeriesFormat, SlotKind, SlotPairing, type SportEventRound } from '@poolmaster/shared/domain';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { ofKind } from '../../support/slot-kind-definitions';

// A root admin's round for one golfer (#3284): on every event, a test event included (#3870), a
// correction over the feed, or a fill where it sent none, with one
// STROKE_PLAY_ROUND override on the round's side result opened with the write.

const EVENT_ID = 'event-golf';
const GOLFER = 'field-row-ana';
const NOW = new Date('2027-04-10T12:00:00.000Z');
const NOTE = 'The card was signed for 69.';
const SLOT_ID = 'season-slot-1';

/** The event's round 1, played in its one Season slot. */
const ROUND_ONE: SportEventRound = {
  id: 'round-1', sportEventId: EVENT_ID, roundNumber: 1, scheduledDate: NOW, scheduledEndAt: null, createdAt: NOW, updatedAt: NOW,
  slot: { seasonSlotId: SLOT_ID, slotDefinitionId: 'slot-definition-1', name: null, ...ofKind(SlotKind.TOURNAMENT), weekNumber: null, seriesGames: 1, seriesFormat: SeriesFormat.SINGLE_GAME, pairing: SlotPairing.FIXED, canEndTied: false, isNeutralSite: false, squaresEligible: false, periods: null, tiebreakerMatchId: null },
};

/** Ana's round 1 as the feed stored it: 70 strokes, two under, finished. */
function fedRound(): FieldSideResult {
  return {
    sideResultId: 'side-result-1', gameId: 'game-1', sideNumber: 1, roundNumber: 1, seasonSlotId: 'season-slot-1', gameStatus: MatchStatus.COMPLETED, gameCompletedAt: NOW, updatedAt: NOW,
    sportEventParticipantId: GOLFER, score: 70, scoreToPar: -2, periodsCompleted: 18, position: null, startPosition: null, status: GameSideStatus.FINISHED,
  };
}

/** The entry over an event that is a test event or not, with Ana's round 1 stored or none yet. */
function entry({ isTest = false, fed = !isTest, stored = true, consequence = NOTHING_SETTLED, keepsRounds = true }: { isTest?: boolean; fed?: boolean; stored?: boolean; consequence?: SettledResultEntryConsequence; keepsRounds?: boolean } = {}) {
  const settled = recordingEntryConsequences(consequence);
  const results: FieldSideResult[] = stored ? [fedRound()] : [];
  const updateRoundScore = jest.fn(async (_eventId: string, roundNumber: number, sportEventParticipantId: string, patch: GolfRoundScorePatch, _source: Exclude<FactSource, { kind: 'FEED' }>) => {
    const index = results.findIndex((each) => each.roundNumber === roundNumber && each.sportEventParticipantId === sportEventParticipantId);
    const before = results[index] ?? { ...fedRound(), sideResultId: 'side-result-new', score: null, scoreToPar: null, periodsCompleted: null, status: null };
    const after = { ...before, ...(patch.strokes !== undefined && { score: patch.strokes }), ...(patch.scoreToPar !== undefined && { scoreToPar: patch.scoreToPar }) };
    if (index === -1) results.push(after);
    else results[index] = after;
    return { sideResultId: after.sideResultId };
  });
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; enteredByUserId: string | null; note: string }> = [];
  // Each step in order: the event's lock, and each read of the round, so a test can see the lock comes first.
  const steps: string[] = [];
  const overrides = {
    lockScope: async (scope: AdminOverrideScope) => { steps.push(`lock ${scope.kind} ${scope.kind === AdminOverrideLockScope.SPORT_EVENT ? scope.sportEventId : scope.kind === AdminOverrideLockScope.SEASON ? scope.sportLeagueSeasonId : scope.participantIds.join(",")}`); },
    standingOverride: async (_subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => null,
    open: async (opening: (typeof opened)[number]) => { opened.push(opening); return standingOverrideOn('game-1', { id: 'opened', kind: opening.kind, ...factAt(AdminOverrideFact.STROKE_PLAY_ROUND) }); },
    closeByAdmin: async (_id: string, _close: { reason: string; closedValue: AdminOverrideStoredValue | null }) => true,
    // A round is entered one at a time, so the many-value writes are never asked.
    openMany: async () => { throw new Error('A round entry opens one override'); },
    closeManyByAdmin: async () => { throw new Error('A round entry closes no overrides together'); },
  };
  const golfRoundEntry = new GolfRoundEntry({
    sportEvents: { findHandEntryState: async () => ({ testEvent: isTest, fedKinds: fed ? [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES] : [] }) },
    rounds: {
      updateRoundScore,
      requireGolfScoredEvent: async () => {
        if (!keepsRounds) throw new StrokePlayResultError('Not a stroke-play event.', 'EVENT_SCORING_FAMILY_MISMATCH', 422);
      },
    },
    fieldGames: { findResults: async () => { steps.push('read rounds'); return results; } },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides }),
    eventRounds: { findByNumber: async (_sportEventId, roundNumber) => (roundNumber === ROUND_ONE.roundNumber ? ROUND_ONE : null) },
    consequences: settled.consequences,
    now: () => NOW,
  });
  return { golfRoundEntry, updateRoundScore, opened, results, steps, asked: settled.asked };
}

describe('GolfRoundEntry', () => {
  it('saves a corrected round on a synced event as the admin\'s, and opens a CORRECTION override on its side result with the admin and the note', async () => {
    const { golfRoundEntry, updateRoundScore, opened } = entry();

    await golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { userId: 'admin-1', note: NOTE });

    // The round and its settled slots, read under the event's lock, go down to the write (#3731).
    expect(updateRoundScore).toHaveBeenCalledWith(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { kind: 'ADMIN', userId: 'admin-1', note: NOTE }, { round: ROUND_ONE, settled: settledAskedOf([{ sportEventId: EVENT_ID, seasonSlotIds: [SLOT_ID], changedGames: [] }]) });
    expect(opened).toEqual([expect.objectContaining({ subject: { fact: AdminOverrideFact.STROKE_PLAY_ROUND, subjectId: 'side-result-1' }, kind: AdminOverrideKind.CORRECTION, enteredByUserId: 'admin-1', note: NOTE })]);
  });

  it('takes the event\'s lock before it reads the golfer\'s round on a synced event, so the score sync\'s write never comes between the read and the entry', async () => {
    const { golfRoundEntry, steps } = entry();

    await golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { userId: 'admin-1', note: NOTE });

    expect(steps[0]).toBe(`lock SPORT_EVENT ${EVENT_ID}`);
    // Read once: the side result's id after the write is the write's answer (#3731).
    expect(steps.slice(1)).toEqual(['read rounds']);
  });

  it('opens a FILL override on the side result the write makes for a round the feed never sent', async () => {
    const { golfRoundEntry, opened } = entry({ stored: false });

    await golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { userId: 'admin-1', note: NOTE });

    expect(opened).toEqual([expect.objectContaining({ subject: { fact: AdminOverrideFact.STROKE_PLAY_ROUND, subjectId: 'side-result-new' }, kind: AdminOverrideKind.FILL })]);
  });

  it('takes a round entered on a test event no provider feeds as on a synced one: the note is required, and the entry opens the same override', async () => {
    const test = entry({ isTest: true });
    const synced = entry();

    await expect(test.golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69 }, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await test.golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { userId: 'admin-1', note: 'The tour corrected the card.' });
    await synced.golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { userId: 'admin-1', note: 'The tour corrected the card.' });

    expect(test.opened.length).toBe(1);
    expect(test.opened).toEqual(synced.opened);
  });

  it('opens an override for a round entered on a test event whose scores are loaded as documents, as on any fed event, and refuses it without a note (#3290)', async () => {
    const { golfRoundEntry, updateRoundScore, opened } = entry({ isTest: true, fed: true });

    await expect(golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { userId: 'admin-1', note: NOTE });

    expect(updateRoundScore).toHaveBeenCalledWith(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, expect.objectContaining({ kind: 'ADMIN', note: NOTE }), expect.objectContaining({ round: ROUND_ONE }));
    expect(opened).toEqual([expect.objectContaining({ subject: { fact: AdminOverrideFact.STROKE_PLAY_ROUND, subjectId: 'side-result-1' }, kind: AdminOverrideKind.CORRECTION, note: NOTE })]);
  });

  it('asks the settled-slot step about the round\'s own Season slot before it writes, and answers what the entry did (#3284)', async () => {
    const resettle = { reach: AdminEntryReach.SETTLED_RESULT, automaticResettle: { seasonSlotId: SLOT_ID, resettles: { contests: 1, leagues: 1 } }, resettleQueued: { seasonSlotId: SLOT_ID, dueAt: NOW } };
    const { golfRoundEntry, asked } = entry({ consequence: resettle });

    await expect(golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69, scoreToPar: -3 }, { userId: 'admin-1', note: NOTE })).resolves.toEqual(resettle);

    expect(asked).toEqual([[{ sportEventId: EVENT_ID, seasonSlotIds: [SLOT_ID], changedGames: [] }]]);
  });

  it('refuses a cut or a finish time on a synced event with 422 ROUND_VALUE_FEED_ONLY, saving nothing: neither is part of the round an override holds', async () => {
    const { golfRoundEntry, updateRoundScore, opened } = entry();

    for (const patch of [{ strokes: 69, missedCut: true }, { strokes: 69, completedAt: '2027-04-10T18:00:00.000Z' }]) {
      await expect(golfRoundEntry.enter(EVENT_ID, 1, GOLFER, patch, { userId: 'admin-1', note: NOTE })).rejects.toMatchObject({ code: 'ROUND_VALUE_FEED_ONLY', statusCode: 422 });
    }
    expect(updateRoundScore).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses a round on a synced event whose scoring family keeps no rounds with 422 EVENT_SCORING_FAMILY_MISMATCH, before its lock or any read, even one missing its strokes', async () => {
    const { golfRoundEntry, updateRoundScore, opened, steps } = entry({ keepsRounds: false, stored: false });

    await expect(golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69 }, { userId: 'admin-1', note: NOTE })).rejects.toMatchObject({ code: 'EVENT_SCORING_FAMILY_MISMATCH', statusCode: 422 });
    expect(steps).toEqual([]);
    expect(updateRoundScore).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses a synced event\'s round with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED, saving nothing', async () => {
    const { golfRoundEntry, updateRoundScore, opened } = entry();

    await expect(golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69 }, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    expect(updateRoundScore).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses the round the golfer already holds with 409 ADMIN_OVERRIDE_SAME_AS_FEED, saving nothing', async () => {
    const { golfRoundEntry, updateRoundScore, opened } = entry();

    await expect(golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 70, scoreToPar: -2 }, { userId: 'admin-1', note: NOTE })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });
    expect(updateRoundScore).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses a round the golfer has none of without both strokes and to par with 422 ROUND_VALUES_REQUIRED, saving nothing', async () => {
    const { golfRoundEntry, updateRoundScore } = entry({ stored: false });

    await expect(golfRoundEntry.enter(EVENT_ID, 1, GOLFER, { strokes: 69 }, { userId: 'admin-1', note: NOTE })).rejects.toMatchObject({ code: 'ROUND_VALUES_REQUIRED', statusCode: 422 });
    expect(updateRoundScore).not.toHaveBeenCalled();
  });
});
