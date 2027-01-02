import { PasswordResetLinkOutcome, UserStatus } from '@poolmaster/contract';
import { displayString, enumLabel, enumLine } from '@poolmaster/contract/display-strings';
import { actionOf, type ActionData } from '@/features/shared/ui';
import {
  deleteUserMutation,
  resetUserPasswordMutation,
  setUserStatusMutation,
  updateUserProfileMutation,
  type CustomerUserDto,
} from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { customerUserReads } from './use-customers-query';

const FEATURE = 'root-admin-customer-users';

/** What the questions and toasts of these writes call the account. */
type Account = Pick<CustomerUserDto, 'name' | 'email'>;

const resetPasswordWrite = apiWrite(resetUserPasswordMutation, {
  invalidates: () => [],
  asks: {
    title: (_request, { name }: Account) => displayString('page.rootAdmin.customerUserResetPasswordAsk', { name }),
    sentence: (_request, { email }) => displayString('page.rootAdmin.customerUserResetPasswordSentence', { email }),
    confirmLabel: displayString('page.rootAdmin.customerUserResetPasswordSend'),
  },
  saved: ({ outcome }, _request, { name }) => (outcome === PasswordResetLinkOutcome.SENT
    ? { title: displayString('page.rootAdmin.customerUserResetPasswordSent', { name }), tone: 'success' }
    : {
        title: displayString('page.rootAdmin.customerUserResetPasswordNone', { name }),
        description: enumLabel('PasswordResetLinkOutcome', outcome),
        tone: 'danger',
      }),
  refused: { fallback: displayString('page.rootAdmin.customerUserResetPasswordNotSent') },
  log: { feature: FEATURE, action: 'customer-user.reset-password' },
});

const setStatusWrite = apiWrite(setUserStatusMutation, {
  invalidates: () => customerUserReads(),
  asks: {
    title: ({ body }, { name }: Account) => displayString('page.rootAdmin.customerUserSetStatusAsk', { name, status: enumLabel('UserStatus', body.status) }),
    sentence: ({ body }) => enumLine('UserStatus', body.status),
    confirmLabel: displayString('page.rootAdmin.customerUserSetStatusConfirm'),
  },
  saved: (_answer, { body }, { name }) => ({
    title: displayString('page.rootAdmin.customerUserSetStatusSaved', { name, status: enumLabel('UserStatus', body.status) }),
    tone: 'success',
  }),
  refused: { fallback: displayString('page.rootAdmin.customerUserSetStatusNotSaved') },
  log: { feature: FEATURE, action: 'customer-user.set-status' },
});

const roleWrite = {
  invalidates: () => customerUserReads(),
  refused: { fallback: displayString('page.rootAdmin.customerUserRoleNotSaved') },
  log: { feature: FEATURE, action: 'customer-user.set-role' },
};

const makeRootAdminWrite = apiWrite(updateUserProfileMutation, {
  ...roleWrite,
  asks: {
    title: (_request, { name }: Account) => displayString('page.rootAdmin.customerUserMakeRootAdminAsk', { name }),
    sentence: () => displayString('page.rootAdmin.customerUserMakeRootAdminSentence'),
    confirmLabel: displayString('page.rootAdmin.customerUserMakeRootAdmin'),
  },
  saved: (_answer, _request, { name }) => ({ title: displayString('page.rootAdmin.customerUserMakeRootAdminSaved', { name }), tone: 'success' }),
});

const removeRootAdminWrite = apiWrite(updateUserProfileMutation, {
  ...roleWrite,
  asks: {
    title: (_request, { name }: Account) => displayString('page.rootAdmin.customerUserRemoveRootAdminAsk', { name }),
    sentence: () => displayString('page.rootAdmin.customerUserRemoveRootAdminSentence'),
    confirmLabel: displayString('page.rootAdmin.customerUserRemoveRootAdmin'),
    tone: 'danger',
  },
  saved: (_answer, _request, { name }) => ({ title: displayString('page.rootAdmin.customerUserRemoveRootAdminSaved', { name }), tone: 'success' }),
});

const deleteUserWrite = apiWrite(deleteUserMutation, {
  invalidates: () => customerUserReads(),
  asks: {
    title: (_request, { name }: Account) => displayString('page.rootAdmin.customerUserDeleteAsk', { name }),
    sentence: () => displayString('page.rootAdmin.customerUserDeleteSentence'),
    confirmLabel: displayString('page.rootAdmin.customerUserDeleteConfirm'),
    tone: 'danger',
    typed: {
      label: (_request, { email }) => displayString('page.rootAdmin.customerUserDeleteType', { email }),
      expects: (_request, { email }) => email,
    },
  },
  saved: (_answer, _request, { name }) => ({ title: displayString('page.rootAdmin.customerUserDeleted', { name }), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.customerUserNotDeleted') },
  log: { feature: FEATURE, action: 'customer-user.delete' },
});

/**
 * What a root admin can do to another person's account, for its row's "⋯" on Customers › Users:
 * each asks first, and the API decides whether it may be done.
 */
export function customerUserActions(user: CustomerUserDto): ActionData[] {
  const { email, firstName, id, isRootAdmin, lastName, status } = user;
  const path = { userId: id };
  const testId = (action: string) => `root-admin-customer-users-${action}-${id}`;
  return [
    actionOf.runs({
      label: displayString('page.rootAdmin.customerUserResetPassword'),
      action: { write: resetPasswordWrite, request: { path }, shown: user },
      testId: testId('reset-password'),
    }),
    ...Object.values(UserStatus).filter((other) => other !== status).map((other) => actionOf.runs({
      label: displayString('page.rootAdmin.customerUserSetStatus', { status: enumLabel('UserStatus', other) }),
      action: { write: setStatusWrite, request: { path, body: { status: other } }, shown: user },
      testId: testId(`set-${other.toLowerCase()}`),
    })),
    actionOf.runs({
      label: displayString(isRootAdmin ? 'page.rootAdmin.customerUserRemoveRootAdmin' : 'page.rootAdmin.customerUserMakeRootAdmin'),
      action: {
        write: isRootAdmin ? removeRootAdminWrite : makeRootAdminWrite,
        // The role is saved by the profile write, which takes the name and email too; they are sent unchanged.
        request: { path, body: { email, firstName, lastName, isRootAdmin: !isRootAdmin } },
        shown: user,
      },
      testId: testId('role'),
    }),
    actionOf.delete({
      action: { write: deleteUserWrite, request: { path, body: { email } }, shown: user },
      testId: testId('delete'),
    }),
  ];
}
