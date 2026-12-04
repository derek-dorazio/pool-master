import type { ContestExpansionOffer, ExpansionPrice } from '@poolmaster/shared/dto';

/**
 * The bands a contest can be expanded to (plans/payments.md §4): those on its plan's price list
 * above its cap now, smallest first. A step up costs the band's price less what was paid for the
 * contest's expansions so far (#2412): an expansion given free earns no credit, and a price change
 * never moves the credit. A step never costs less than nothing.
 */
export function contestExpansionOffers(
  prices: readonly ExpansionPrice[],
  entriesPerContest: number | null,
  paidCents: number,
): ContestExpansionOffer[] {
  if (entriesPerContest === null) return [];
  return prices
    .filter((band) => band.entriesPerContest > entriesPerContest)
    .map((band) => ({ entriesPerContest: band.entriesPerContest, priceCents: Math.max(0, band.priceCents - paidCents) }));
}
