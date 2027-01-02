import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OptionalEmailCategory } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { getShownToasts } from '@/lib/toast-store';
import { mockApi } from '@/test/msw-api';
import { buildEmailPreferences, primeMyAccount, renderMyAccount } from '@/test/my-account-harness';

function preferencesWith(category: OptionalEmailCategory, enabled: boolean) {
  return buildEmailPreferences({
    preferences: Object.values(OptionalEmailCategory).map((each) => ({ category: each, enabled: each === category ? enabled : true })),
  });
}

describe('My account › Email notifications', () => {
  it('shows one named switch per category, each on or off as the API reports it', async () => {
    primeMyAccount();
    mockApi.getUserEmailPreferences.mockResolvedValue({ data: preferencesWith(OptionalEmailCategory.LIVE_STANDINGS, false) });

    renderMyAccount('/my-account/emails');

    const section = within(await screen.findByTestId('my-account-notifications'));
    expect(await section.findAllByRole('switch')).toHaveLength(Object.values(OptionalEmailCategory).length);
    expect(section.getByRole('switch', { name: 'Live standings' })).not.toBeChecked();
    expect(section.getByRole('switch', { name: 'Results' })).toBeChecked();
  });

  it('keeps how each category and the section work behind (?) tips, not sentences on the page', async () => {
    primeMyAccount();

    renderMyAccount('/my-account/emails');

    await screen.findByTestId('my-account-notifications-RESULTS');
    expect(screen.getByTestId('my-account-notifications-RESULTS-help')).toBeInTheDocument();
    expect(screen.getByTestId('my-account-notifications-help')).toBeInTheDocument();
    expect(screen.queryByText('Final standings and winners when a contest ends.')).not.toBeInTheDocument();
  });

  it('turns a category off the moment it is flipped, saves it for the member\'s own account and keeps the answer', async () => {
    primeMyAccount();
    let answer: (value: { data: unknown }) => void = () => undefined;
    mockApi.updateUserEmailPreference.mockReturnValue(new Promise<{ data: unknown }>((resolve) => { answer = resolve; }));

    renderMyAccount('/my-account/emails');

    const results = await screen.findByRole('switch', { name: 'Results' });
    fireEvent.click(results);

    // It shows off straight away, before the answer comes back.
    await waitFor(() => expect(results).toHaveAttribute('aria-checked', 'false'));
    expect(results).toHaveAttribute('aria-busy', 'true');
    // The answer is the whole set, so the other switches wait for it.
    expect(screen.getByRole('switch', { name: 'Live standings' })).toHaveAttribute('aria-disabled', 'true');
    expect(mockApi.updateUserEmailPreference).toHaveBeenCalledWith(expect.objectContaining({
      path: { userId: 'me' },
      body: { category: OptionalEmailCategory.RESULTS, enabled: false },
    }));
    answer({ data: preferencesWith(OptionalEmailCategory.RESULTS, false) });
    expect(await screen.findByText('Saved')).toBe(screen.getByTestId('my-account-notifications-RESULTS-saved'));
    expect(results).not.toHaveAttribute('aria-busy');
    expect(results).not.toBeChecked();
    expect(getShownToasts()).toEqual([]);
    expect(mockApi.getUserEmailPreferences).toHaveBeenCalledTimes(1);
  });

  it('puts the switch back and says why when saving a flip fails', async () => {
    primeMyAccount();
    mockApi.updateUserEmailPreference.mockResolvedValue({
      error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'We could not save that right now.' } },
    });

    renderMyAccount('/my-account/emails');

    const results = await screen.findByRole('switch', { name: 'Results' });
    fireEvent.click(results);

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Something went wrong. Please try again.');
    expect(results).toBeChecked();
  });

  it('says the email settings could not load, in red with Try again, and shows the switches once Try again succeeds', async () => {
    primeMyAccount();
    mockApi.getUserEmailPreferences
      .mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Email settings are unavailable.' } }, status: 500 })
      .mockResolvedValue({ data: buildEmailPreferences() });

    renderMyAccount('/my-account/emails');

    const error = await screen.findByTestId('my-account-notifications-error');
    expect(error).toHaveTextContent(displayString('page.account.notificationsWeCouldNot2'));
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('switch', { name: 'Results' })).toBeVisible();
  });
});
