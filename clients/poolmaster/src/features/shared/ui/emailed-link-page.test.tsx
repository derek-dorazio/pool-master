import { zPasswordResetConfirmRequest } from '@poolmaster/contract/sdk/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmPasswordResetMutation, undoEmailChangeMutation } from '@/lib/api';
import { apiStep } from '@/lib/api-writes';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { bindApiMocks } from '@/test/msw-api';
import { actionOf } from './action-of';
import { EmailedLinkPage } from './emailed-link-page';
import { FormPage } from './form-page';
import { StatusPage } from './status-page';
import { Toaster } from './toaster';

const { confirmMock, undoMock } = vi.hoisted(() => ({ confirmMock: vi.fn(), undoMock: vi.fn() }));

bindApiMocks({ confirmPasswordReset: confirmMock, undoEmailChange: undoMock });

const resetStep = apiStep(confirmPasswordResetMutation, { invalidates: () => [], log: { feature: 'test', action: 'reset' } });
const undoStep = apiStep(undoEmailChangeMutation, { invalidates: () => [], log: { feature: 'test', action: 'undo' } });

const DEAD = { error: { error: { code: 'PASSWORD_RESET_LINK_INVALID', kind: 'INVALID_LINK', message: 'Dead link' } } };
const OTHER = { error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } };

function renderPage(token: string | null, children: (token: string) => ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>
      <DataMemoryRouter>
        <EmailedLinkPage deadLink={{ kind: 'expired', testId: 'dead', title: 'This link has expired' }} token={token}>
          {children}
        </EmailedLinkPage>
        <Toaster />
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

const form = (token: string) => (
  <FormPage
    cancelTo="/"
    fields={(field) => [field.password('newPassword', { label: 'New password', autoComplete: 'new-password' })]}
    request={(body) => ({ body: { ...body, token } })}
    schema={zPasswordResetConfirmRequest.pick({ newPassword: true })}
    submits="Set new password"
    testId="reset"
    then={() => undefined}
    title="Choose a new password"
    values={{ newPassword: '' }}
    write={resetStep}
  />
);

const button = (token: string) => (
  <StatusPage
    action={actionOf.runs({ label: 'Put my address back', testId: 'undo', action: { write: undoStep, request: { body: { token } } } })}
    kind="confirm"
    title="Put your email address back"
  />
);

function submitForm() {
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'Recovered-Pass2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Set new password' }));
}

describe('EmailedLinkPage', () => {
  beforeEach(() => {
    confirmMock.mockReset();
    undoMock.mockReset();
  });

  it('draws the dead-link page in place of the content when the link carries no token', () => {
    renderPage(null, form);

    expect(screen.getByRole('heading', { name: 'This link has expired' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set new password' })).not.toBeInTheDocument();
  });

  it('turns into the dead-link page, with the keyboard on its title, when a form save is refused as a dead link', async () => {
    confirmMock.mockResolvedValue(DEAD);
    renderPage('t', form);

    submitForm();

    const title = await screen.findByRole('heading', { name: 'This link has expired' });
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Set new password' })).not.toBeInTheDocument();
  });

  it('turns into the dead-link page and says nothing else when a button press is refused as a dead link', async () => {
    undoMock.mockResolvedValue(DEAD);
    renderPage('t', button);

    fireEvent.click(screen.getByRole('button', { name: 'Put my address back' }));

    const title = await screen.findByRole('heading', { name: 'This link has expired' });
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.queryByTestId('app-toast')).not.toBeInTheDocument();
  });

  it('keeps the form, with the reason, when a save is refused for anything else', async () => {
    confirmMock.mockResolvedValue(OTHER);
    renderPage('t', form);

    submitForm();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set new password' })).toBeInTheDocument();
  });

  it('keeps the button, with the reason in the card above it, when a press is refused for anything else', async () => {
    undoMock.mockResolvedValue(OTHER);
    renderPage('t', button);

    fireEvent.click(screen.getByRole('button', { name: 'Put my address back' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('app-toast')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Put my address back' })).toBeInTheDocument();
  });

  it('takes the last reason away on the next press', async () => {
    undoMock.mockResolvedValueOnce(OTHER).mockReturnValue(new Promise(() => undefined));
    renderPage('t', button);
    fireEvent.click(screen.getByRole('button', { name: 'Put my address back' }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'Put my address back' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
