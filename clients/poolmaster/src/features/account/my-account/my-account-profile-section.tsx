import { zUserProfileUpdateRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { updateUserProfile, type UserDto } from '@/lib/api';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { authMeReads, setAuthSessionUser } from '@/features/auth/auth-session-cache';
import { FormField, FormModal, Input, SectionCard, SectionRow, SectionRows, showToast } from '@/features/shared/ui';
import { formText } from '@/features/shared/ui/form-text';
import { useSectionDialog } from './use-section-dialog';
import { ownEmailPreferenceReads } from '../email-preferences';
import { SELF_USER_ID } from '../user-routing';

const ProfileFormSchema = z.object({
  email: formText(zUserProfileUpdateRequest.shape.email),
  firstName: formText(zUserProfileUpdateRequest.shape.firstName),
  lastName: formText(zUserProfileUpdateRequest.shape.lastName),
  username: formText(zUserProfileUpdateRequest.shape.username.unwrap()),
});
type ProfileFormValues = z.infer<typeof ProfileFormSchema>;

/** Whether a box holds something other than spaces: Save waits for every box, and the schema judges the rest on submit. */
const isTyped = (text: string) => formText().min(1).safeParse(text).success;

const PROFILE_FIELDS = [
  { name: 'firstName', get label() { return displayString('page.account.profileFirstName'); }, autoComplete: 'given-name', testId: 'my-account-first-name', wide: false },
  { name: 'lastName', get label() { return displayString('page.account.profileLastName'); }, autoComplete: 'family-name', testId: 'my-account-last-name', wide: false },
  { name: 'email', get label() { return displayString('page.account.profileEmail'); }, autoComplete: 'email', testId: 'my-account-email', wide: true },
  { name: 'username', get label() { return displayString('page.account.profileUsername'); }, autoComplete: 'username', testId: 'my-account-username', wide: true },
] as const;

function valuesOf(user: UserDto): ProfileFormValues {
  return { email: user.email, firstName: user.firstName, lastName: user.lastName, username: user.username };
}

/**
 * My account › Profile: name, email and username, edited together in one dialog and saved in one
 * request (#3132), so a refused username leaves the name unsaved too and the dialog says why.
 */
export function MyAccountProfileSection({ user }: { user: UserDto }) {
  const queryClient = useQueryClient();
  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(ProfileFormSchema),
    mode: 'onSubmit',
    defaultValues: valuesOf(user),
  });
  const [email, firstName, lastName, username] = useWatch({
    control: form.control,
    name: ['email', 'firstName', 'lastName', 'username'],
  });

  const mutation = useInvalidatingMutation({
    mutationFn: async (values: ProfileFormValues) => {
      const profile = { email: values.email, firstName: values.firstName, lastName: values.lastName };
      const nextUsername = values.username;
      const renames = nextUsername !== user.username;
      if (!renames && profile.email === user.email && profile.firstName === user.firstName && profile.lastName === user.lastName) return;
      const response = await updateUserProfile({
        path: { userId: SELF_USER_ID },
        body: { ...profile, ...(renames ? { username: nextUsername } : {}) },
      });
      setAuthSessionUser(queryClient, response.data.user);
    },
    onSuccess: () => {
      dialog.close();
      showToast({ title: displayString('page.account.profileProfileSaved'), tone: 'success' });
    },
    // A new email address is not suppressed, so the "we can't email you" notice may go.
    invalidates: [...authMeReads(), ...ownEmailPreferenceReads()],
  });

  const dialog = useSectionDialog({ form, mutation, valuesNow: () => valuesOf(user) });
  const isPending = mutation.isPending;

  return (
    <>
      <SectionCard edit={{ onClick: dialog.openDialog, testId: "my-account-profile-edit" }} testId="my-account-profile" title={displayString('page.account.profileProfile')}>
        <SectionRows>
          <SectionRow layout="setting" name="Name" testId="my-account-profile-name" value={user.name} />
          <SectionRow layout="setting" name="Email" testId="my-account-profile-email" value={user.email} />
          <SectionRow layout="setting" name="Username" testId="my-account-profile-username" value={user.username} />
        </SectionRows>
      </SectionCard>

      <FormModal
        canSave={!isPending && [email, firstName, lastName, username].every(isTyped)}
        {...dialog.modalProps}
        error={mutation.isError ? mutation.error : null}
        errorFallback={displayString('page.account.profileWeCouldNot')}
        saveLabel={displayString('page.account.profileSaveProfile')}
        saveTestId="my-account-profile-save"
        testId="my-account-profile-dialog"
        title={displayString('page.account.profileEditProfile')}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {PROFILE_FIELDS.map((field) => (
            <FormField
              className={field.wide ? 'sm:col-span-2' : undefined}
              error={form.formState.errors[field.name]?.message}
              key={field.name}
              label={field.label}
            >
              <Input
                autoComplete={field.autoComplete}
                data-testid={field.testId}
                disabled={isPending}
                type={field.name === 'email' ? 'email' : 'text'}
                {...form.register(field.name, { onChange: () => mutation.reset() })}
              />
            </FormField>
          ))}
        </div>
      </FormModal>
    </>
  );
}
