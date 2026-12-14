import { displayString } from '@poolmaster/shared/display-strings';
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { PasswordResetConfirmRequestSchema } from "@poolmaster/shared/dto";
import { confirmPasswordReset } from "@/lib/api";
import { extractErrorMessage, hasErrorCode, throwApiError } from "@/lib/errors";
import { getLogger } from "@/lib/logger";
import { useInvalidatingMutation } from "@/lib/mutation-hooks";
import { requestMaxLength, requestMinLength } from "@/features/shared/ui/request-bounds";
import { FormField, FormPage, LinkButton, PasswordInput, StatusPage } from "@/features/shared/ui";
import { useAuth } from "./auth-context";
import { FORGOT_PASSWORD_PATH } from "./auth-paths";
import { useLinkToken } from "./use-link-token";

const NEW_PASSWORD_MIN = requestMinLength(PasswordResetConfirmRequestSchema.shape.newPassword);
const NEW_PASSWORD_MAX = requestMaxLength(PasswordResetConfirmRequestSchema.shape.newPassword);

const resetPasswordFormSchema = PasswordResetConfirmRequestSchema.omit({ token: true })
  .extend({
    newPassword: z.string()
      .min(NEW_PASSWORD_MIN, { error: () => displayString('page.auth.resetTooShort', { min: String(NEW_PASSWORD_MIN) }) })
      .max(NEW_PASSWORD_MAX, { error: () => displayString('page.auth.resetTooLong', { max: String(NEW_PASSWORD_MAX) }) }),
    confirmNewPassword: z.string().min(1, { error: () => displayString('page.auth.resetConfirmNew') }),
  })
  .refine((values) => values.newPassword === values.confirmNewPassword, {
    path: ["confirmNewPassword"],
    error: () => displayString('page.auth.passwordsMustMatch'),
  });

type ResetPasswordFormValues = z.infer<typeof resetPasswordFormSchema>;

function DeadLinkState() {
  return (
    <StatusPage
      action={(
        <LinkButton data-testid="reset-password-send-new-link" to={FORGOT_PASSWORD_PATH}>
          {displayString('page.auth.resetPasswordSendANew')}
        </LinkButton>
      )}
      body={displayString('page.auth.resetPasswordResetLinksWork')}
      bodyTestId="reset-password-link-invalid"
      kind="expired"
      testId="reset-password-dead-link"
      title={displayString('page.auth.resetPasswordThisLinkHas')}
    />
  );
}

/**
 * Sets a new password from a reset link (#848). On success every
 * session of the account is signed out, including this browser's, and the page sends the
 * person to sign in with the new password.
 */
export function ResetPasswordPage() {
  const logger = getLogger().child({ feature: "reset-password-page" });
  const auth = useAuth();
  const token = useLinkToken();
  const form = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(resetPasswordFormSchema),
    defaultValues: { newPassword: "", confirmNewPassword: "" },
  });

  const confirmMutation = useInvalidatingMutation({
    mutationFn: async (values: ResetPasswordFormValues & { token: string }) => {
      const response = await confirmPasswordReset({ body: values });
      if (!response.data) {
        throwApiError(response.error, "Password reset response is missing data.");
      }
      return response.data;
    },
    onSuccess: async () => {
      // The reset signed out every session; end this browser's too, so its cached user and
      // cookies match.
      if (auth.user) {
        await auth.clearSession();
      }
    },
    onError: (error) => {
      logger.warn({ action: "auth.passwordReset.confirm.failed", err: error }, "Password reset failed");
    },
    // The session cache is cleared above; nothing else cached depends on a password.
    invalidates: [],
  });

  if (!token || hasErrorCode(confirmMutation.error, "PASSWORD_RESET_LINK_INVALID")) {
    return <DeadLinkState />;
  }

  if (confirmMutation.isSuccess) {
    return (
      <StatusPage
        action={(
          <LinkButton data-testid="reset-password-sign-in" to="/">
            {displayString('page.auth.authHomeSignIn')}
          </LinkButton>
        )}
        body={displayString('page.auth.resetPasswordSignInWith')}
        bodyTestId="reset-password-done"
        kind="done"
        testId="reset-password-done-page"
        title={displayString('page.auth.resetPasswordPasswordReset')}
      />
    );
  }

  return (
    <div className="mx-auto max-w-md">
      <FormPage
        cancelTo="/"
        help={displayString('page.auth.resetPasswordYourNewPassword')}
        errorMessage={
          confirmMutation.isError
            ? extractErrorMessage(confirmMutation.error)
            : null
        }
        isPending={confirmMutation.isPending}
        onSubmit={(event) =>
          void form.handleSubmit((values) => confirmMutation.mutate({ ...values, token }))(event)
        }
        pendingLabel={displayString('page.auth.resetPasswordSaving')}
        submitLabel={displayString('page.auth.resetPasswordSetNewPassword')}
        submitTestId="reset-password-submit"
        testId="reset-password-form"
        title={displayString('page.auth.resetPasswordChooseANew')}
      >
        <FormField error={form.formState.errors.newPassword?.message} label={displayString('page.auth.resetPasswordNewPassword')}>
          <PasswordInput
            {...form.register("newPassword")}
            autoComplete="new-password"
            data-testid="reset-password-new"
          />
        </FormField>
        <FormField error={form.formState.errors.confirmNewPassword?.message} label={displayString('page.auth.resetPasswordConfirmNewPassword')}>
          <PasswordInput
            {...form.register("confirmNewPassword")}
            autoComplete="new-password"
            data-testid="reset-password-confirm"
          />
        </FormField>
      </FormPage>
    </div>
  );
}
