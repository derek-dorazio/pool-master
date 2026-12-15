import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { RegisterRequestSchema } from "@poolmaster/shared/dto";
import { AUTH_LIFECYCLE, registerUser, registerWithTeamOwnerInvitation } from "@/lib/api";
import { ApiError, extractErrorMessage } from "@/lib/errors";
import { getLogger } from "@/lib/logger";
import { useInvalidatingMutation } from "@/lib/mutation-hooks";
import { requestMaxLength, requestMinLength } from "@/features/shared/ui/request-bounds";
import {
  Notice,
  Button,
  FormField,
  Input,
  PasswordInput,
  TimeZoneSelect,
  browserTimeZone,
} from "@/features/shared/ui";
import { setAuthSessionUser, type AuthSessionUser } from "./auth-session-cache";
import { signUpWithDisplayPreferences } from "./signup-display-preferences";
import { leagueListReads } from '@/features/leagues/use-leagues-query';

const FIRST_NAME_MAX = requestMaxLength(RegisterRequestSchema.shape.firstName);
const LAST_NAME_MAX = requestMaxLength(RegisterRequestSchema.shape.lastName);
const PASSWORD_MIN = requestMinLength(RegisterRequestSchema.shape.password);

const accountFields = {
  firstName: z
    .string()
    .trim()
    .min(1, { error: () => displayString('page.auth.signUpFirstNameRequired') })
    .max(FIRST_NAME_MAX, { error: () => displayString('page.auth.signUpFirstNameTooLong') }),
  lastName: z
    .string()
    .trim()
    .min(1, { error: () => displayString('page.auth.signUpLastNameRequired') })
    .max(LAST_NAME_MAX, { error: () => displayString('page.auth.signUpLastNameTooLong') }),
  username: RegisterRequestSchema.shape.username,
  password: RegisterRequestSchema.shape.password,
  confirmPassword: z.string().min(PASSWORD_MIN, { error: () => displayString('page.auth.signUpConfirmYourPassword') }),
  timezone: z.string().min(1, { error: () => displayString('page.auth.signUpTimeZoneRequired') }),
};

function passwordsMatch(values: { password: string; confirmPassword: string }) {
  return values.password === values.confirmPassword;
}

const PASSWORDS_MUST_MATCH = { path: ["confirmPassword"], error: () => displayString('page.auth.passwordsMustMatch') };

/** Signing up on your own: the email is yours to type. */
const accountSignUpSchema = z
  .object({ ...accountFields, email: RegisterRequestSchema.shape.email })
  .refine(passwordsMatch, PASSWORDS_MUST_MATCH);

/** Signing up on a co-owner invitation: the invitation names the email, so the form's stays empty and unchecked. */
const invitedSignUpSchema = z
  .object({ ...accountFields, email: z.string() })
  .refine(passwordsMatch, PASSWORDS_MUST_MATCH);

type SignUpFormValues = z.infer<typeof accountSignUpSchema>;

/**
 * Whom the account is for. A co-owner invitation (#217) asks no email, because the account takes
 * the address the commissioner invited, and the same request joins the league and the team; a
 * forwarded invite link must not admit whoever typed a different address.
 */
export type SignUpMode = { kind: "account" } | { kind: "teamInvite"; inviteCode: string };

export type SignUpFormProps = {
  /** Called with the new account once it exists and its session is cached; the page decides where to go. */
  onRegistered: (user: AuthSessionUser) => void;
  submitLabel?: string;
  pendingLabel?: string;
  mode?: SignUpMode;
};

/**
 * Creating an account: name, email, username, password twice and time zone, then one request
 * that also sends the browser's locale. Used by the sign-in home and the co-owner invitation.
 */
