import { displayString } from '@poolmaster/contract/display-strings';
import type { ExpansionPrice } from '@/lib/api';
import { formatMoneyCents, formatNumber } from '@/features/shared/ui';

/** One plan's expansion price list in a line: "50 entries $10 · 1,000 entries $30", or "None". */
export function describeExpansionPrices(prices: readonly ExpansionPrice[], locale: string): string {
  return prices.length > 0
    ? prices.map((band) => displayString('page.billing.billingFormatBand', { count: band.entriesPerContest, n: formatNumber(band.entriesPerContest, locale), price: formatMoneyCents(band.priceCents, locale) })).join(' · ')
    : displayString('page.billing.billingFormatNone');
}
