import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ColorScheme } from '@poolmaster/contract';
import { type AuthSessionEntry, AUTH_ME_READ } from '@/features/auth/auth-session-cache';
import { mockApi } from '@/test/msw-api';
import { buildCurrentUser, primeMyAccount, primeMyAccountThenRefetches, renderMyAccount } from '@/test/my-account-harness';
import { getUserQueryKey } from '@/lib/api';

const box = (field: string) => screen.getByTestId(`my-account-preferences-${field}`);
const choose = (field: string, value: string) => fireEvent.change(box(field), { target: { value } });
const save = () => screen.getByTestId('my-account-preferences-save');

async function openPreferences() {
  const utils = renderMyAccount('/my-account/preferences');
  await screen.findByTestId('my-account-preferences-timezone');
  return utils;
}

function lastPreferencesBody() {
  const calls = mockApi.updateUserPreferences.mock.calls as [{ body: Record<string, unknown> }][];
  return calls.at(-1)?.[0].body;
}

describe('My account › Preferences', () => {
  it('starts on the saved choices, saying the language of the number and date style', async () => {
    primeMyAccount({ locale: 'en-GB', colorScheme: ColorScheme.LIGHT });
    await openPreferences();

    expect(box('timezone')).toHaveValue('America/New_York');
    expect(box('locale')).toHaveValue('en-GB');
    expect(screen.getByText('British English')).toBeVisible();
    expect(box('timeFormat')).toHaveDisplayValue('12-hour');
    expect(box('colorScheme')).toHaveValue(ColorScheme.LIGHT);
    expect(save()).toBeDisabled();
  });

  it('shows Match my device for each choice left to the device, and Eastern when no zone is saved', async () => {
    primeMyAccount({ timezone: undefined, locale: undefined, timeFormat: undefined, colorScheme: undefined });
    await openPreferences();

    expect(box('timezone')).toHaveValue('America/New_York');
    expect(box('locale')).toHaveValue('');
    expect(box('timeFormat')).toHaveDisplayValue('Match my device');
    expect(box('colorScheme')).toHaveDisplayValue('Match my device');
  });

  it('saves the zone and clock picked, leaves an unchosen theme unsaved, and shows the answer', async () => {
    const updated = buildCurrentUser({ timezone: 'America/Chicago', displayTimeZone: 'America/Chicago', timeFormat: '24H' });
    primeMyAccountThenRefetches(updated);
    mockApi.updateUserPreferences.mockResolvedValue({ data: { user: updated } });
    const { queryClient } = await openPreferences();

    choose('timezone', 'America/Chicago');
    choose('timeFormat', '24H');
    fireEvent.click(save());

    expect(await screen.findByText('Preferences saved')).toBeVisible();
    expect(lastPreferencesBody()).toEqual({ timezone: 'America/Chicago', locale: 'en-US', timeFormat: '24H' });
    await waitFor(() => expect(save()).toBeDisabled());
    expect(box('timezone')).toHaveValue('America/Chicago');
    expect(queryClient.getQueryData<AuthSessionEntry>(getUserQueryKey(AUTH_ME_READ))?.user).toMatchObject({ timezone: 'America/Chicago' });
  });

  it('saves Dark over Light and switches the page to dark at once', async () => {
    const updated = buildCurrentUser({ colorScheme: ColorScheme.DARK });
    primeMyAccountThenRefetches(updated, { colorScheme: ColorScheme.LIGHT });
    mockApi.updateUserPreferences.mockResolvedValue({ data: { user: updated } });
    await openPreferences();
    await waitFor(() => expect(document.documentElement.dataset['colorScheme']).toBe('light'));

    choose('colorScheme', ColorScheme.DARK);
    fireEvent.click(save());

    await waitFor(() => expect(lastPreferencesBody()).toMatchObject({ colorScheme: ColorScheme.DARK }));
    await waitFor(() => expect(document.documentElement.dataset['colorScheme']).toBe('dark'));
  });

  it('sends null for a locale and a clock handed back to the device, so the API clears them', async () => {
    primeMyAccount();
    mockApi.updateUserPreferences.mockResolvedValue({ data: { user: buildCurrentUser({ locale: undefined, timeFormat: undefined }) } });
    await openPreferences();

    choose('locale', '   ');
    choose('timeFormat', '');
    fireEvent.click(save());

    await waitFor(() => expect(lastPreferencesBody()).toEqual({ timezone: 'America/New_York', locale: null, timeFormat: null }));
  });

  it('says on the form why the API refused the save', async () => {
    primeMyAccount();
    mockApi.updateUserPreferences.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Preferences could not be saved.' } },
    });
    await openPreferences();

    choose('timeFormat', '24H');
    fireEvent.click(save());

    expect(await screen.findByTestId('my-account-preferences-message')).toHaveTextContent('Something went wrong. Please try again.');
  });
});
