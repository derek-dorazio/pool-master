import { UpdateGolfRoundScoreRequestSchema } from '../../../packages/shared/dto';

// A round's holes are its slot's period count (#2047), so the contract only refuses a negative
// thru; the service refuses one past the round's holes (422 ROUND_THRU_BEYOND_HOLES).
describe('golf score-correction contract — holes', () => {
  it('rejects a single-cell correction with a negative number of holes completed', () => {
    expect(UpdateGolfRoundScoreRequestSchema.safeParse({ thru: -1 }).success).toBe(false);
  });
});
