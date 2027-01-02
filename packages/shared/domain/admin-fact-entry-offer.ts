/**
 * Whether a root admin may enter a fact at all, and what the entry needs (#3894): read before any
 * value is typed, worked out by the same rule the entry's write applies, so a screen offers an
 * entry exactly where the write takes one. It is not an action on a standing override (those are
 * the override's own offers, #3346): it says whether an entry can be made and with what. The
 * refusals one value decides (the value the fact already holds, the one Remove restores) are the
 * write's alone and are not predicted here.
 */

/** Why a root admin's entry of a fact is refused before any value, the code the entry's write refuses with. */
export const ADMIN_FACT_ENTRY_REFUSALS = [
  'CHAMPIONSHIP_YEAR_CLOSED',
  'FIELD_ROW_VALUE_FROM_FEED',
  'SPORT_EVENT_SEEDS_FROM_SEATS',
  'SPORT_EVENT_SEEDS_LOCKED',
  'EVENT_NAME_SET_BY_COMPETITION',
  'EVENT_NAME_SET_BY_SLOT_DEFINITION',
] as const;
export type AdminFactEntryRefusalCode = (typeof ADMIN_FACT_ENTRY_REFUSALS)[number];

/** Why a root admin's entry of a Game's or a side's result is refused before any value (#3284): the code its write refuses with. */
export const ADMIN_RESULT_ENTRY_REFUSALS = [
  'CHAMPIONSHIP_YEAR_CLOSED',
  'SPORT_EVENT_NOT_RELEASED',
  'SPORT_EVENT_TAKES_NO_SCORES',
  'SPORT_EVENT_NOT_BRACKET',
  'GAME_KICKOFF_FED',
  'GAME_STATUS_INVALID',
  'MATCH_ALREADY_PLAYED',
  'MATCH_IN_BRACKET',
  'MATCH_CANCELLED',
  'MATCH_SIDES_NOT_SET',
  'GAME_NOT_UNDER_WAY',
  'MATCH_PERIOD_INVALID',
  'MATCH_RESULT_INVALID',
  'ADMIN_OVERRIDE_SAME_AS_FEED',
] as const;
export type AdminResultEntryRefusalCode = (typeof ADMIN_RESULT_ENTRY_REFUSALS)[number];

/** What a root admin's entry of one fact may do. */
export interface AdminFactEntryOffer {
  /** Why no entry can be made, the code the write refuses with; null when it can be. */
  refusal: AdminFactEntryRefusalCode | null;
  /** Whether the entry must carry a note saying why (422 ADMIN_OVERRIDE_NOTE_REQUIRED without one). */
  noteRequired: boolean;
  /** Whether an entry may clear the value; where not, the write answers 422 ADMIN_OVERRIDE_REMOVE_TO_CLEAR. */
  clearable: boolean;
}

/**
 * What a root admin's entry of one of a field row's number columns may do. It carries no note
 * answer: the row's save takes one note for every value it writes (price and tier included), so
 * whether it needs one is the row read's single answer beside these.
 */
export type FieldRowEntryOffer = Omit<AdminFactEntryOffer, 'noteRequired'>;

/** A field row's entries by hand, by its number columns: its ranking, seed and odds. */
export interface FieldRowEntryOffers {
  ranking: FieldRowEntryOffer;
  seedNumber: FieldRowEntryOffer;
  oddsToWin: FieldRowEntryOffer;
}

/** An event's own facts' entries by hand: its name, venue and location. */
export interface EventFactEntryOffers {
  name: AdminFactEntryOffer;
  venue: AdminFactEntryOffer;
  location: AdminFactEntryOffer;
}
