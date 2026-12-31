import { zUserPasswordChangeRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { changeUserPassword } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { Button, FormField, FormModal, PasswordInput, SectionCard, SectionRow, SectionRows, showToast } from '@/features/shared/ui';
import { SELF_USER_ID } from '../user-routing';
import { accountActionError } from './my-account-helpers';
import { useSectionDialog } from './use-section-dialog';

/** The repeat is this form's own check for a typing slip. It is never sent. */
const passwordFormSchema = zUserPasswordChangeRequest
  .extend({ confirmNewPassword: z.string() })
  .refine((values) => values.newPassword === values.confirmNewPassword, {
    path: ['confirmNewPassword'],
    error: () => displayString('page.auth.passwordsMustMatch'),
  });

type PasswordFormValues = z.infer<typeof passwordFormSchema>;

const EMPTY_PASSWORDS: PasswordFormValues = { currentPassword: '', newPassword: '', confirmNewPassword: '' };

/** My account › Sign-in: the password, with a Change action that opens its dialog. */
export function MyAccountSignInSection() {
  const form = useForm<PasswordFormValues>({
    resolver: zodResolver(passwordFormSchema),
    mode: 'onSubmit',
    defaultValues: EMPTY_PASSWORDS,
  });
  const [currentPassword, newPassword, confirmNewPassword] = useWatch({
    control: form.control,
    name: ['currentPassword', 'newPassword', 'confirmNewPassword'],
  });

  const mutation = useInvalidatingMutation({
    mutationFn: async ({ currentPassword, newPassword }: PasswordFormValues) => {
      const response = await changeUserPassword({ path: { userId: SELF_USER_ID }, body: { currentPassword, newPassword } });
      return response.data;
    },
    onSuccess: () => {
      form.reset(EMPTY_PASSWORDS);
      dialog.close();
      showToast({ title: displayString('page.account.signInPasswordChanged'), tone: 'success' });
    },
    invalidates: [],
  });

  const dialog = useSectionDialog({ form, mutation, valuesNow: () => EMPTY_PASSWORDS });

  const isPending = mutation.isPending;
  const resetOnEdit = { onChange: () => mutation.reset() };

  return (
    <>
      <SectionCard testId="my-account-sign-in" title={displayString('page.account.signInSignIn')}>
        <SectionRows>
          <SectionRow
            layout="setting"
            aside={(
              <Button aria-label={displayString('page.account.signInChangePassword')} data-testid="my-account-password-change" onClick={dialog.openDialog} size="sm" variant="secondary">
                {displayString('page.account.signInChange')}
              </Button>
            )}
            name="Password"
            testId="my-account-password"
          />
        </SectionRows>
      </SectionCard>

      <FormModal
        canSave={!isPending && currentPassword.length > 0 && newPassword.length >= 8 && confirmNewPassword.length >= 8}
        description={displayString('page.account.signInYouLlStay')}
        errorMessage={mutation.isError ? extractErrorMessage(mutation.error, { fallback: accountActionError() }) : null}
        {...dialog.modalProps}
        saveLabel={displayString('page.account.signInChangePassword')}
        saveTestId="my-account-password-save"
        size="sm"
        testId="my-account-password-dialog"
        title={displayString('page.account.signInChangePassword')}
      >
        <div className="space-y-4">
          <FormField error={form.formState.errors.currentPassword?.message} label={displayString('page.account.signInCurrentPassword')}>
            <PasswordInput autoComplete="current-password" data-testid="my-account-current-password" disabled={isPending} {...form.register('currentPassword', resetOnEdit)} />
          </FormField>
          <FormField error={form.formState.errors.newPassword?.message} label={displayString('page.account.signInNewPassword')}>
            <PasswordInput autoComplete="new-password" data-testid="my-account-new-password" disabled={isPending} {...form.register('newPassword', resetOnEdit)} />
          </FormField>
          <FormField error={form.formState.errors.confirmNewPassword?.message} label={displayString('page.account.signInConfirmNewPassword')}>
            <PasswordInput autoComplete="new-password" data-testid="my-account-confirm-password" disabled={isPending} {...form.register('confirmNewPassword', resetOnEdit)} />
          </FormField>
        </div>
      </FormModal>
    </>
  );
}
