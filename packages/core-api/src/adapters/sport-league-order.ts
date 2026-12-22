import type { Prisma } from '@prisma/client';

// The platform's sport league order, one key at a time, each written once: the sport's display
// order, then the league's own place within its sport (unplaced ones after), then name, then id.
// Literal constants, so the enum-order check reads them (scripts/check-enum-sorted-in-code.mjs).
const BY_SPORT = { sport: { displayOrder: 'asc' } } as const satisfies Prisma.SportLeagueOrderByWithRelationInput;
const BY_PLACE = { displayOrder: { sort: 'asc', nulls: 'last' } } as const satisfies Prisma.SportLeagueOrderByWithRelationInput;
const BY_NAME = { name: 'asc' } as const satisfies Prisma.SportLeagueOrderByWithRelationInput;
const BY_ID = { id: 'asc' } as const satisfies Prisma.SportLeagueOrderByWithRelationInput;

/**
 * The platform's sport league order, wherever sport leagues are listed together (#3140, #3222). The
 * one definition: the sport league list reads it, and every template read lists its templates'
 * leagues by it (`BY_SPORT_LEAGUE_ORDER`), so How to Play's format tile and its league sections
 * cannot disagree.
 */
export const SPORT_LEAGUE_ORDER = [BY_SPORT, BY_PLACE, BY_NAME, BY_ID];

/** The same order, for a read of rows that name their sport league: the same keys, in the same order. */
export const BY_SPORT_LEAGUE_ORDER = [{ sportLeague: BY_SPORT }, { sportLeague: BY_PLACE }, { sportLeague: BY_NAME }, { sportLeague: BY_ID }];
