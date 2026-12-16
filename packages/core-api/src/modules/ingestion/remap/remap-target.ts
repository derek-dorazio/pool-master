/**
 * Whether syncs of a sport league may re-map onto a provider league (#2032, #3288): they read a
 * provider league now (`currentProviderLeagueId`), and this is another one. A league not mapped to
 * it yet is mapped by the re-map itself (#3288). The one rule the re-map's queue enforces and the
 * provider league list reports as `remapTarget`.
 */
export function isRemapTarget(input: { currentProviderLeagueId: string | null; providerLeagueId: string }): boolean {
  return input.currentProviderLeagueId !== null && input.providerLeagueId !== input.currentProviderLeagueId;
}
