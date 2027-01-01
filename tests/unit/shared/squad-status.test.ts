import { describe, expect, it } from '@jest/globals';
import { SquadChangeRefusal, squadChangeRefusal, SquadStatus } from '../../../packages/shared/domain';

describe('squadChangeRefusal', () => {
  it('gives no reason for an active team, so it takes changes', () => {
    expect(squadChangeRefusal({ status: SquadStatus.ACTIVE })).toBeNull();
  });

  it('says an inactive team takes no changes because it is inactive', () => {
    expect(squadChangeRefusal({ status: SquadStatus.INACTIVE })).toBe(SquadChangeRefusal.SQUAD_INACTIVE);
  });
});
