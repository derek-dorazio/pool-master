/** Which contests are still played, as a Prisma filter: read by the sync tick's reads of what is due. */
import type { Prisma } from '@prisma/client';
import { ACTIVE_LEAGUE_CONTEST_STATUSES } from '@poolmaster/shared/domain';

/** A contest open or live: one whose covered slots' starts still matter. */
export const ACTIVE_CONTEST: Prisma.ContestWhereInput = { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } };
