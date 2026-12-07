/**
 * Whether a contest's members choose their own picks (#2698): every contest type but a random
 * draw, whose draw deals each entry its picks. The web words its way in from this.
 */
import { expect } from '@jest/globals';
import { ContestType, membersPick } from '@poolmaster/shared/domain';

describe('membersPick', () => {
  it('says a random draw\'s members pick nothing, since the draw deals each entry its picks', () => {
    expect(membersPick(ContestType.RANDOM_DRAW)).toBe(false);
  });

  it('says members choose their picks in every other contest type', () => {
    const picked = Object.values(ContestType).filter((contestType) => contestType !== ContestType.RANDOM_DRAW);
    expect(picked.map(membersPick)).toEqual(picked.map(() => true));
  });
});
