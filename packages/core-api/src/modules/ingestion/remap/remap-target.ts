/**
 * Whether syncs of a sport league may re-map onto a provider league (#2032, #3288): they read a
 * provider league now (`currentProviderLeagueId`), this is another one, and the league is already
 * mapped to this one (a new provider's mapping comes with the migration that adds it, or with a
 * first choice of it for a sync). The one rule the re-map's queue enforces and the provider league
 * list reports as `remapTarget`.
 */
export function isRemapTarget(input: { currentProviderLeagueId: string | null; providerLeagueId: string; mapped: boolean }): boolean {
  return input.currentProviderLeagueId !== null && input.mapped && input.providerLeagueId !== input.currentProviderLeagueId;
}
