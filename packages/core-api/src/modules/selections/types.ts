/**
 * The selection module's internal vocabulary (#324) — what `SelectionService` reads, computes and
 * returns, in domain terms. These are not DTOs: `mappers/selections.mapper.ts` projects the view
 * below onto the published `SelectionStateResponse` shape.
 */

import type {
  ContestWithDraw,
  RosterContestType,
  ContestPickSetup,
  ContestTiebreaker,
  ContestEntry,
  ContestEntryStatus,
  SelectionStatus,
  ContestType,
  SquadMembership,
  SportEventParticipantStatus,
} from '@poolmaster/shared/domain';
import type { RosterPickPool, SportEventWithMatchFormats } from '@poolmaster/shared/db';
import type { ParticipantValuationView } from '../events/sport-event-tier-service';
import type { EventTiming } from '../contests/entry-window';

/**
 * A tier as the selection room uses it: the event owns tiers now (plans/124 §4.6/§4.6b), and
 * `buildSelectionTiers` is the one place a resolved `SportEventTierGroup[]` becomes this shape.
 */
export interface SelectionTierConfig {
  tierId: string;
  tierNumber: number;
  picksFromTier: number;
  participantIds: string[];
}

/** One selectable field row, with its effective tier and price already resolved. */
export interface SelectionParticipant {
  sportEventParticipantId: string;
  participantId: string;
  participantName: string;
  status: SportEventParticipantStatus;
  price?: number;
  ranking?: number;
  /** The bracket seed (#701): 1 is the best; null where the event seeds nobody. */
  seedNumber: number | null;
  /** The participant's tier at the event, by number; null while untiered (#2047). */
  tierNumber?: number | null;
  orderIndex?: number;
  isAvailable: boolean;
}

/**
 * A field row as a pick change checks it (#3973): what the engines' tier check, the budget cap and
 * the cheapest open fill read, and no name, ranking or seed. A `SelectionParticipant` is one.
 */
export type PickSheetParticipant = Pick<SelectionParticipant, 'sportEventParticipantId' | 'participantId' | 'status' | 'price' | 'tierNumber' | 'isAvailable'>;

/** One field row's effective tier and price, keyed by `sportEventParticipantId`. */
export interface ParticipantValuation {
  tierNumber: number | null;
  tierOrderIndex: number | null;
  price: number | null;
}

/**
 * Everything one selection-room operation reads about a contest, assembled once per request.
 * `tiers` is resolved here so every group-by-tier call site reads it rather than re-deriving
 * it (plans/124 §4.6b).
 */
export interface SelectionContext {
  contest: ContestWithDraw;
  /** The contest's type: the room serves roster contests only (#716). */
  contestType: RosterContestType;
  /** Which table holds its entries' picks (`rosterPickPoolOf`, #3075): read once, with the contest. */
  pool: RosterPickPool;
  /**
   * The contest event the operation is about (#713): its field, tiers and prices are the ones
   * below, and only its picks count. A contest of one event always has that one.
   */
  sportEvent: SportEventWithMatchFormats;
  /** The covered slot whose entry rows hold each entry's status and tiebreaker (`entryOnlySlotOf`, #2016). */
  entrySlotId: string;
  configuration: ContestPickSetup | null;
  /**
   * The contest's salary cap (#2050): the pricing of the slot whose set it picks from, its first
   * covered slot holding one, read with that set. Null when the slot is not priced; only a budget
   * contest reads it.
   */
  salaryCap: number | null;
  /** The contest's entries with their slot rows: the room shows no team. */
  entries: ContestEntry[];
  squadMemberships: SquadMembership[];
  /** The event's effective tiers and prices per field row, as the entry receipt lists them. */
  valuations: ParticipantValuationView[];
  selectionParticipants: SelectionParticipant[];
  tiers: SelectionTierConfig[];
  /**
   * The contest's window on the event (`contestEventWindow`, #2615): the timing of the slots it
   * covers there, which every pick check below reads instead of the event's own start.
   */
  pickWindow: EventTiming;
  /**
   * Whether the event takes pick changes now: the contest is OPEN (or ACTIVE, with this event
   * still to start) and its window on the event has not reached its start time. The start time
   * counts even while the contest still says OPEN, because the status follows the slot's own move
   * to IN_PROGRESS, which can lag the start or, with auto-lifecycle off, not come at all.
   */
  acceptsPicks: boolean;
  /** Whether the event's picks are visible to the whole league (contests/entry-window). */
  picksRevealed: boolean;
}

/** A pick as the selection room reads it: the row, plus the canonical participant it points at. */
export interface ResolvedPick {
  id: string;
  entryId: string;
  sportEventParticipantId: string;
  participantId: string;
  participantName: string | null;
  lineupSlot?: number;
  pickSequence?: number;
  isAutoPicked: boolean;
  pickedAt: Date;
}

/** An entry in the room, with the user who owns it, how many picks it holds in the event, and its status there. */
export interface SelectionEntry {
  id: string;
  userId: string;
  name: string;
  pickCount: number;
  status: ContestEntryStatus;
}

/** One pick as the room's history shows it, with its round placement resolved. */
export interface PickHistoryRow {
  pickNumber: number;
  round: number;
  pickInRound: number;
  entryId: string;
  entryName: string;
  sportEventParticipantId: string;
  participantName: string;
  price?: number;
  tierId?: string;
  tierName?: string;
  isAutoPicked: boolean;
  pickedAt: Date;
}

