import { zRegisterRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AUTH_LIFECYCLE, registerUser } from "@/lib/api";
import { ApiError, extractErrorMessage } from "@/lib/errors";
import { getLogger } from "@/lib/logger";
import { useInvalidatingMutation } from "@/lib/mutation-hooks";
import {
  Notice,
  Button,
  FormField,
  Input,
  PasswordInput,
  TimeZoneSelect,
  browserTimeZone,
  formText,
  requestMaxLength,
  requestMinLength,
} from "@/features/shared/ui";
import { setAuthSessionUser, type AuthSessionUser } from "./auth-session-cache";
import { signUpWithDisplayPreferences } from "./signup-display-preferences";
import { leagueListReads } from '@/features/leagues/use-leagues-query';

const FIRST_NAME_MAX = requestMaxLength(zRegisterRequest.shape.firstName);
const LAST_NAME_MAX = requestMaxLength(zRegisterRequest.shape.lastName);
const PASSWORD_MIN = requestMinLength(zRegisterRequest.shape.password);

const signUpSchema = z.object({
  firstName: formText()
    .min(1, { error: () => displayString('page.auth.signUpFirstNameRequired') })
    .max(FIRST_NAME_MAX, { error: () => displayString('page.auth.signUpFirstNameTooLong') }),
  lastName: formText()
    .min(1, { error: () => displayString('page.auth.signUpLastNameRequired') })
    .max(LAST_NAME_MAX, { error: () => displayString('page.auth.signUpLastNameTooLong') }),
  email: formText(zRegisterRequest.shape.email),
  username: formText(zRegisterRequest.shape.username),
  password: zRegisterRequest.shape.password,
  confirmPassword: z.string().min(PASSWORD_MIN, { error: () => displayString('page.auth.signUpConfirmYourPassword') }),
  timezone: z.string().min(1, { error: () => displayString('page.auth.signUpTimeZoneRequired') }),
}).refine((values) => values.password === values.confirmPassword, {
  path: ["confirmPassword"],
  error: () => displayString('page.auth.passwordsMustMatch'),
});

type SignUpFormValues = z.infer<typeof signUpSchema>;

export type SignUpFormProps = {
  /** Called with the new account once it exists and its session is cached; the page decides where to go. */
  onRegistered: (user: AuthSessionUser) => void;
};

/**
 * Creating an account: name, email, username, password twice and time zone, then one request
 * that also sends the browser's locale.
 */
export function SignUpForm({ onRegistered }: SignUpFormProps) {
  const logger = useMemo(() => getLogger().child({ feature: "sign-up-form" }), []);
  const queryClient = useQueryClient();
  const form = useForm<SignUpFormValues>({
    resolver: zodResolver(signUpSchema),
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
    if (hasEditedUsername) {
      return;
    }
    form.setValue("username", watchedEmail, {
      shouldDirty: false,
      shouldValidate: false,
    });
  }, [form, hasEditedUsername, watchedEmail]);

  const mutation = useInvalidatingMutation({
    mutationFn: async (values: SignUpFormValues): Promise<AuthSessionUser> => {
      const account = {
        username: values.username,
        password: values.password,
        firstName: values.firstName,
        lastName: values.lastName,
      };
      const response = await signUpWithDisplayPreferences(values.timezone, (preferences) =>
        registerUser({ body: { ...account, email: values.email, ...preferences }, meta: AUTH_LIFECYCLE }));
      return response.data.user;
    },
    onMutate: () => {
      logger.debug(
        { action: "auth.register.started" },
        "Submitting registration request",
      );
    },
    onSuccess: (user) => {
      // The session arrives with the response, so seed the cache rather than making the new
      // member's first action a round trip to discover who they are.
      setAuthSessionUser(queryClient, user);
      logger.info(
        { action: "auth.register.succeeded", data: { userId: user.id } },
        "Registered a new account",
      );
      onRegistered(user);
    },
    invalidates: leagueListReads(),
    onError: (error) => {
      const payload = { action: "auth.register.failed", err: error };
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

      <FormField error={form.formState.errors.email?.message} label={displayString('page.auth.signUpEmail')}>
        <Input {...form.register("email")} autoComplete="email" data-testid="sign-up-email" placeholder={displayString('page.auth.forgotPasswordYouExampleCom')} type="email" />
      </FormField>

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
        {mutation.isPending ? displayString('page.auth.signUpCreatingAccount') : displayString('page.auth.authHomeCreateAccount')}
      </Button>
    </form>
  );
}
