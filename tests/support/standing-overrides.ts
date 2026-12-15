/**
 * A root admin's standing override for tests that hand one to a writer or a screen read (#3281): a
 * fill of a Game's kickoff unless the test says otherwise.
 */
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, type StandingAdminOverride } from '@poolmaster/shared/domain';

export function standingOverrideOn(gameId: string, overrides: Partial<StandingAdminOverride> = {}): StandingAdminOverride {
  return {
    id: `override-${gameId}`,
    fact: AdminOverrideFact.GAME_KICKOFF,
    kind: AdminOverrideKind.FILL,
    status: AdminOverrideStatus.OPEN,
    subjectId: gameId,
    gameId,
    sideNumber: null,
    enteredByUserId: 'admin-1',
    enteredAt: new Date('2027-01-01T00:00:00.000Z'),
    note: 'The league published it.',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    ...overrides,
  };
}
