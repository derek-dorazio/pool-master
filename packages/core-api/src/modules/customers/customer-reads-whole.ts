/**
 * The Customers grids' whole-table reads (#2825), declared on their routes. They live apart from
 * the routes so the repository test of each read runs under the same declaration
 * (`indexCheck.readingWholeAs`) without building a route.
 */
import type { ReadsWhole } from '../../core/reads-whole';

/** The Customers › Leagues grid reads every league (#2825); its repository test runs under the same declaration. */
export const CUSTOMER_LEAGUES_READ_WHOLE: ReadsWhole = {
  table: 'leagues',
  why: 'the Customers grid loads every league and filters in the browser, with no server paging or search (Derek, 2026-11-18; decisions log #3260).',
};

/** The Customers › Users grid reads every user (#2825); its repository test runs under the same declaration. */
export const CUSTOMER_USERS_READ_WHOLE: ReadsWhole = {
  table: 'users',
  why: 'the Customers grid loads every user and filters in the browser, with no server paging or search (Derek, 2026-11-18; decisions log #3260).',
};
