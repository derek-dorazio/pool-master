/**
 * What the suite's rows play (test code, #3864): the setups each row file creates contests from,
 * each by its sport league's URL segment and its template key, and the setups no row can play yet.
 * The harness holds each row to its list as it plays (`declared-setups.ts`): a contest made from a
 * setup its file does not list fails there, and a listed setup the file never made fails after it.
 * `coverage.season.ts` reads this list, and nothing else, for what the suite plays. A row's change
 * to what it plays changes this list in the same PR.
 */
/** A setup a row plays: its sport league's URL segment and the template key. */
export interface PlayedSetup {
  league: string;
  templateKey: string;
}

export const ROWS: Readonly<Record<string, readonly PlayedSetup[]>> = {};

/** A setup on offer that no row can play yet, held by an open ticket outside the suite. */
export interface PendingSetup extends PlayedSetup {
  /** The number of the open GitHub issue that blocks it: once that issue closes, the guard fails until a row plays it or the entry comes off. */
  ticket: number;
}

/**
 * The setups whose situation or variant no row plays yet, each blocked by an open ticket: the only
 * exceptions the coverage guard allows, and only while the ticket is open. The guard fails on an
 * entry here whose ticket is closed (or is not an issue), that a row now plays, that is no longer
 * offered, or whose situation and variant a played setup already stands for, so the list only
 * shrinks.
 */
export const PENDING: readonly PendingSetup[] = [
  // College football's regular-season weeks (#2165): weekly pick'em, ranked, and survivor.
  ...['ncaamf-pick-em-straight-up', 'ncaamf-pick-em-confidence', 'ncaamf-survivor'].map((templateKey) => ({ league: 'ncaamf', templateKey, ticket: 2165 })),
  // The World Cup's whole-tournament tiered and budget contests come with their Season-team
  // valuation (#3075); its Clutch Card with a soccer roster read and box scores (#3878).
  ...['world-cup-tiered-pick-4', 'world-cup-budget-pick-4'].map((templateKey) => ({ league: 'world-cup', templateKey, ticket: 3075 })),
  ...['world-cup-clutch-card-final', 'world-cup-clutch-card-semifinals'].map((templateKey) => ({ league: 'world-cup', templateKey, ticket: 3878 })),
];
