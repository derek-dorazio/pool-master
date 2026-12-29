/**
 * What each owner lets a contest's leaderboard key join (#3995, `findLeaderboardInputVersions`): the
 * version of its rows a board is computed from, and nothing else of them. The key is asked before
 * every board, cached or not, so it stays one statement: asked of each owner apart it would cost
 * three more database calls on every board, and a cup's projection already sits on the limit.
 */
import type { Prisma } from '@prisma/client';

/** The sport catalog's: when the sport league last changed. */
export const SPORT_LEAGUE_VERSION_SELECT = { updatedAt: true } as const satisfies Prisma.SportLeagueSelect;

/** The events owner's: an event's versions of its results, its schedule and its field. */
export const EVENT_VERSIONS_SELECT = { id: true, resultsVersion: true, scheduleVersion: true, fieldVersion: true } as const satisfies Prisma.SportEventSelect;

/** The squads owner's: when the last changed of these squads changed. */
export const LATEST_SQUAD_VERSION = { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 } as const satisfies Prisma.League$squadsArgs;
