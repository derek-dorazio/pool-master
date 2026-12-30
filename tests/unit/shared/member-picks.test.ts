/**
 * Whether a contest's members choose their own picks (#2698): every contest type but a random
 * draw, whose draw deals each entry its picks. The web words its way in from this.
 */
import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestType, EnteredBy, enteredBy, hasSubmittedSlot, membersPick } from '@poolmaster/shared/domain';

describe('membersPick', () => {
  it('says a random draw\'s members pick nothing, since the draw deals each entry its picks', () => {
    expect(membersPick(ContestType.RANDOM_DRAW)).toBe(false);
  });

  it('says members choose their picks in every other contest type', () => {
    const picked = Object.values(ContestType).filter((contestType) => contestType !== ContestType.RANDOM_DRAW);
    expect(picked.map(membersPick)).toEqual(picked.map(() => true));
  });
});

describe('enteredBy', () => {
  it('says joining enters a random draw, holding a box a squares contest, and submitting an entry every other type', () => {
    expect(enteredBy(ContestType.RANDOM_DRAW)).toBe(EnteredBy.JOINING);
    expect(enteredBy(ContestType.SQUARES)).toBe(EnteredBy.HOLDING_A_BOX);
    const others = Object.values(ContestType).filter((type) => type !== ContestType.RANDOM_DRAW && type !== ContestType.SQUARES);
    expect(others.map(enteredBy)).toEqual(others.map(() => EnteredBy.SUBMITTING));
  });
});

describe('hasSubmittedSlot', () => {
  const { DRAFT, SUBMITTED } = ContestEntryStatus;

  it('says an entry with one submitted slot was submitted, whichever slot it is', () => {
    expect(hasSubmittedSlot({ slots: [{ status: DRAFT }, { status: SUBMITTED }] })).toBe(true);
  });

  it('says an entry whose every slot is a draft, or that has none, was not', () => {
    expect(hasSubmittedSlot({ slots: [{ status: DRAFT }, { status: DRAFT }] })).toBe(false);
    expect(hasSubmittedSlot({ slots: [] })).toBe(false);
  });
});
