/**
 * The Findings page's whole-table read (#2825), declared on its route. It lives apart from
 * the route so the repository test of the read runs under the same declaration
 * (`indexCheck.readingWholeAs`) without building a route.
 */
import type { ReadsWhole } from '../../../core/reads-whole';

/** The Findings page reads every finding kept (#2825). */
export const FINDINGS_PAGE_READ_WHOLE: ReadsWhole = {
  table: 'provider_sync_findings',
  why: 'the Findings page loads every finding kept and filters in the browser, with no server paging or search (Derek, 2026-11-18; decisions log #3260); a resolved finding is deleted 90 days after it was resolved.',
};
