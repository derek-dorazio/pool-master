/**
 * The limits on what an account signs in with (#4452): the request schemas take a username,
 * password and email address at each limit and refuse one past it.
 */
import { expect } from '@jest/globals';
import { EmailInputSchema, NewPasswordInputSchema, SignupLocaleInputSchema, SignupTimeZoneInputSchema, UsernameInputSchema } from '../../../packages/shared/dto/common.dto';
import { registeredSchemas } from '../../../packages/shared/dto/schema-registry';
import '../../../packages/shared/dto/users.dto';

const emailOf = (length: number): string => `${'a'.repeat(length - '@example.com'.length)}@example.com`;

describe('the account sign-in limits', () => {
  it.each([[2, false], [3, true], [100, true], [101, false]])('reads a username of %i characters as accepted: %s', (length, accepted) => {
    expect(UsernameInputSchema.safeParse('u'.repeat(length)).success).toBe(accepted);
  });

  it.each([[7, false], [8, true], [128, true], [129, false]])('reads a new password of %i characters as accepted: %s', (length, accepted) => {
    expect(NewPasswordInputSchema.safeParse('p'.repeat(length)).success).toBe(accepted);
  });

  it.each([[254, true], [255, false]])('reads an email address of %i characters as accepted: %s', (length, accepted) => {
    expect(EmailInputSchema.safeParse(emailOf(length)).success).toBe(accepted);
  });
});

describe('the display preference limits', () => {
  const preferences = registeredSchemas().find(({ name }) => name === 'UserPreferencesUpdateRequest')?.schema;

  it.each([[50, true], [51, false]])('reads a time zone of %i characters as accepted at sign-up and in preferences: %s', (length, accepted) => {
    const timezone = 'z'.repeat(length);

    expect(SignupTimeZoneInputSchema.safeParse(timezone).success).toBe(accepted);
    expect(preferences?.safeParse({ timezone }).success).toBe(accepted);
  });

  it.each([[10, true], [11, false]])('reads a locale of %i characters as accepted at sign-up and in preferences: %s', (length, accepted) => {
    const locale = 'l'.repeat(length);

    expect(SignupLocaleInputSchema.safeParse(locale).success).toBe(accepted);
    expect(preferences?.safeParse({ locale }).success).toBe(accepted);
  });
});
