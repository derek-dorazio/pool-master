import { displayString } from '@poolmaster/contract/display-strings';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { UserStatus } from '@poolmaster/contract';
import { deleteUser, disableUser, enableUser, type UserDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { useAuth } from '@/features/auth/auth-context';
import { authMeReads, setAuthSessionUser } from '@/features/auth/auth-session-cache';
import { Button, ConfirmDialog, HelpTip, SectionCard, SectionRow, SectionRows, useMutationActionWorkflow } from '@/features/shared/ui';
import { SELF_USER_ID } from '../user-routing';
import { accountActionError } from './my-account-helpers';

type AccountDialog = 'lifecycle' | 'delete' | null;

/** The SDK's own answer to inactivate or reactivate: no shape of our own to drift from it. */
type AccountStatusCall = () => ReturnType<typeof disableUser<true>> | ReturnType<typeof enableUser<true>>;

/** Inactivating or reactivating the account: the same call shape, session update and toast. */
function useAccountStatusAction(
  call: AccountStatusCall,
  successTitle: string,
  onClose: () => void,
) {
  const queryClient = useQueryClient();
  return useMutationActionWorkflow({
    action: async () => {
      const response = await call();
      return response.data.user;
    },
    onSuccess: (updatedUser) => {
      setAuthSessionUser(queryClient, updatedUser);
    },
    invalidateQueries: authMeReads(),
    onClose,
    successToast: { title: successTitle, tone: 'success' },
  });
}

/**
 * My account › Account, the danger section: hide the account from its leagues (inactivate) or
 * show it again (reactivate), and delete it, which stays locked until it is inactive. Each asks
 * to confirm. An inactive account can still sign in and change its details (access rule A9).
 */
export function MyAccountAccountSection({ user }: { user: UserDto }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<AccountDialog>(null);
  const [emailConfirmation, setEmailConfirmation] = useState('');
  // A member only leaves and comes back here; a suspended account never signs in to see it (#2415).
  const isInactive = user.status !== UserStatus.ACTIVE;

  const inactivateAction = useAccountStatusAction(
    () => disableUser({ path: { userId: SELF_USER_ID } }),
    displayString('page.account.accountAccountInactivated'),
    () => setDialog(null),
  );
  const reactivateAction = useAccountStatusAction(
    () => enableUser({ path: { userId: SELF_USER_ID } }),
    displayString('page.account.accountAccountReactivated'),
    () => setDialog(null),
  );

  const deleteAction = useMutationActionWorkflow({
    action: async (confirmationEmail: string) => {
      const response = await deleteUser({ path: { userId: SELF_USER_ID }, body: { email: confirmationEmail } });
      return response.data;
    },
    onSuccess: () => setEmailConfirmation(''),
    onClose: () => setDialog(null),
    successToast: { title: displayString('page.account.accountYourAccountWas'), tone: 'success' },
    // The account is gone, so its session is too: sign out and go home.
    navigate: () => auth.clearSession().then(() => navigate('/', { replace: true })),
  });

  const lifecycleAction = isInactive ? reactivateAction : inactivateAction;
  const closeLifecycle = () => {
    setDialog(null);
    inactivateAction.reset();
    reactivateAction.reset();
  };
  const closeDelete = () => {
    setDialog(null);
    setEmailConfirmation('');
    deleteAction.reset();
  };

  return (
    <>
      <SectionCard testId="my-account-account" title={displayString('page.account.accountAccount')} tone="danger">
        <SectionRows>
          <SectionRow
            layout="setting"
            aside={(
              <Button data-testid="my-account-lifecycle-open" onClick={() => setDialog('lifecycle')} size="sm" variant="secondary">
                {isInactive ? displayString('page.account.accountReactivate') : displayString('page.account.accountInactivate')}
              </Button>
            )}
            name={isInactive ? displayString('page.account.accountShowMeInLeagues') : displayString('page.account.accountHideMeFromLeagues')}
            testId="my-account-lifecycle"
          />
          <SectionRow
            layout="setting"
            aside={(
              <Button
                data-testid="my-account-delete-open"
                disabled={!isInactive || deleteAction.isPending}
                onClick={() => setDialog('delete')}
                size="sm"
                variant="danger"
              >
                {displayString('page.account.accountDelete')}
              </Button>
            )}
            name={(
              <>
                {displayString('page.account.accountDeleteAccount')}
                <HelpTip label={displayString('page.account.accountAboutDeletingYour')} testId="my-account-delete-help">
                  {displayString('page.account.accountYouCanDelete')}
                </HelpTip>
              </>
            )}
            testId="my-account-delete"
          />
        </SectionRows>
      </SectionCard>

      <ConfirmDialog
        confirmLabel={isInactive ? displayString('page.account.accountReactivateAccount') : displayString('page.account.accountInactivateAccount')}
        confirmTestId={isInactive ? 'my-account-reactivate' : 'my-account-inactivate'}
        description={isInactive
          ? displayString('page.account.accountYourAccountWill')
          : displayString('page.account.accountYouLlBe')}
        error={lifecycleAction.isError ? extractErrorMessage(lifecycleAction.error, { fallback: accountActionError() }) : null}
        isPending={lifecycleAction.isPending}
        onCancel={closeLifecycle}
        onConfirm={() => void lifecycleAction.run().catch(() => undefined)}
        onOpenChange={(open) => (open ? setDialog('lifecycle') : closeLifecycle())}
        open={dialog === 'lifecycle'}
        pendingLabel={isInactive ? displayString('page.account.accountReactivating') : displayString('page.account.accountInactivating')}
        testId="my-account-lifecycle-dialog"
        title={isInactive ? displayString('page.account.accountReactivateAccount') : displayString('page.account.accountInactivateAccount')}
      />

      <ConfirmDialog
        confirmLabel={displayString('page.account.accountDeleteAccount')}
        confirmTestId="my-account-delete-submit"
        confirmationInput={{
          expectedValue: user.email,
          helperText: displayString('page.account.accountEnterEmailToConfirm', { email: user.email }),
          label: displayString('page.account.accountEmailConfirmation'),
          onChange: setEmailConfirmation,
          testId: 'my-account-delete-confirmation',
          value: emailConfirmation,
        }}
        description={displayString('page.account.accountYourAccountAnd')}
        error={deleteAction.isError ? extractErrorMessage(deleteAction.error, { fallback: accountActionError() }) : null}
        isPending={deleteAction.isPending}
        onCancel={closeDelete}
        onConfirm={() => void deleteAction.run(user.email).catch(() => undefined)}
        onOpenChange={(open) => (open ? setDialog('delete') : closeDelete())}
        open={dialog === 'delete'}
        pendingLabel={displayString('page.account.accountDeleting')}
        testId="my-account-delete-dialog"
        title={displayString('page.account.accountDeleteAccount')}
        tone="danger"
      />
    </>
  );
}
