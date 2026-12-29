/**
 * Whether a league still takes changes (#2692), read with one of its contests: the leagues owner's
 * one column a contest read joins (#3995), since every pick, entry and edit is refused by it.
 */
import type { Prisma } from '@prisma/client';

export const LEAGUE_STATUS_SELECT = { status: true } as const satisfies Prisma.LeagueSelect;
