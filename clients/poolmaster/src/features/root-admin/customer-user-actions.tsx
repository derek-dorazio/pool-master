import { useState, type ReactNode } from 'react';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { PasswordResetLinkOutcome, UserStatus } from '@poolmaster/shared/domain';
import { deleteUser, resetUserPassword, setUserStatus, type CustomerUserDto } from '@/lib/api';
import { MY_ACCOUNT_PATH } from '@/features/account/user-routing';
import { Button, ConfirmDialog, HelpTip, Input, LinkButton, Select, showToast, Text, type DetailAction } from '@/features/shared/ui';
import { ApiError, extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { customerUserName } from './customer-user-facts';

type ConfirmKind = 'reset-password' | 'status' | 'delete';

const TEST_ID = 'root-admin-customer-user-dialog';

/** A refusal as a root admin reads it: the API's code, for support, then its words. */
function adminError(error: Error | null, fallback: string): string {
  const message = extractErrorMessage(error, { fallback });
  return error instanceof ApiError && error.code !== undefined ? `${error.code}: ${message}` : message;
}

/** The typed email unlocks Delete compared without case or surrounding spaces. */
export function deleteConfirmationMatches(typed: string, email: string): boolean {
  return typed.trim().toLowerCase() === email.toLowerCase();
}

/** What setting each status does to the account, as the confirm dialog says it (#2415). */
function statusChangeDescription(status: UserStatus): string {
  switch (status) {
    case UserStatus.ACTIVE:
      return 'Restores normal sign-in and the account\'s place in its leagues.';
    case UserStatus.INACTIVE:
      return 'Signs the person out everywhere and hides the account from its leagues. They can sign in and come back on their own.';
    case UserStatus.SUSPENDED:
      return 'Signs the person out everywhere and locks them out: sign-in is refused until a root admin sets the account back.';
  }
}

/**
 * The user dialog's Actions (#1883): Reset password, Status, and Delete, each behind its own
 * confirm dialog. Status picks Active, Inactive or Suspended (#2415). Delete is enabled only on an
 * account that is not active and asks for the account's email. A root admin's own row has none of
 * these; it links to My account instead.
 */
export function useCustomerUserActions({
  isSelf,
  onDeleted,
  user,
}: {
  isSelf: boolean;
  onDeleted: () => void;
  user: CustomerUserDto;
}): { actions: DetailAction[]; dialogs: ReactNode } {
  const [confirming, setConfirming] = useState<ConfirmKind | null>(null);
  const [typedEmail, setTypedEmail] = useState('');
  // Why the reset link did not go, shown in its confirm dialog (#849).
  const [linkNotSent, setLinkNotSent] = useState<PasswordResetLinkOutcome | null>(null);
  const name = customerUserName(user);
  const [nextStatus, setNextStatus] = useState<UserStatus>(user.status);
  const isActive = user.status === UserStatus.ACTIVE;
  const invalidates = [QueryKeys.rootAdmin.users, QueryKeys.users.detail(user.id)];

  const resetPasswordMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await resetUserPassword({ path: { userId: user.id } });
      if (!response.data?.outcome) {
        throwApiError(response.error, 'Reset-password response is missing its outcome.');
      }
      return response.data.outcome;
    },
    onSuccess: (outcome) => {
      if (outcome !== PasswordResetLinkOutcome.SENT) {
        setLinkNotSent(outcome);
        return;
      }
      showToast({ title: `Sent ${name} a password reset link`, tone: 'success' });
      setConfirming(null);
    },
    invalidates: [],
  });

  const statusMutation = useInvalidatingMutation({
    mutationFn: async (status: UserStatus) => {
      // The SDK resolves a refusal rather than throwing, so the response is checked: a refused
      // change (the last root admin) must keep the dialog open with its reason.
      const response = await setUserStatus({ path: { userId: user.id }, body: { status } });
      if (!response.data?.user) {
        throwApiError(response.error, 'Status response is missing the updated user.');
      }
      return response.data.user.status;
    },
    onSuccess: (status) => {
      showToast({ title: `${name} is now ${enumLabel('UserStatus', status)}`, tone: 'success' });
      setConfirming(null);
    },
    invalidates,
  });

  const deleteMutation = useInvalidatingMutation({
    mutationFn: async () => {
      // The typed email only gates the button; the server compares exactly, so send the account's own.
      const response = await deleteUser({ path: { userId: user.id }, body: { email: user.email } });
      if (!response.data?.success) {
        throwApiError(response.error, 'Delete-user response is missing success confirmation.');
      }
    },
    onSuccess: () => {
      showToast({ title: `Deleted ${name}`, tone: 'success' });
      setConfirming(null);
      onDeleted();
    },
    invalidates: [QueryKeys.rootAdmin.users],
  });

  function open(kind: ConfirmKind) {
    setTypedEmail('');
    setLinkNotSent(null);
    resetPasswordMutation.reset();
    statusMutation.reset();
    deleteMutation.reset();
    setConfirming(kind);
  }

  function close() {
    setConfirming(null);
    setTypedEmail('');
    setNextStatus(user.status);
  }

  function pickStatus(status: UserStatus) {
    setNextStatus(status);
    open('status');
  }

  if (isSelf) {
    return {
      actions: [{
        id: 'my-account',
        name: 'My account',
        description: 'Your own account is changed on your account page.',
        control: (
          <LinkButton data-testid={`${TEST_ID}-my-account`} size="sm" to={MY_ACCOUNT_PATH} variant="secondary">
            My account ›
          </LinkButton>
        ),
        testId: `${TEST_ID}-action-my-account`,
      }],
      dialogs: null,
    };
  }

  const actions: DetailAction[] = [
    {
      id: 'reset-password',
      name: 'Reset password',
      description: 'Emails the person a link to set a new password. Their sessions end when they use it.',
      control: (
        <Button data-testid={`${TEST_ID}-open-reset-password`} onClick={() => open('reset-password')} size="sm" variant="secondary">
          Reset password
        </Button>
      ),
      testId: `${TEST_ID}-action-reset-password`,
    },
    {
      id: 'status',
      name: (
        <span className="inline-flex items-center gap-1">
          Status
          <HelpTip label="About account status" testId={`${TEST_ID}-status-help`}>
            Inactive: the person left the site and can come back on their own. Suspended: locked out until a
            root admin sets the account back.
          </HelpTip>
        </span>
      ),
      description: 'Active, Inactive or Suspended. Leaving Active signs the person out everywhere.',
      control: (
        <Select
          aria-label="Account status"
          data-testid={`${TEST_ID}-status-select`}
          onChange={(event) => pickStatus(event.target.value as UserStatus)}
          value={user.status}
        >
          {Object.values(UserStatus).map((status) => (
            <option key={status} value={status}>{enumLabel('UserStatus', status)}</option>
          ))}
        </Select>
      ),
      testId: `${TEST_ID}-action-status`,
    },
    {
      id: 'delete',
      name: 'Delete',
      description: isActive
        ? 'Set the account Inactive or Suspended first; an active account cannot be deleted.'
        : 'Removes the account permanently.',
      control: (
        <Button data-testid={`${TEST_ID}-open-delete`} disabled={isActive} onClick={() => open('delete')} size="sm" variant="danger">
          Delete
        </Button>
      ),
      testId: `${TEST_ID}-action-delete`,
    },
  ];

  const dialogs = (
    <>
      <ConfirmDialog
        confirmLabel="Send reset link"
        confirmTestId={`${TEST_ID}-submit-reset-password`}
        description={`This emails ${user.email} a link to set a new password, the same link the sign-in page sends. Their sessions end when they use it. To lock them out now, set the account Inactive or Suspended, which signs them out everywhere.`}
        error={resetPasswordMutation.isError
          ? adminError(resetPasswordMutation.error, 'We could not send a reset link.')
          : linkNotSent === null ? null : `No link was sent: ${enumLabel('PasswordResetLinkOutcome', linkNotSent)}.`}
        isPending={resetPasswordMutation.isPending}
        onCancel={close}
        onConfirm={() => resetPasswordMutation.mutate()}
        onOpenChange={(next) => (next ? undefined : close())}
        open={confirming === 'reset-password'}
        pendingLabel="Sending..."
        testId={`${TEST_ID}-reset-password`}
        title="Send a password reset link?"
        tone="default"
      />
      <ConfirmDialog
        confirmLabel={`Set ${enumLabel('UserStatus', nextStatus)}`}
        confirmTestId={`${TEST_ID}-submit-status`}
        description={statusChangeDescription(nextStatus)}
        error={statusMutation.isError ? adminError(statusMutation.error, 'We could not change this account.') : null}
        isPending={statusMutation.isPending}
        onCancel={close}
        onConfirm={() => statusMutation.mutate(nextStatus)}
        onOpenChange={(next) => (next ? undefined : close())}
        open={confirming === 'status'}
        pendingLabel="Saving..."
        testId={`${TEST_ID}-status-confirm`}
        title={`Set ${name} to ${enumLabel('UserStatus', nextStatus)}?`}
        tone={nextStatus === UserStatus.ACTIVE ? 'default' : 'danger'}
      />
      <ConfirmDialog
        confirmLabel="Delete account"
        confirmTestId={`${TEST_ID}-submit-delete`}
        description="Deletes the account permanently. This cannot be undone."
        error={deleteMutation.isError ? adminError(deleteMutation.error, 'We could not delete this account.') : null}
        isConfirmDisabled={!deleteConfirmationMatches(typedEmail, user.email)}
        isPending={deleteMutation.isPending}
        onCancel={close}
        onConfirm={() => deleteMutation.mutate()}
        onOpenChange={(next) => (next ? undefined : close())}
        open={confirming === 'delete'}
        pendingLabel="Deleting..."
        testId={`${TEST_ID}-delete`}
        title={`Delete ${name}?`}
        tone="danger"
      >
        <div className="space-y-3">
          <Text as="p" tone="muted">
            Enter <Text as="span" tone="default" variant="strong">{user.email}</Text> to confirm.
          </Text>
          <Input
            aria-label="Account email"
            autoComplete="off"
            data-testid={`${TEST_ID}-delete-confirmation`}
            onChange={(event) => setTypedEmail(event.target.value)}
            placeholder="Enter the user email exactly"
            type="email"
            value={typedEmail}
          />
        </div>
      </ConfirmDialog>
    </>
  );

  return { actions, dialogs };
}
