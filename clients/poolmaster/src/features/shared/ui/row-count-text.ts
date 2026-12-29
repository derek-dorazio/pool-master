import { displayString, type DisplayStringKey } from '@poolmaster/contract/display-strings';
import { formatNumber } from './format';

/** What one row of a list is called in its row count: a counted noun, "entry" and "entries". */
export type RowNoun = Extract<DisplayStringKey, `page.shared.gridRow${string}`>;

/** How many rows a list holds, "12 entries", or how many of them are shown, "5 of 12 entries". */
export function rowCountText({ locale, noun, shown, total }: { locale: string; noun: RowNoun; shown: number; total: number }): string {
  const n = formatNumber(total, locale);
  const rows = displayString(noun, { count: total }, locale);
  return shown === total
    ? displayString('page.shared.gridCountAll', { n, rows }, locale)
    : displayString('page.shared.gridCountShown', { shown: formatNumber(shown, locale), n, rows }, locale);
}
