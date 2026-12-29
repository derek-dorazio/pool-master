import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { recordingDerivations } from '../../support/event-derivations';
import { jest } from '@jest/globals';
import { AdminOverrideFact, AdminOverrideKind, ProviderSyncKind, AdminOverrideLockScope, gameNumbered, StartPrecision, type AdminOverrideScope, type AdminOverrideStoredValue, type AdminOverrideKey, type BackgroundJobRequest, type FactSource, type SportEventRoundMatchResults, type StandingAdminOverride } from '@poolmaster/shared/domain';
import type { SportEventRoundMatchGameSync } from '@poolmaster/shared/db';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { RootAdminKickoffEntry } from '../../../packages/core-api/src/modules/events/root-admin-kickoff-entry';
import type { SportEventBracketService } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { SportEventError } from '../../../packages/core-api/src/modules/events/errors';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { testDomainEvents } from '../../support/domain-events';
import { gameReadersOver, inMemoryMatchReads, scheduleOf } from '../../support/in-memory-match-reads';
import { expectDefined } from '../../support/expect-defined';
import { standingOverrideOn } from '../../support/standing-overrides';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// A root admin's kickoff for a synced Game whose feed sent none, or its day only (#3066, #3281):
// written through the kickoff's owner, with an AdminOverride on the Game saying whose it is and why.

const EVENT_ID = 'event-bracket';
const KICKOFF = new Date('2027-01-12T01:30:00.000Z');
const NOW = new Date('2027-01-10T12:00:00.000Z');
const ADMIN: Extract<FactSource, { kind: 'ADMIN' }> = { kind: 'ADMIN', userId: 'admin-1', note: 'The league published it.' };

/** The bracket with match 1 holding the kickoff given for Game 1, and a Game 2 of its own. */
function bracketWith(gameOne: { scheduledDate: Date | null; scheduledDatePrecision: StartPrecision | null }): SportEventRoundMatchResults[] {
  return eightTeamBracket(EVENT_ID).map((match) => {
    if (match.matchNumber !== 1 || match.roundNumber !== 1) return match;
    const first = expectDefined(gameNumbered(match, 1), 'game 1');
    return { ...match, ...gameOne, games: [...match.games, { ...first, id: 'game-2', gameNumber: 2, scheduledDate: null, scheduledDatePrecision: null }] };
  });
}

/** The entry over a bracket, with the Games in `standing` already holding an admin's kickoff. */
function entry({ isTest = false, gameOne = { scheduledDate: null, scheduledDatePrecision: null }, standing = false }: {
  isTest?: boolean | null;
  gameOne?: { scheduledDate: Date | null; scheduledDatePrecision: StartPrecision | null };
  standing?: boolean;
} = {}) {
  const bracket = bracketWith(gameOne);
  const match = expectDefined(bracket.find((each) => each.roundNumber === 1 && each.matchNumber === 1), 'match 1');
  const updateMatch = jest.fn<SportEventBracketService['updateMatch']>().mockResolvedValue(undefined);
  const applySync = jest.fn(async (_sync: SportEventRoundMatchGameSync, _jobs?: readonly BackgroundJobRequest[]) => undefined);
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; enteredByUserId: string | null; enteredAt: Date; note: string }> = [];
  const closed: Array<{ id: string; reason: string; closedValue: AdminOverrideStoredValue | null }> = [];
  // Each lock taken, and how many reads came before it: the entry reads under the lock (#3501).
  const locked: Array<{ scope: AdminOverrideScope; readsBefore: number }> = [];
  let reads = 0;
  const overrides = {
    lock: async (scope: AdminOverrideScope) => { locked.push({ scope, readsBefore: reads }); },
    standingOverride: async (subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => {
      reads += 1;
      return standing ? standingOverrideOn(subject.subjectId) : null;
    },
    open: async (opening: (typeof opened)[number]) => { opened.push(opening); return standingOverrideOn(opening.subject.subjectId, { id: 'opened', kind: opening.kind }); },
    closeByAdmin: async (id: string, close: { reason: string; closedValue: AdminOverrideStoredValue | null }) => { closed.push({ id, reason: close.reason, closedValue: close.closedValue }); return true; },
    // A Game's line enters one fact at a time: no batch of entries.
    openMany: async () => { throw new Error('A Game entry opens one override at a time.'); },
    closeManyByAdmin: async () => { throw new Error('A Game entry closes one override at a time.'); },
  };
  const derivations = recordingDerivations();
  const kickoffEntry = calledVia(new RootAdminKickoffEntry({
    derivations,
    sportEvents: { findHandEntryState: async () => (isTest === null ? null : { testEvent: isTest, fedKinds: isTest ? [] : [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES] }) },
    ...gameReadersOver(inMemoryMatchReads(async () => bracket)),
    bracket: { updateMatch },
    games: { applySync },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides, scopeLocks: overrides }),
    domainEvents: testDomainEvents(),
    now: () => NOW,
  }), viaAdmin());
  const gameOneId = expectDefined(gameNumbered(match, 1), 'game 1').id;
  return { kickoffEntry, match, updateMatch, applySync, opened, closed, gameOneId, derivations, locked };
}

