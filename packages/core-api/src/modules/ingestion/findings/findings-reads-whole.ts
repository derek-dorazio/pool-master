/**
 * The Findings grids' whole-table reads (#2825), declared on their routes. They live apart from
 * the routes so the repository test of each read runs under the same declaration
 * (`indexCheck.readingWholeAs`) without building a route.
 */
import type { ReadsWhole } from '../../../core/reads-whole';

/** The sync findings list reads every finding kept (#2825). */
export const SYNC_FINDINGS_READ_WHOLE: ReadsWhole = {
  table: 'provider_sync_findings',
  why: 'the Findings grid loads every finding kept and filters in the browser, with no server paging or search (Derek, 2026-11-18; decisions log #3260); a resolved finding is deleted 90 days after it was resolved.',
};

/** The Findings page reads every finding kept (#2825). */
export const FINDINGS_PAGE_READ_WHOLE: ReadsWhole = {
  table: 'provider_sync_findings',
  why: 'the Findings page loads every finding kept and filters in the browser, with no server paging or search (Derek, 2026-11-18; decisions log #3260); a resolved finding is deleted 90 days after it was resolved.',
};
