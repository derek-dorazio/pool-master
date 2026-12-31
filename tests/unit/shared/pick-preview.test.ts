/**
 * Whether a contest setup's picks can be previewed on its event before the contest exists, and why
 * not: what a contest type never previews, then what the event still waits for.
 */
import { ContestType, needsGameChosen, pickPreviewRefusal, PickPreviewRefusal, previewsFromTeamSet, SportEventStatus, type PickPreviewEvent } from '@poolmaster/shared/domain';

const EVERY_TYPE = Object.values(ContestType);
const READY: PickPreviewEvent = { status: SportEventStatus.SCHEDULED, participantCount: 8, ownTeamSet: { tierSizes: [4, 4], isPriced: true } };
const refusals = (event: PickPreviewEvent) => Object.fromEntries(EVERY_TYPE.map((contestType) => [contestType, pickPreviewRefusal(contestType, event)]));
const NEVER = {
  [ContestType.RANDOM_DRAW]: PickPreviewRefusal.PICKS_DEALT,
  [ContestType.SQUARES]: PickPreviewRefusal.BOXES_CLAIMED,
  [ContestType.CLUTCH_CARD]: PickPreviewRefusal.NO_PREVIEW_YET,
};
const all = (refusal: PickPreviewRefusal | null) => ({ ...Object.fromEntries(EVERY_TYPE.map((contestType) => [contestType, refusal])), ...NEVER });

describe('pickPreviewRefusal', () => {
  it('previews every type\'s picks on a released event with its field, tiers and prices, but a draw\'s, squares\' and a Clutch Card\'s, each with its own reason', () => {
    expect(refusals(READY)).toEqual(all(null));
  });

  it('waits for the event\'s release, then for its field, and still gives a type never previewed its own reason', () => {
    expect(refusals({ ...READY, status: SportEventStatus.DRAFT, participantCount: 0 })).toEqual(all(PickPreviewRefusal.EVENT_NOT_RELEASED));
    expect(refusals({ ...READY, participantCount: 0 })).toEqual(all(PickPreviewRefusal.FIELD_NOT_LOADED));
  });

  it('refuses a tiered preview alone while the event\'s tiers are not built or one is empty', () => {
    for (const tierSizes of [[], [4, 0]]) {
      expect(refusals({ ...READY, ownTeamSet: { tierSizes, isPriced: true } })).toEqual({ ...all(null), [ContestType.TIERED]: PickPreviewRefusal.PICKS_NOT_TIERED });
    }
  });

  it('refuses a budget preview alone while the event\'s field is not priced', () => {
    expect(refusals({ ...READY, ownTeamSet: { tierSizes: [4, 4], isPriced: false } })).toEqual({ ...all(null), [ContestType.BUDGET_PICK]: PickPreviewRefusal.FIELD_NOT_PRICED });
  });

  it('reads the event\'s own team set for a tiered and a budget preview only', () => {
    expect(EVERY_TYPE.filter(previewsFromTeamSet)).toEqual([ContestType.TIERED, ContestType.BUDGET_PICK]);
  });
});

describe('needsGameChosen', () => {
  it('asks the commissioner for a game for squares alone', () => {
    expect(EVERY_TYPE.filter(needsGameChosen)).toEqual([ContestType.SQUARES]);
  });
});
