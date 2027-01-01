/**
 * Whether the picks of a contest setup can be previewed before the contest exists (#4378), and why
 * not: the one answer Create contest shows beside a setup, judged on what the preview itself reads
 * (`previewRosterPicks`, `previewGamePicks`), so it never offers a preview that comes back empty.
 */
import { ContestType, PickPreviewRefusal, type SportEventStatus } from '@poolmaster/contract';
import { picksByPrice, picksByTier } from './contest-rules';
import { isEventReleased } from './sport-event-status';
import { tieredRosterChoices } from './tiered-roster';

/** Why a contest type's picks are never previewed, whatever its event holds; null for one whose picks are. */
const NEVER_PREVIEWED_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: null,
  [ContestType.BUDGET_PICK]: null,
  [ContestType.RANDOM_DRAW]: PickPreviewRefusal.PICKS_DEALT,
  [ContestType.PICK_EM]: null,
  [ContestType.BRACKET]: null,
  [ContestType.SURVIVOR]: null,
  [ContestType.SQUARES]: PickPreviewRefusal.BOXES_CLAIMED,
  [ContestType.CLUTCH_CARD]: PickPreviewRefusal.NO_PREVIEW_YET,
} as const satisfies Readonly<Record<ContestType, PickPreviewRefusal | null>>;

/** What a preview reads of its event. */
export interface PickPreviewEvent {
  status: SportEventStatus;
  /** How many are in its field. */
  participantCount: number;
  /** The team set of the event's own tier-set slot, which a preview picks from since no contest covers a slot yet. */
  ownTeamSet: {
    /** How many each tier holds (`SportEventTierService.contestSets`). */
    tierSizes: readonly number[];
    isPriced: boolean;
  };
}

/** Whether a preview of this contest type's picks reads the event's own team set (`PickPreviewEvent.ownTeamSet`). */
export function previewsFromTeamSet(contestType: ContestType): boolean {
  return NEVER_PREVIEWED_BY_CONTEST_TYPE[contestType] === null && (picksByTier(contestType) || picksByPrice(contestType));
}

/**
 * Why the picks of a contest of this contest type cannot be previewed on the event, or null when
 * they can: what the type never previews first, then the event's release and field, then the tiers
 * or prices it picks from. A game type whose games or spreads are missing is previewed as they stand.
 * Don't use for: whether a contest can be created (`contestOpening`), which asks its covered slots.
 */
export function pickPreviewRefusal(contestType: ContestType, event: PickPreviewEvent): PickPreviewRefusal | null {
  const never = NEVER_PREVIEWED_BY_CONTEST_TYPE[contestType];
  if (never !== null) return never;
  if (!isEventReleased(event)) return PickPreviewRefusal.EVENT_NOT_RELEASED;
  if (event.participantCount === 0) return PickPreviewRefusal.FIELD_NOT_LOADED;
  if (picksByTier(contestType) && tieredRosterChoices(event.ownTeamSet.tierSizes).length === 0) return PickPreviewRefusal.PICKS_NOT_TIERED;
  if (picksByPrice(contestType) && !event.ownTeamSet.isPriced) return PickPreviewRefusal.FIELD_NOT_PRICED;
  return null;
}

/** The most trial picks one preview read takes: a budget roster's ceiling is well under it. */
export const PICK_PREVIEW_PICKS_MAX = 200;
