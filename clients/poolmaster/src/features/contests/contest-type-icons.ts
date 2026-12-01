import { CalendarCheck, Grid3x3, ListOrdered, Network, ShieldCheck, Shuffle, Star, Wallet, type LucideIcon } from 'lucide-react';
import { ContestType } from '@poolmaster/shared/domain';

/** Each way of picking's icon, wherever a contest type is shown: Create contest, the contest types pages. */
export const CONTEST_TYPE_ICONS: Record<ContestType, LucideIcon> = {
  [ContestType.TIERED]: ListOrdered,
  [ContestType.BUDGET_PICK]: Wallet,
  [ContestType.RANDOM_DRAW]: Shuffle,
  [ContestType.PICK_EM]: CalendarCheck,
  [ContestType.BRACKET]: Network,
  [ContestType.SURVIVOR]: ShieldCheck,
  [ContestType.SQUARES]: Grid3x3,
  [ContestType.CLUTCH_CARD]: Star,
};
