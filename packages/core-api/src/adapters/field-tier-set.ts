/** The team (FIELD) tier set, as every adapter that reads or writes one names it. */

import type { Prisma } from '@prisma/client';
import { TierSetKind } from '@poolmaster/shared/domain';

/**
 * A slot's team (FIELD) set (#2030): every tier and valuation write of the slot tier and
 * valuation repositories is of it, and every read but the tier and valuation reads that name a set kind. A player set is
 * written by `PrismaPlayerTierSetRepository` alone.
 */
export const FIELD_SET = { setKind: TierSetKind.FIELD } as const satisfies Prisma.SportEventSlotTierWhereInput & Prisma.SportEventSlotParticipantValuationWhereInput;
