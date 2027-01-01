/**
 * Where a link about "your league" goes: straight there when the viewer has only one to choose,
 * else to the page where they choose. Only a shortcut between two addresses that are both open to
 * them. `leagues` is a list the API answers (the leagues the viewer runs, say): if which leagues
 * qualify ever depends on anything about a league, the API answers that list, never this.
 */
export function oneLeaguePath<TLeague>(leagues: readonly TLeague[], { one, otherwise }: { one: (league: TLeague) => string; otherwise: string }): string {
  return leagues.length === 1 ? one(leagues[0]) : otherwise;
}
