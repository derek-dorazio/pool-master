/**
 * The billing pieces: a payment history reads the same on a league's Plan page and on My account. A page
 * imports them from here, and `no-page-styling.test.tsx` holds that none takes a class or a style.
 */
export { LeaguePaymentsSection, MyPaymentsSection } from './payment-history-sections';
