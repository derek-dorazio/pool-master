import { displayString } from '@poolmaster/contract/display-strings';
import { useAuth } from '@/features/auth/auth-context';
import { MY_ACCOUNT_PATH } from '@/features/account/user-routing';
import { actionOf, HelpTip, ListPage, type DataGridColumns } from '@/features/shared/ui';
import { listCustomerUsersOptions, type CustomerUserDto, type ListCustomerUsersResponse } from '@/lib/api';
import { customerUserActions } from './customer-user-actions';
import { CustomerUserDialog } from './customer-user-dialog';

const customerUsers = {
  ...listCustomerUsersOptions(),
  select: ({ users }: ListCustomerUsersResponse) => users,
};

/** The names of a user's leagues in the API's order, or that they have none. */
function leaguesOf({ leagues }: CustomerUserDto): string {
  return leagues.map(({ name }) => name).join(', ') || displayString('page.rootAdmin.customerUsersNoLeagues');
}

const COLUMNS: DataGridColumns<CustomerUserDto> = [
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.customerUsersName'),
    meta: { info: displayString('page.rootAdmin.customerUsersNameInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'email',
    header: displayString('page.rootAdmin.customerUsersEmail'),
    meta: { info: displayString('page.rootAdmin.customerUsersEmailInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'status',
    header: displayString('page.rootAdmin.customerUsersStatus'),
    meta: { info: displayString('page.rootAdmin.customerUsersStatusInfo'), type: { kind: 'status', enumName: 'UserStatus' } },
  },
  {
    accessorKey: 'isRootAdmin',
    header: displayString('page.rootAdmin.customerUsersRootAdmin'),
    meta: { info: displayString('page.rootAdmin.customerUsersRootAdminInfo'), type: { kind: 'boolean' } },
  },
  {
    id: 'leagues',
    accessorFn: leaguesOf,
    header: displayString('page.rootAdmin.customerUsersLeagues'),
    meta: { info: displayString('page.rootAdmin.customerUsersLeaguesInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'joinedAt',
    header: displayString('page.rootAdmin.customerUsersJoined'),
    meta: { info: displayString('page.rootAdmin.customerUsersJoinedInfo'), type: { kind: 'date', direction: 'past' } },
  },
  {
    accessorKey: 'lastSignInAt',
    header: displayString('page.rootAdmin.customerUsersLastSignIn'),
    meta: { info: displayString('page.rootAdmin.customerUsersLastSignInInfo'), type: { kind: 'datetime', direction: 'past' } },
  },
];

/**
 * Manage › Customers › Users: every user on the platform in one list. A row opens the form that
 * changes their name, named in the link (`buildManageUserPath`); its "⋯" holds what can be done to
 * the account. A root admin's own account is changed on My account. Desktop only.
 */
export function RootAdminCustomerUsersPage() {
  const viewer = useAuth().user;
  return (
    <ListPage
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.customerUsersNone')}
      failed={displayString('page.rootAdmin.customerUsersFailed')}
      header={{
        title: displayString('page.rootAdmin.customerUsersTitle'),
        titleAside: (
          <HelpTip label={displayString('page.rootAdmin.customerUsersHelpLabel')} testId="root-admin-customer-users-help">
            {displayString('page.rootAdmin.customerUsersHelp')}
          </HelpTip>
        ),
      }}
      loading={displayString('page.rootAdmin.customerUsersLoading')}
      read={customerUsers}
      row={{ dialog: (userId, close) => <CustomerUserDialog key={userId} onClose={close} userId={userId} /> }}
      rowActions={(user) => (user.id === viewer?.id
        ? [actionOf.goes({
            label: displayString('page.rootAdmin.customerUsersMyAccount'),
            to: MY_ACCOUNT_PATH,
            testId: `root-admin-customer-users-my-account-${user.id}`,
          })]
        : customerUserActions(user))}
      rowName={(user) => user.name}
      rowNoun="page.shared.gridRowUser"
      testId="root-admin-customer-users"
      urlKey="users"
    />
  );
}
