import { ContestFormat } from '@poolmaster/contract';
import { eventNameLabel, slotLabel } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, ContestEntryStandingDetailDto } from '@/lib/api';
import { eventOfSlot, type ContestCoveredSlot } from './contest-events';

/** Where nothing is scored or placed yet. */
const NOTHING_YET = '—';

/** The entry's own place and total in the shown slot, and what the slot is called, in a contest of several weeks or events; null for one, whose they are the contest's. */
export function slotResultOf(contest: ContestDetailDto, slot: ContestCoveredSlot, { slotResult }: Pick<ContestEntryStandingDetailDto, 'slotResult'>): { slot: string; standing: string } | null {
  if (slotResult === null || contest.sportEvents.length < 2) return null;
  const event = eventOfSlot(contest, slot);
  const standing = [slotResult.displayPosition, slotResult.totalText].filter((part) => part !== null).join(' · ');
  return { slot: contest.contestFormat === ContestFormat.ROSTER && event ? eventNameLabel(event) : slotLabel(slot), standing: standing || NOTHING_YET };
}
