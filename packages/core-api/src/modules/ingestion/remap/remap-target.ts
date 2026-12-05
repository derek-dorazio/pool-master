/**
 * Whether a sport league may re-map onto a provider league (#2032): it syncs from a provider league,
 * this is another one, and it is already mapped to this one (a new provider's mapping comes with
 * the migration that adds it). The one rule the re-map's queue enforces and the settings list
 * reports as `remapTarget`.
 */
export function isRemapTarget(input: { selectedProviderLeagueId: string | null; providerLeagueId: string; mapped: boolean }): boolean {
  return input.selectedProviderLeagueId !== null && input.mapped && input.providerLeagueId !== input.selectedProviderLeagueId;
}
