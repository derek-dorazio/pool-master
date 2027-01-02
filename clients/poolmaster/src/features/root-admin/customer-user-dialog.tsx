import { displayString } from '@poolmaster/contract/display-strings';
import { zUserProfileUpdateRequest } from '@poolmaster/contract/sdk/schemas';
import { useQuery } from '@tanstack/react-query';
import { FormDialog } from '@/features/shared/ui';
import { listCustomerUsersOptions, updateUserProfileMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { customerUserReads } from './use-customers-query';

const saveCustomerUserWrite = apiWrite(updateUserProfileMutation, {
  invalidates: () => customerUserReads(),
  refused: { fallback: displayString('page.rootAdmin.customerUserNotSaved') },
  log: { feature: 'root-admin-customer-users', action: 'customer-user.save' },
});

const customerUserSchema = zUserProfileUpdateRequest.pick({ firstName: true, lastName: true });

/**
 * Edits one user's name on Customers › Users. The list's own read answers every user with all this
 * form shows, so the form takes its user from there; a link to a user who is gone opens nothing.
 */
export function CustomerUserDialog({ onClose, userId }: { onClose: () => void; userId: string }) {
  const { data: user } = useQuery({
    ...listCustomerUsersOptions(),
    // The list beside the form has just read every one; opening a row does not read them all again.
    staleTime: Number.POSITIVE_INFINITY,
    select: ({ users }) => users.find(({ id }) => id === userId),
  });
  if (user === undefined) return null;
  return (
    <FormDialog
      fields={(field) => [
        field.text('firstName', { label: displayString('page.rootAdmin.customerUserFirstName') }),
        field.text('lastName', { label: displayString('page.rootAdmin.customerUserLastName') }),
      ]}
      onClose={onClose}
      open
      // The profile write takes the email too; the account's own is sent unchanged.
      request={(name) => ({ path: { userId: user.id }, body: { ...name, email: user.email } })}
      schema={customerUserSchema}
      testId="root-admin-customer-user"
      title={user.name}
      values={{ firstName: user.firstName, lastName: user.lastName }}
      write={saveCustomerUserWrite}
    />
  );
}
