import { ContestEntryStatus, ContestType } from '@poolmaster/contract';

/**
 * Whether a contest of each contest type has its members choose their own picks (#2698): a random
 * draw's draw deals each entry its picks, so its members only enter. The one place the rule is
 * kept; the contest read sends it as `membersPick`, and the web words its way in from it ("Make
 * your picks" or "Join the draw").
 */
const MEMBERS_PICK_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: true,
  [ContestType.BUDGET_PICK]: true,
  [ContestType.RANDOM_DRAW]: false,
  [ContestType.PICK_EM]: true,
  [ContestType.BRACKET]: true,
  [ContestType.SURVIVOR]: true,
  [ContestType.SQUARES]: true,
  [ContestType.CLUTCH_CARD]: true,
} as const satisfies Readonly<Record<ContestType, boolean>>;

/** What makes a team entered in a contest (#4151). */
export const EnteredBy = {
  /** An entry submitted for one of the contest's slots: a draft has not entered. */
  SUBMITTING: 'SUBMITTING',
  /** An entry holding a box: a squares entry is submitted only at the draw. */
  HOLDING_A_BOX: 'HOLDING_A_BOX',
  /** Any entry: a random draw's members submit nothing, so joining is entering. */
  JOINING: 'JOINING',
} as const;
export type EnteredBy = (typeof EnteredBy)[keyof typeof EnteredBy];

const ENTERED_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: EnteredBy.SUBMITTING,
  [ContestType.BUDGET_PICK]: EnteredBy.SUBMITTING,
  [ContestType.RANDOM_DRAW]: EnteredBy.JOINING,
  [ContestType.PICK_EM]: EnteredBy.SUBMITTING,
  [ContestType.BRACKET]: EnteredBy.SUBMITTING,
  [ContestType.SURVIVOR]: EnteredBy.SUBMITTING,
  [ContestType.SQUARES]: EnteredBy.HOLDING_A_BOX,
  [ContestType.CLUTCH_CARD]: EnteredBy.SUBMITTING,
} as const satisfies Readonly<Record<ContestType, EnteredBy>>;

/**
 * What makes a team entered in a contest of this type, while it takes entries: the one rule the
 * contest page's entered count, the commissioner's "Yet to enter" and the entry reminder go by.
 */
export function enteredBy(contestType: ContestType): EnteredBy {
  return ENTERED_BY_CONTEST_TYPE[contestType];
}

/**
 * Whether an entry was submitted for at least one of its slots: what enters it where submitting
 * does (`enteredBy`), and what gives it a row on a completed contest's leaderboard.
 */
export function hasSubmittedSlot(entry: { readonly slots: readonly { readonly status: ContestEntryStatus }[] }): boolean {
  return entry.slots.some((slot) => slot.status === ContestEntryStatus.SUBMITTED);
}

/**
 * Whether an entry has entered its contest, by what enters one of its type (`enteredBy`). Until it
 * has, it shows only to its own team (#1739): the entry list, the selection room, an entry's own
 * page and its game picks all go by this. `holdsABox` matters to a squares contest alone.
 */
export function hasEntered(contestType: ContestType, entry: Parameters<typeof hasSubmittedSlot>[0] & { readonly holdsABox: boolean }): boolean {
  switch (enteredBy(contestType)) {
    case EnteredBy.SUBMITTING:
      return hasSubmittedSlot(entry);
    case EnteredBy.HOLDING_A_BOX:
      return entry.holdsABox;
    case EnteredBy.JOINING:
      return true;
  }
}

/** Whether a contest of this type has its members choose their own picks, from `MEMBERS_PICK_BY_CONTEST_TYPE`. */
export function membersPick(contestType: ContestType): boolean {
  return MEMBERS_PICK_BY_CONTEST_TYPE[contestType];
}
