import { DataGrid, QueryState, SectionCard } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { CustomerUserDialog } from './customer-user-dialog';
import { customerUserColumns } from './customer-user-columns';
import { CustomersPageTabs } from './customers-page-tabs';
import { CUSTOMER_USER_PARAM } from './manage-navigation';
import { useCustomerUsersQuery } from './use-customers-query';
import { useDialogSearchParam } from './use-dialog-search-param';
import { ManagePageHeader } from './manage-page-header';

/**
 * /manage/customers/users (#1883): every user on the platform in one grid, filtered from its
 * headers. A row's dialog is named in the address (?user=), so a link from elsewhere in Manage
 * opens it. Root admin, desktop only.
 */
export function RootAdminCustomerUsersPage() {
  const usersQuery = useCustomerUsersQuery();
  const [openId, setOpenId] = useDialogSearchParam(CUSTOMER_USER_PARAM);
  // poolmaster-allow-list-lookup: the dialog's user, found in the rows the grid already holds
  const openUser = openId === null ? undefined : usersQuery.data?.find((user) => user.id === openId);

  return (
    <section className="space-y-6" data-testid="root-admin-customer-users-page">
      <ManagePageHeader
        help="Every user account and every customer league. A row's dialog shows its facts and what can be done to it, such as resetting a user's password."
        helpLabel="About customers"
        tabs={<CustomersPageTabs active="users" />}
        testId="root-admin-customers-header"
        title="Customers"
      />
      <SectionCard padded testId="root-admin-customer-users" title="Users">
        <QueryState
          error={extractErrorMessage(usersQuery.error, { fallback: 'We could not load the users right now.' })}
          loading="Loading users..."
          query={usersQuery}
          testId="root-admin-customer-users-state"
        >
          {(users) => (
            <DataGrid
              columns={customerUserColumns}
              data={users}
              emptyMessage="No users."
              rowNoun="page.shared.gridRowUser"
              filterTestIdPrefix="root-admin-customer-users-filter"
              getRowId={(user) => user.id}
              openRowDialog={(user) => setOpenId(user.id)}
              rowTestId={(user) => `root-admin-customer-user-${user.id}`}
              tableTestId="root-admin-customer-users-table"
              urlKey="users"
            />
          )}
        </QueryState>
      </SectionCard>
      {openUser ? <CustomerUserDialog key={openUser.id} onClose={() => setOpenId(null)} user={openUser} /> : null}
    </section>
  );
}
