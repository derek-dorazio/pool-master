import { AdminOverrideFact, AdminOverrideLockScope, type AdminOverrideScope } from '@poolmaster/shared/domain';
import { lockScopeOfFacts, standingOverridesToWrite } from '../../../packages/core-api/src/modules/admin-overrides/scope-locks';

// The one lock a root admin's action and the feed's write of the same fact share (#3501): the scope
// the fact policy table names for the fact, built from where the value is.
describe('the lock scope of override facts', () => {
  it('locks the event\'s scope once for a side\'s two facts, and reads the facts\' standing overrides under the same scope', async () => {
    const locked: AdminOverrideScope[] = [];
    const read: Array<{ scope: AdminOverrideScope; facts: readonly AdminOverrideFact[] }> = [];
    const facts = [AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE];
    const overrides = {
      lockScope: async (scope: AdminOverrideScope) => { locked.push(scope); },
      standingOverridesToWrite: async (scope: AdminOverrideScope, asked: readonly AdminOverrideFact[]) => { read.push({ scope, facts: asked }); return []; },
    };

    await lockScopeOfFacts(overrides, facts, { sportEventId: 'event-1' });
    await standingOverridesToWrite(overrides, facts, { sportEventId: 'event-1' });

    const eventScope = { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: 'event-1' };
    expect(locked).toEqual([eventScope]);
    expect(read).toEqual([{ scope: eventScope, facts }]);
  });

  it('refuses a lock of no facts, which names no scope, taking no lock', async () => {
    const lockScope = jest.fn(async () => undefined);

    expect(() => lockScopeOfFacts({ lockScope }, [], { sportEventId: 'event-1' })).toThrow('do not share one lock scope');
    expect(lockScope).not.toHaveBeenCalled();
  });
});