describe('RootAdminKickoffEntry', () => {
  it('takes the event\'s lock once, before it reads the override on the Game, so the slate sync\'s write cannot come between (#3501)', async () => {
    const { kickoffEntry, gameOneId, locked } = entry({ standing: true });

    await kickoffEntry.enter(EVENT_ID, gameOneId, KICKOFF, ADMIN);

    expect(locked).toEqual([{ scope: { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: EVENT_ID }, readsBefore: 0 }]);
  });

  it('writes Game 1\'s kickoff on its match as a time of day and opens a FILL override on the Game with the admin, the moment and the note', async () => {
    const { kickoffEntry, match, updateMatch, applySync, opened, closed, gameOneId } = entry();

    await expect(kickoffEntry.enter(EVENT_ID, gameOneId, KICKOFF, ADMIN)).resolves.toEqual(scheduleOf(match));

    expect(updateMatch).toHaveBeenCalledWith(expect.objectContaining({ sportEventId: EVENT_ID, roundNumber: 1, matchNumber: 1 }), { kickoff: { scheduled: { at: KICKOFF, precision: StartPrecision.DATE_TIME }, source: ADMIN } });
    expect(applySync).not.toHaveBeenCalled();
    expect(opened).toEqual([{ subject: { fact: AdminOverrideFact.GAME_KICKOFF, subjectId: gameOneId }, kind: AdminOverrideKind.FILL, enteredByUserId: 'admin-1', enteredAt: NOW, note: ADMIN.note }]);
    expect(closed).toEqual([]);
  });

  it('writes a later Game\'s kickoff on the Game itself as the admin\'s, derives its event as games changed so its slot is dated again, and opens its override', async () => {
    const { kickoffEntry, updateMatch, applySync, opened, derivations } = entry();

    await kickoffEntry.enter(EVENT_ID, 'game-2', KICKOFF, ADMIN);

    expect(updateMatch).not.toHaveBeenCalled();
    const [sync, jobs] = expectDefined(applySync.mock.calls[0], 'the Game write');
    expect(sync.rescheduled).toEqual([{ id: 'game-2', scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME }]);
    expect(sync.enterableFacts).toEqual({ source: ADMIN, at: NOW, overrideEffects: [] });
    expect((jobs ?? []).map((job) => job.type)).not.toContain('REFRESH_SEASON_SLOT_DATES');
    expect(derivations.calls).toEqual([{ sportEventId: EVENT_ID, wrote: [EventWrite.GAMES_CHANGED] }]);
    expect(opened.map((each) => each.subject.subjectId)).toEqual(['game-2']);
  });

  it('refuses a Game of another event with 404 GAME_KICKOFF_GAME_NOT_FOUND, writing nothing', async () => {
    const { kickoffEntry, updateMatch, opened, gameOneId } = entry();

    await expect(kickoffEntry.enter('event-other', gameOneId, KICKOFF, ADMIN)).rejects.toMatchObject({ code: 'GAME_KICKOFF_GAME_NOT_FOUND', statusCode: 404 });

    expect([updateMatch.mock.calls.length, opened.length]).toEqual([0, 0]);
  });

  it('fills over a fed day only, but refuses a kickoff the feed sent with its time with 409 GAME_KICKOFF_FED, writing nothing', async () => {
    const overDay = entry({ gameOne: { scheduledDate: new Date('2027-01-12T00:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE } });
    const fed = entry({ gameOne: { scheduledDate: new Date('2027-01-12T03:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });

    await overDay.kickoffEntry.enter(EVENT_ID, overDay.gameOneId, KICKOFF, ADMIN);
    await expect(fed.kickoffEntry.enter(EVENT_ID, fed.gameOneId, KICKOFF, ADMIN)).rejects.toMatchObject({ code: 'GAME_KICKOFF_FED', statusCode: 409 });

    expect([overDay.updateMatch.mock.calls.length, overDay.opened.map((each) => each.kind), fed.updateMatch.mock.calls.length, fed.opened]).toEqual([1, [AdminOverrideKind.FILL], 0, []]);
  });

  it('replaces the admin\'s own standing kickoff: the old override closes as superseded carrying the kickoff it held, and a new one opens', async () => {
    const earlier = new Date('2027-01-12T02:00:00.000Z');
    const { kickoffEntry, updateMatch, opened, closed, gameOneId } = entry({ gameOne: { scheduledDate: earlier, scheduledDatePrecision: StartPrecision.DATE_TIME }, standing: true });

    await kickoffEntry.enter(EVENT_ID, gameOneId, KICKOFF, ADMIN);

    expect(updateMatch).toHaveBeenCalledTimes(1);
    expect(closed).toEqual([{ id: `override-${gameOneId}`, reason: 'SUPERSEDED_BY_ADMIN', closedValue: { at: earlier.toISOString(), precision: StartPrecision.DATE_TIME } }]);
    expect(opened.map((each) => each.kind)).toEqual([AdminOverrideKind.FILL]);
  });

  it('refuses the kickoff the Game already has with 409 ADMIN_OVERRIDE_SAME_AS_FEED, the feed\'s or the admin\'s own, writing nothing', async () => {
    const timed = { scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME };
    const fed = entry({ gameOne: timed });
    const own = entry({ gameOne: timed, standing: true });

    await expect(fed.kickoffEntry.enter(EVENT_ID, fed.gameOneId, KICKOFF, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });
    await expect(own.kickoffEntry.enter(EVENT_ID, own.gameOneId, KICKOFF, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });

    expect([fed, own].flatMap(({ updateMatch, opened, closed }) => [updateMatch.mock.calls.length, opened.length, closed.length])).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('opens the same fill on a test event no provider feeds as on a synced one', async () => {
    const test = entry({ isTest: true });

    await test.kickoffEntry.enter(EVENT_ID, test.gameOneId, KICKOFF, ADMIN);

    expect(test.opened).toHaveLength(1);
  });

  it('refuses no such event with 404 EVENT_NOT_FOUND, and a Game not in the event with 404, writing nothing', async () => {
    const missing = entry({ isTest: null });
    const synced = entry();

    await expect(missing.kickoffEntry.enter(EVENT_ID, missing.gameOneId, KICKOFF, ADMIN)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
    await expect(synced.kickoffEntry.enter(EVENT_ID, 'no-such-game', KICKOFF, ADMIN)).rejects.toBeInstanceOf(SportEventError);
    await expect(synced.kickoffEntry.enter(EVENT_ID, 'no-such-game', KICKOFF, ADMIN)).rejects.toMatchObject({ code: 'GAME_KICKOFF_GAME_NOT_FOUND', statusCode: 404 });

    expect([missing, synced].flatMap(({ updateMatch, applySync, opened }) => [updateMatch.mock.calls.length, applySync.mock.calls.length, opened.length])).toEqual([0, 0, 0, 0, 0, 0]);
  });
});
