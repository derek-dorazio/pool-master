import { formatDollars } from '@poolmaster/contract';
import type { ContestEntryParticipantDetailDto } from '@/lib/api';

/** The words for what a saved pick shows beside its name, as the API gives it: its tier in a tiered contest, its price in a budget one, else nothing. */
export function pickValue(pick: Pick<ContestEntryParticipantDetailDto, 'tierNumber' | 'price'>): string | null {
  if (pick.tierNumber !== null) return String(pick.tierNumber);
  if (pick.price !== null) return formatDollars(pick.price);
  return null;
}
