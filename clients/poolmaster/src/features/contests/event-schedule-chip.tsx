import { MatchStatus, type SportEventStatus } from '@poolmaster/contract';
import { EnumBadge } from '@/features/shared/ui';

/**
 * A game, week or round that is not going ahead as scheduled (#1768), the same on every board and
 * pick screen: Postponed or Cancelled, and nothing for any other status. A game takes its own
 * status (#1791), an event or week its event's, which is never postponed: a postponement is a
 * Game's (#2013).
 */
export function EventScheduleChip({ status, testId }: { status: SportEventStatus | MatchStatus; testId: string }) {
  if (status !== MatchStatus.POSTPONED && status !== MatchStatus.CANCELLED) return null;
  return <EnumBadge enum="MatchStatus" testId={testId} value={status} />;
}