/** A tier with its selectable participants, and which of them the viewed entry holds. */
export interface SelectionGroup {
  groupId: string;
  groupName: string;
  groupNumber: number;
  picksFromGroup: number;
  participants: Array<SelectionParticipant & { isSelected: boolean }>;
}

/**
 * The outcome of a selection-room operation: the whole room as the caller should now see it.
 * Both operations return this — reading the room, and submitting into it — which is why the
 * submission response and the state response have always been the same shape.
 */
export interface SelectionView {
  contest: ContestWithDraw;
  /** The contest's type: the room serves roster contests only (#716). */
  contestType: RosterContestType;
  /** The event the room shows (#713). */
  sportEventId: string;
  /** Whether the event's picks can still change. */
  acceptsPicks: boolean;
  /** Whether a random draw can run now, by the rule the draw route enforces (#2854); false for other contest types. */
  drawOpen: boolean;
  rosterSize: number;
  status: SelectionStatus;
  entries: SelectionEntry[];
  picks: PickHistoryRow[];
  selectionGroups: SelectionGroup[];
  myEntryId: string | null;
  selectedEntryId: string | null;
  /** Whether the entry asked for is one the viewer may not see yet, so the room answers their own instead (#3133). */
  askedEntryHidden: boolean;
  selectedEntryName: string | null;
  tiebreakerValue: number | null;
  /** The contest's tiebreaker (#368); null when it has none. */
  tiebreaker: ContestTiebreaker | null;
  isComplete: boolean;
  /** The viewed entry's lineup as its engine summarises it; null without an entry or a summary. */
  lineupSummary: LineupSummary | null;
}

/**
 * A roster setup's pick screen before its contest is saved (#1612): the field as the rules group
 * it, with the commissioner's trial picks marked. No contest, entry or pick stands behind it.
 */
export interface LineupPreview {
  sportEventId: string;
  contestType: typeof ContestType.TIERED | typeof ContestType.BUDGET_PICK;
  rosterSize: number;
  selectionGroups: SelectionGroup[];
  /** How many trial picks there are; each is in the event's field. */
  pickCount: number;
  /** Whether the trial picks make a lineup an entry could submit. */
  isComplete: boolean;
  /** A budget setup's spend of the trial picks; null in a tiered setup. */
  lineupSummary: LineupSummary | null;
}

/**
 * Why a lineup cannot be submitted yet (#481): how many picks it holds against the roster, and
 * which tiers are short of their picks (empty for a budget-pick roster, which has no tiers).
 * What `ENTRY_LINEUP_INCOMPLETE` reports.
 */
export interface LineupShortfall {
  pickCount: number;
  rosterSize: number;
  shortTierNames: string[];
}

/** The kinds of thing that stop a lineup being submitted. */
export const LineupIssueKind = {
  /** The lineup does not hold exactly the roster's picks, or the roster has no places. */
  ROSTER_SHORT: 'ROSTER_SHORT',
  /** Tiers still owed picks (tiered). */
  TIER_SHORT: 'TIER_SHORT',
  /** The picks cost more than the salary cap (budget, #93). */
  OVER_BUDGET: 'OVER_BUDGET',
} as const;
export type LineupIssueKind = (typeof LineupIssueKind)[keyof typeof LineupIssueKind];

/** One thing that stops a lineup being submitted. Money is in dollars, summed in cents. */
export type LineupIssue =
  | { kind: typeof LineupIssueKind.ROSTER_SHORT; pickCount: number; rosterSize: number }
  | { kind: typeof LineupIssueKind.TIER_SHORT; tierNames: string[] }
  | { kind: typeof LineupIssueKind.OVER_BUDGET; spent: number; salaryCap: number };

/** A group of the field as an engine lists it, before the room marks the viewed entry's picks. */
export interface FieldGroup {
  groupId: string;
  groupName: string;
  groupNumber: number;
  picksFromGroup: number;
  participants: SelectionParticipant[];
}

/**
 * The viewed budget lineup's spend (#93), in dollars summed in cents. `cheapestFill` is what
 * the cheapest available golfers not on the entry would cost to fill its open places, null
 * when the field cannot fill them; the page warns with it and never blocks a pick.
 */
export interface BudgetLineupSummary {
  contestType: typeof ContestType.BUDGET_PICK;
  salaryCap: number;
  spent: number;
  remaining: number;
  isOverBudget: boolean;
  openSlots: number;
  cheapestFill: number | null;
}

/** What the room says about the viewed lineup beyond its picks, one shape per contest type. */
export type LineupSummary = BudgetLineupSummary;

/**
 * What one pick change left on the entry (#1259): only what changed, for the room to merge into
 * what it already shows. `picks` are the entry's own picks in the event, every one of them, so a
 * swap the room guessed differently is put right; `entryStatus` is the entry's status in the
 * event, as a change can send a submitted lineup back to draft, and `returnedToDraft` says
 * whether this change did; `lineupSummary` is the viewed
 * lineup's budget summary, whose cheapest fill only the server can work out.
 */
export interface SelectionPickResult {
  contestId: string;
  entryId: string;
  sportEventId: string;
  entryStatus: ContestEntryStatus;
  /** This change sent the entry's submitted lineup back to DRAFT: it could no longer be submitted with it. */
  returnedToDraft: boolean;
  picks: PickHistoryRow[];
  lineupSummary: LineupSummary | null;
}