export function SignUpForm({
  mode = { kind: "account" },
  onRegistered,
  pendingLabel = displayString('page.auth.signUpCreatingAccount'),
  submitLabel = displayString('page.auth.authHomeCreateAccount'),
}: SignUpFormProps) {
  const logger = useMemo(() => getLogger().child({ feature: "sign-up-form" }), []);
  const queryClient = useQueryClient();
  const asksForEmail = mode.kind === "account";
  const form = useForm<SignUpFormValues>({
    resolver: zodResolver(asksForEmail ? accountSignUpSchema : invitedSignUpSchema),
    defaultValues: {
      email: "",
      username: "",
      password: "",
      firstName: "",
      lastName: "",
      confirmPassword: "",
      timezone: browserTimeZone(),
    },
  });
  const [hasEditedUsername, setHasEditedUsername] = useState(false);
  const watchedEmail = form.watch("email");

  // The username follows the email until the member types one of their own.
  useEffect(() => {
    if (!asksForEmail || hasEditedUsername) {
      return;
    }
    form.setValue("username", watchedEmail.trim().toLowerCase(), {
      shouldDirty: false,
      shouldValidate: false,
    });
  }, [asksForEmail, form, hasEditedUsername, watchedEmail]);

  const mutation = useInvalidatingMutation({
    mutationFn: async (values: SignUpFormValues): Promise<AuthSessionUser> => {
      const account = {
        username: values.username.trim().toLowerCase(),
        password: values.password,
        firstName: values.firstName.trim(),
        lastName: values.lastName.trim(),
      };
      const response = await signUpWithDisplayPreferences(values.timezone, (preferences) =>
        mode.kind === "account"
          ? registerUser({ body: { ...account, email: values.email, ...preferences }, meta: AUTH_LIFECYCLE })
          : registerWithTeamOwnerInvitation({ body: { ...account, inviteCode: mode.inviteCode, ...preferences } }));
      return response.data.user;
    },
    onMutate: () => {
      logger.debug(
        { action: "auth.register.started", data: { hasTeamInvitation: !asksForEmail } },
        "Submitting registration request",
      );
    },
    onSuccess: (user) => {
      // The session arrives with the response, so seed the cache rather than making the new
      // member's first action a round trip to discover who they are.
      setAuthSessionUser(queryClient, user);
      logger.info(
        { action: "auth.register.succeeded", data: { userId: user.id, hasTeamInvitation: !asksForEmail } },
        "Registered a new account",
      );
      onRegistered(user);
    },
    // A co-owner invitation joins a league and a team in the same request. Nothing read before
    // sign-up holds that league's teams (they need a session), so only the leagues list goes stale.
    invalidates: leagueListReads(),
    onError: (error) => {
      const payload = { action: "auth.register.failed", data: { hasTeamInvitation: !asksForEmail }, err: error };
      if (error instanceof ApiError) {
        logger.warn(payload, "Registration request was rejected");
      } else {
        logger.error(payload, "Registration failed unexpectedly");
      }
    },
  });

  return (
    <form
      className="space-y-4"
      data-testid="sign-up-form"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit((values) => mutation.mutateAsync(values).catch(() => undefined))();
      }}
    >
      {mutation.isError ? (
        <Notice data-testid="sign-up-error" tone="danger">
          {extractErrorMessage(mutation.error, {
            fallback: displayString('page.auth.signUpWeCouldNot'),
          })}
        </Notice>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField error={form.formState.errors.firstName?.message} label={displayString('page.auth.signUpFirstName')}>
          <Input {...form.register("firstName")} autoComplete="given-name" data-testid="sign-up-first-name" type="text" />
        </FormField>
        <FormField error={form.formState.errors.lastName?.message} label={displayString('page.auth.signUpLastName')}>
          <Input {...form.register("lastName")} autoComplete="family-name" data-testid="sign-up-last-name" type="text" />
        </FormField>
      </div>

      {asksForEmail ? (
        <FormField error={form.formState.errors.email?.message} label={displayString('page.auth.signUpEmail')}>
          <Input {...form.register("email")} autoComplete="email" data-testid="sign-up-email" placeholder={displayString('page.auth.forgotPasswordYouExampleCom')} type="email" />
        </FormField>
      ) : null}

      <FormField error={form.formState.errors.username?.message} label={displayString('page.auth.signUpUsername')}>
        <Input
          {...form.register("username", { onChange: () => setHasEditedUsername(true) })}
          autoComplete="username"
          data-testid="sign-up-username"
          type="text"
        />
      </FormField>

      <FormField error={form.formState.errors.password?.message} label={displayString('page.auth.authHomePassword')}>
        <PasswordInput {...form.register("password")} autoComplete="new-password" data-testid="sign-up-password" />
      </FormField>

      <FormField error={form.formState.errors.confirmPassword?.message} label={displayString('page.auth.signUpConfirmPassword')}>
        <PasswordInput
          {...form.register("confirmPassword")}
          autoComplete="new-password"
          data-testid="sign-up-confirm-password"
        />
      </FormField>

      <FormField
        error={form.formState.errors.timezone?.message}
        help={displayString('page.auth.signUpDatesAndTimes')}
        id="sign-up-time-zone"
        label={displayString('page.auth.signUpTimeZone')}
      >
        <Controller
          control={form.control}
          name="timezone"
          render={({ field }) => (
            <TimeZoneSelect
              data-testid="sign-up-time-zone"
              id="sign-up-time-zone"
              name={field.name}
              onBlur={field.onBlur}
              onChange={(event) => field.onChange(event.target.value)}
              ref={field.ref}
              value={field.value}
            />
          )}
        />
      </FormField>

      <Button placement={{ width: "full" }} data-testid="sign-up-submit" disabled={mutation.isPending} type="submit">
        {mutation.isPending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
