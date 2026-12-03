import { enumLabel } from '@poolmaster/shared/display-strings';
import type { ProviderSeasonType } from '@poolmaster/shared/domain';

/**
 * A provider's season place in words (#2442): its season type, then the provider's own week or
 * round in it ("Postseason · 5"), or the season type alone where the provider names none.
 */
export function providerSeasonPlaceLabel(place: { seasonType: ProviderSeasonType; place: number | null }): string {
  const seasonType = enumLabel('ProviderSeasonType', place.seasonType);
  return place.place === null ? seasonType : `${seasonType} · ${String(place.place)}`;
}
