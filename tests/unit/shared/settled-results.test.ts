import { expect } from '@jest/globals';
import { PickOutcome, settledPickResultOf } from '@poolmaster/shared/domain';

describe('settledPickResultOf', () => {
  it('saves a decided pick\'s outcome as it is, and nothing for a pick still to be decided', () => {
    expect([PickOutcome.CORRECT, PickOutcome.BUSTED, PickOutcome.PUSH, PickOutcome.PENDING].map(settledPickResultOf)).toEqual([PickOutcome.CORRECT, PickOutcome.BUSTED, PickOutcome.PUSH, null]);
  });
});
