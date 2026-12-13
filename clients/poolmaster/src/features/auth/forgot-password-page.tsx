import { displayString } from '@poolmaster/shared/display-strings';
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { PasswordResetRequestSchema } from "@poolmaster/shared/dto";
import { requestPasswordReset } from "@/lib/api";
import { extractErrorMessage, throwApiError } from "@/lib/errors";
import { getLogger } from "@/lib/logger";
import { useInvalidatingMutation } from "@/lib/mutation-hooks";
import { requestMaxLength } from "@/features/shared/ui/request-bounds";
import { FormField, FormPage, Input, LinkButton, StatusPage } from "@/features/shared/ui";

const IDENTIFIER_MAX = requestMaxLength(PasswordResetRequestSchema.shape.identifier);

const forgotPasswordFormSchema = PasswordResetRequestSchema.extend({
  identifier: z.string().trim().min(1, { error: () => displayString('page.auth.forgotIdentifierRequired') }).max(IDENTIFIER_MAX),
});

type ForgotPasswordFormValues = z.infer<typeof forgotPasswordFormSchema>;

/**
 * "Forgot password?" (#848). Asks for an email or username and
 * always shows the same confirmation, because the API answers the same whether or not an
 * account matches.
 */
export function ForgotPasswordPage() {
  const logger = getLogger().child({ feature: "forgot-password-page" });
  const form = useForm<ForgotPasswordFormValues>({
    resolver: zodResolver(forgotPasswordFormSchema),
    defaultValues: { identifier: "" },
  });

  const requestMutation = useInvalidatingMutation({
    mutationFn: async (values: ForgotPasswordFormValues) => {
      const response = await requestPasswordReset({ body: { identifier: values.identifier } });
      if (!response.data) {
        throwApiError(response.error, "Password reset request response is missing data.");
      }
      return response.data;
    },
    onError: (error) => {
      logger.warn({ action: "auth.passwordReset.request.failed", err: error }, "Password reset request failed");
    },
    // Nothing cached depends on a reset request; the page switches to its sent state.
    invalidates: [],
  });

  if (requestMutation.data) {
    return (
      <StatusPage
        action={(
          <LinkButton data-testid="forgot-password-back-to-sign-in" to="/" variant="secondary">
            {displayString('page.auth.forgotPasswordBackToSign')}
          </LinkButton>
        )}
        body={displayString('page.auth.forgotLinkSent', { minutes: String(requestMutation.data.linkValidMinutes) })}
        bodyTestId="forgot-password-sent"
        kind="done"
        testId="forgot-password-done"
        title={displayString('page.auth.forgotPasswordCheckYourEmail')}
      />
    );
  }

  return (
    <div className="mx-auto max-w-md">
      <FormPage
        cancelTo="/"
        help={displayString('page.auth.forgotPasswordEnterTheEmail')}
        errorMessage={
          requestMutation.isError
            ? extractErrorMessage(requestMutation.error)
            : null
        }
        isPending={requestMutation.isPending}
        onSubmit={(event) =>
          void form.handleSubmit((values) => requestMutation.mutate(values))(event)
        }
        pendingLabel={displayString('page.auth.forgotPasswordSending')}
        submitLabel={displayString('page.auth.forgotPasswordSendResetLink')}
        submitTestId="forgot-password-submit"
        testId="forgot-password-form"
        title={displayString('page.auth.forgotPasswordResetYourPassword')}
      >
        <FormField error={form.formState.errors.identifier?.message} label={displayString('page.auth.forgotPasswordEmailOrUsername')}>
          <Input
            {...form.register("identifier")}
            autoComplete="username"
            data-testid="forgot-password-identifier"
            placeholder={displayString('page.auth.forgotPasswordYouExampleCom')}
            type="text"
          />
        </FormField>
      </FormPage>
    </div>
  );
}
