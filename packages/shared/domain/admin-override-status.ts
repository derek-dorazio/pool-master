/**
 * The declared status moves of a root admin's override (rules/domain-model-conventions-rules.md
 * §17 *A fed value and an admin's override*). An OPEN correction becomes KEPT_OVER_FEED when a
 * root admin decides to keep it over the feed value they were shown, and goes back to OPEN when
 * the feed sends a different value again. Either standing status closes, and CLOSED is final: a
 * row is never reopened, every new entry by an admin is a new row. The override repository's
 * owner adapter in core-api is the one writer.
 */

import { AdminOverrideStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

export const ADMIN_OVERRIDE_STATUS_MOVES = {
  [AdminOverrideStatus.OPEN]: [AdminOverrideStatus.KEPT_OVER_FEED, AdminOverrideStatus.CLOSED],
  [AdminOverrideStatus.KEPT_OVER_FEED]: [AdminOverrideStatus.OPEN, AdminOverrideStatus.CLOSED],
  [AdminOverrideStatus.CLOSED]: [],
} as const satisfies StatusMoves<AdminOverrideStatus>;

/** A declared move of an override's status: into `To`, or any declared move. */
export type AdminOverrideStatusMove<To extends AdminOverrideStatus = AdminOverrideStatus> = To extends AdminOverrideStatus
  ? ([To] extends [AnyStatusMove<typeof ADMIN_OVERRIDE_STATUS_MOVES>['to']] ? StatusMove<typeof ADMIN_OVERRIDE_STATUS_MOVES, To> : never)
  : never;

/** The statuses in which an override stands: the feed's writer reads it, and the database keeps one per fact and subject. */
export const STANDING_ADMIN_OVERRIDE_STATUSES = [AdminOverrideStatus.OPEN, AdminOverrideStatus.KEPT_OVER_FEED] as const satisfies readonly AdminOverrideStatus[];
