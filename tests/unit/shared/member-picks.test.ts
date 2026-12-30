/**
 * Whether a contest's members choose their own picks (#2698): every contest type but a random
 * draw, whose draw deals each entry its picks. The web words its way in from this.
 */
import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestType, EnteredBy, enteredBy, hasEntered, hasSubmittedSlot, membersPick } from '@poolmaster/shared/domain';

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

describe('hasEntered', () => {
  const draft = { slots: [{ status: ContestEntryStatus.DRAFT }], holdsABox: false };
  const submitted = { ...draft, slots: [{ status: ContestEntryStatus.SUBMITTED }] };

  it.each([
    ['a lineup once it is submitted', ContestType.TIERED, draft, submitted],
    ['a squares entry once it holds a box', ContestType.SQUARES, submitted, { ...draft, holdsABox: true }],
  ])('counts %s, and not before', (_case, contestType, before, after) => {
    expect([hasEntered(contestType, before), hasEntered(contestType, after)]).toEqual([false, true]);
  });

  it('counts a random draw\'s entry from the start, since joining enters it', () => {
    expect(hasEntered(ContestType.RANDOM_DRAW, draft)).toBe(true);
  });
});
