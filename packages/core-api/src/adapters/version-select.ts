/**
 * What each owner lets a contest's leaderboard key join (#3995, `findLeaderboardInputVersions`): the
 * version of its rows a board is computed from, and nothing else of them. The league's is
 * joined up from the contest's Season. The events' and the squads' stay joined on a measurement: the
 * key is asked before every board, cached or not, and for a contest of 18 slots in a league of 30
 * teams (300 warm reads, twice) one statement took 9.7 and 8.6 ms at the median, and asking the
 * three owners apart 11.6 and 9.9 ms with the squads asked beside the contest.
 * Don't use for: anything but that key; an event or a squad is asked of its owner by id.
 */
import type { Prisma } from '@prisma/client';

/** The sport catalog's: when the sport league last changed. */
export const SPORT_LEAGUE_VERSION_SELECT = { updatedAt: true } as const satisfies Prisma.SportLeagueSelect;

/** The events owner's: an event's versions of its results, its schedule and its field. */
export const EVENT_VERSIONS_SELECT = { id: true, resultsVersion: true, scheduleVersion: true, fieldVersion: true } as const satisfies Prisma.SportEventSelect;

/** The squads owner's: when the last changed of these squads changed. */
export const LATEST_SQUAD_VERSION = { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 } as const satisfies Prisma.League$squadsArgs;
