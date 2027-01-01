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

/** What stops a week's picks being submitted. */
export const PredictionIssueKind = {
  /** A game of the week has no pick. */
  WEEK_INCOMPLETE: 'WEEK_INCOMPLETE',
  /** A confidence pool's pick holds no value. */
  CONFIDENCE_MISSING: 'CONFIDENCE_MISSING',
  /** A confidence pool's picks all hold a value, but not 1 to the week's game count, each used once. */
  CONFIDENCE_INVALID: 'CONFIDENCE_INVALID',
  /** No guess of the tiebreaker game's total points: a bracket's final (#721), a week's last game (#717). */
  TIEBREAKER_MISSING: 'TIEBREAKER_MISSING',
  /** A survivor week (#719) has other than one pick: the event's first round needs one, and any round holds at most one. */
  ONE_PICK_REQUIRED: 'ONE_PICK_REQUIRED',
  /** A survivor pick names a team the entry picked in another week or round. */
  TEAM_ALREADY_USED: 'TEAM_ALREADY_USED',
  /** A survivor entry is out, so it plays no later week. */
  ENTRY_ELIMINATED: 'ENTRY_ELIMINATED',
} as const;
export type PredictionIssueKind = (typeof PredictionIssueKind)[keyof typeof PredictionIssueKind];

/**
 * Why an engine refused a selection. Each value is also the contract code of the error the
 * handler answers with, so the published codes do not change.
 */
export const SelectionRejectCode = {
  /** Any selection in a random-draw contest, whose picks only the draw deals (#601). */
  DEALT_BY_DRAW: 'DEALT_BY_DRAW',
  /** A budget selection of a participant with no price to spend against the cap (#93). */
  PRICE_MISSING: 'PRICE_MISSING',
  /** The roster is full and the selection displaces nothing. */
  ENTRY_COMPLETE: 'ENTRY_COMPLETE',
  /** A tiered selection of a participant with no tier. */
  TIER_MISSING: 'TIER_MISSING',
  /** A tiered selection of a participant whose tier label matches no configured tier. */
  TIER_NOT_FOUND: 'TIER_NOT_FOUND',
} as const;
export type SelectionRejectCode = (typeof SelectionRejectCode)[keyof typeof SelectionRejectCode];
