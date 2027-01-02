import type { EventPageDto, EventPageOfferDto } from '@/lib/api';

/** The offer the API names as heading a page (`primaryOfferId`), whose next slot dates it; none when it is between seasons. */
export function primaryOffer(page: EventPageDto): EventPageOfferDto | undefined {
  return page.offers.find((offer) => offer.id === page.primaryOfferId);
}

/**
 * Each page with its primary offer, in the order given. The upcoming list (#1202) already holds
 * only pages with one, soonest first; this pairs them so the offer is typed as present.
 */
export function withPrimaryOffer(pages: readonly EventPageDto[]): Array<{ page: EventPageDto; primary: EventPageOfferDto }> {
  return pages.flatMap((page) => {
    const primary = primaryOffer(page);
    return primary ? [{ page, primary }] : [];
  });
}
