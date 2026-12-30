import { AdminOverrideFact, AdminOverrideKind, AdminOverrideLockScope, type AdminOverrideScope } from '@poolmaster/shared/domain';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { lockScopeOfFacts, standingOverridesToWrite } from '../../../packages/core-api/src/modules/admin-overrides/scope-locks';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// The one lock a root admin's action and the feed's write of the same fact share (#3501): the scope
// the fact policy table names for the fact, built from where the value is.
describe('the lock scope of override facts', () => {
  it('locks the event\'s scope once for a side\'s two facts, and reads the facts\' standing overrides under the same scope', async () => {
    const locked: AdminOverrideScope[] = [];
    const read: Array<{ scope: AdminOverrideScope; facts: readonly AdminOverrideFact[] }> = [];
    const facts = [AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE];
    const overrideLocks = { lockScope: async (scope: AdminOverrideScope) => { locked.push(scope); } };
    const overrides = {
      standingOverridesToWrite: async (scope: AdminOverrideScope, asked: readonly AdminOverrideFact[]) => { read.push({ scope, facts: asked }); return []; },
    };

    await lockScopeOfFacts(overrideLocks, facts, { sportEventId: 'event-1' });
    await standingOverridesToWrite(overrides, facts, { sportEventId: 'event-1' });

    const eventScope = { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: 'event-1' };
    expect(locked).toEqual([eventScope]);
    expect(read).toEqual([{ scope: eventScope, facts }]);
  });

  it('locks the Season\'s scope for a Season\'s own fact (#2644), and refuses a place that does not name the fact\'s scope, at compile time and, cast past it, at run time, taking no lock', async () => {
    const locked: AdminOverrideScope[] = [];
    const overrideLocks = { lockScope: async (scope: AdminOverrideScope) => { locked.push(scope); } };

    await lockScopeOfFacts(overrideLocks, [AdminOverrideFact.SEASON_SCHEDULE_STATE], { sportLeagueSeasonId: 'season-1' });
    // @ts-expect-error A Season's fact is locked at its Season, never at an event.
    await expect(lockScopeOfFacts(overrideLocks, [AdminOverrideFact.SEASON_SCHEDULE_STATE], { sportEventId: 'event-1' })).rejects.toThrow('SEASON_SCHEDULE_STATE locks its SEASON');
    // @ts-expect-error An event's fact is locked at its event, never at a Season.
    await expect(lockScopeOfFacts(overrideLocks, [AdminOverrideFact.GAME_KICKOFF], { sportLeagueSeasonId: 'season-1' })).rejects.toThrow('GAME_KICKOFF locks its SPORT_EVENT');

    expect(locked).toEqual([{ kind: AdminOverrideLockScope.SEASON, sportLeagueSeasonId: 'season-1' }]);
  });

  it('refuses a lock of no facts, which names no scope, taking no lock', async () => {
    const lock = jest.fn(async () => undefined);

    await expect(lockScopeOfFacts<AdminOverrideFact>({ lockScope: lock }, [], { sportEventId: 'event-1' })).rejects.toThrow('do not share one lock scope');
    expect(lock).not.toHaveBeenCalled();
  });
});

// An entry's override is recorded only under the lock its entry took for that fact (#3501).
describe('AdminOverrideEntries.record under its lock', () => {
  it('refuses to record an entry of a fact the lock was not taken for, opening nothing', async () => {
    const open = jest.fn();
    const entries = new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides: { open, openMany: jest.fn(), closeByAdmin: jest.fn(), closeManyByAdmin: jest.fn(), lockScope: async () => undefined } });
    const lock = await entries.lockFor([AdminOverrideFact.GAME_KICKOFF], { sportEventId: 'event-1' });

    await expect(entries.record(lock, { fact: AdminOverrideFact.GAME_SIDE_SCORE, subjectId: 'side-result-1' }, { refused: null, kind: AdminOverrideKind.FILL, supersedes: null, replaced: null }, { kind: 'ADMIN', userId: 'admin-1', note: 'The league published it.' }, new Date()))
      .rejects.toThrow('recorded under a lock taken for GAME_KICKOFF');
    expect(open).not.toHaveBeenCalled();
  });
});
