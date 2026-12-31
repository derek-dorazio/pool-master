import { SlotKind } from '@poolmaster/contract';
import { placeByLayout, tierCountOf, type TierLayout } from './tier-profiles';

/**
 * The fewest teams a tier of a team playoff's tiered contest holds when its field is full (#4367),
 * for every sport and league alike: with fewer, too many entries share the same picks.
 */
export const PLAYOFF_TIER_TEAMS_MIN = 4;

/** One seat of a postseason's published bracket, as counting its field needs it. */
export interface PlayoffFieldSeat {
  slotKind: SlotKind;
  /** Null on a seat with no seed line, and on one whose group each Season sets with its team. */
  seedGroupId: string | null;
  seed: number | null;
}

/** A tier that would hold too few teams, and how many it would hold. */
export interface ThinPlayoffTier {
  tierNumber: number;
  teamCount: number;
}

/**
 * The seed of each team in a postseason's full field, null for an unseeded one. A seed of a group is
 * one team however many seats name it (a play-in's winner keeps its seat in the next round). A seat
 * whose group the Season sets is a team of its own, and so is an unseeded main-round seat; an
 * unseeded PLAY_IN seat is not counted, since its match's winner fills a seat that is.
 */
function fullFieldSeeds(seats: readonly PlayoffFieldSeat[]): Array<number | null> {
  const seedsOfGroup = new Map<string, Set<number>>();
  const others: Array<number | null> = [];
  for (const { slotKind, seedGroupId, seed } of seats) {
    if (seedGroupId !== null && seed !== null) seedsOfGroup.set(seedGroupId, (seedsOfGroup.get(seedGroupId) ?? new Set()).add(seed));
    else if (seed !== null || slotKind !== SlotKind.PLAY_IN) others.push(seed);
  }
  return [...[...seedsOfGroup.values()].flatMap((seeds) => [...seeds]), ...others];
}

/**
 * The first tier a layout leaves with fewer than `PLAYOFF_TIER_TEAMS_MIN` teams when every seat of
 * the postseason's field is filled, or null when every tier holds enough. Placed by the one rule an
 * event's field is (`placeByLayout`). Null too for a competition with no seats, whose field nothing
 * states ahead of its draw.
 */
export function findThinPlayoffTier(layout: TierLayout, seats: readonly PlayoffFieldSeat[]): ThinPlayoffTier | null {
  if (seats.length === 0) return null;
  const tierCount = tierCountOf(layout);
  const { tierIndexes } = placeByLayout(layout, tierCount, fullFieldSeeds(seats));
  const tiers = Array.from({ length: tierCount }, (_, tier) => ({ tierNumber: tier + 1, teamCount: tierIndexes.filter((index) => index === tier).length }));
  return tiers.find(({ teamCount }) => teamCount < PLAYOFF_TIER_TEAMS_MIN) ?? null;
}
