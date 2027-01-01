/**
 * Whether an entry was submitted, and whether it counts as entered in its contest type: once it is
 * submitted, holds a box, or from the moment its team joins a random draw.
 */
import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestType, hasEntered, hasSubmittedSlot } from '@poolmaster/shared/domain';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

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
    expect([hasEntered(typeDefinitionOf(contestType), before), hasEntered(typeDefinitionOf(contestType), after)]).toEqual([false, true]);
  });

  it('counts a random draw\'s entry from the start, since joining enters it', () => {
    expect(hasEntered(typeDefinitionOf(ContestType.RANDOM_DRAW), draft)).toBe(true);
  });
});
