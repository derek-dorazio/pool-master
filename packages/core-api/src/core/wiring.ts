import { systemClock } from './clock';
import { LeagueMembershipCache, readLeagueMembershipCacheTtlMs } from './league-membership-cache';

/** This task's cache, which every league membership repository reads through unless given another. */
export const leagueMembershipCache = new LeagueMembershipCache(readLeagueMembershipCacheTtlMs(process.env), systemClock);
