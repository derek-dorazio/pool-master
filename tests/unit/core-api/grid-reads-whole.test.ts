/**
 * The root admin grids' whole-read declarations (#2825), which their routes and their repository
 * tests import: each one must let the app start on the root-admin GET it is declared on.
 */
import { readsWholeRefusal } from '../../../packages/core-api/src/core/reads-whole';
import { CUSTOMER_LEAGUES_READ_WHOLE, CUSTOMER_USERS_READ_WHOLE } from '../../../packages/core-api/src/modules/customers/customer-reads-whole';
import { FINDINGS_PAGE_READ_WHOLE, SYNC_FINDINGS_READ_WHOLE } from '../../../packages/core-api/src/modules/ingestion/findings/findings-reads-whole';

describe('the root admin grids\' whole-read declarations', () => {
  it.each([
    ['Customers › Leagues', CUSTOMER_LEAGUES_READ_WHOLE, 'leagues'],
    ['Customers › Users', CUSTOMER_USERS_READ_WHOLE, 'users'],
    ['the sync findings list', SYNC_FINDINGS_READ_WHOLE, 'provider_sync_findings'],
    ['the Findings page', FINDINGS_PAGE_READ_WHOLE, 'provider_sync_findings'],
  ])('%s declares a model table and a reason citing the decision, so the app starts on its root-admin GET', (label, declaration, table) => {
    expect(declaration.table).toBe(table);
    expect(declaration.why).toContain('decisions log #3260');
    expect(readsWholeRefusal(declaration, { label, methods: ['GET'], rootAdminOnly: true })).toBeNull();
  });
});
