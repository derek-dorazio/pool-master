import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsGroup, SystemEmailDto, UserDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { AuthContext } from '@/features/auth/auth-context';
import { dismissAllToasts, Toaster } from '@/features/shared/ui';
import { RootAdminNotificationsPage } from './root-admin-notifications-page';

const {
  getSettingsGroupMock,
  getSystemEmailLatestSendMock,
  listSystemEmailsMock,
  sendSystemEmailLatestSendToMeMock,
  sendTestEmailMock,
  updateSettingsGroupMock,
} = vi.hoisted(() => ({
  getSettingsGroupMock: vi.fn(),
  getSystemEmailLatestSendMock: vi.fn(),
  listSystemEmailsMock: vi.fn(),
  sendSystemEmailLatestSendToMeMock: vi.fn(),
  sendTestEmailMock: vi.fn(),
  updateSettingsGroupMock: vi.fn(),
}));

bindApiMocks({
  getSettingsGroup: getSettingsGroupMock,
  getSystemEmailLatestSend: getSystemEmailLatestSendMock,
  listSystemEmails: listSystemEmailsMock,
  sendSystemEmailLatestSendToMe: sendSystemEmailLatestSendToMeMock,
  sendTestEmail: sendTestEmailMock,
  updateSettingsGroup: updateSettingsGroupMock,
});

const ADMIN = { id: '6f7c1c55-58a4-4bd4-8a2a-0b8e3f1f4a01', name: 'Ada Admin' };

const ME: UserDto = {
  id: ADMIN.id,
  email: 'ada@example.com',
  username: 'ada',
  firstName: 'Ada',
  lastName: 'Admin',
  status: 'ACTIVE',
  name: 'Ada Admin',
  isRootAdmin: true,
  accountLimit: null,
  canInactivate: true,
  canReactivate: false,
  canDelete: false,
  displayTimeZone: 'America/New_York',
  displayLocale: 'en-US',
};

const EMAIL_DEFAULTS = {
  enabled: true,
  allowedRecipients: [] as string[],
  sendRatePerSecond: 10,
  entryReminderHours: [48, 24, 3],
  manualEntryReminderWaitHours: 24,
  standingsBufferMinutes: 30,
  rescheduleNoticeGapHours: 24,
  weeklyDigestHour: 3,
  templates: {
    LEAGUE_MEMBER_INVITE: true,
    LEAGUE_JOIN_SUCCESS: true,
    CONTEST_ENTRY_COMPLETED: true,
    CONTEST_STARTED_SUMMARY: true,
    CONTEST_ENTRY_REMINDER: true,
    CONTEST_ENTRY_REMINDER_SEND: true,
    CONTEST_OPENED: true,
    CONTEST_STANDINGS: true,
    CONTEST_RESULTS: true,
    CONTEST_EVENT_CHANGED: true,
    CONTEST_RESULTS_CORRECTED: true,
    EVENT_COMING_UP: true,
    EVENT_READY_FOR_CONTESTS: true,
    EVENT_WEEKLY_DIGEST: true,
    LEAGUE_MEMBER_JOINED: true,
    CONTEST_EXPANDED: true,
    LEAGUE_PLAN_PREVIEW_ENDING: true,
    CONTEST_NOT_OPEN: true,
    EVENT_STILL_DRAFT: true,
    SLOT_RESETTLED_AUTOMATICALLY: true,
    SQUAD_OWNER_INVITE: true,
    SQUAD_OWNER_ADDED: true,
    YEAR_IN_REVIEW: true,
  },
};

const DEFAULT_EMAIL: SettingsGroup = {
  key: 'EMAIL_CONFIG',
  title: 'Email',
  description: 'Whether system email is sent, which emails, and who it may go to.',
  source: 'defaults',
  updatedAt: null,
  updatedBy: null,
  value: EMAIL_DEFAULTS,
  defaults: EMAIL_DEFAULTS,
};

const RESULTS: SystemEmailDto = {
  templateKey: 'CONTEST_RESULTS',
  planFeature: 'EMAIL_CONTEST_RESULTS',
  planStartsAt: 'FREE',
  status: 'ON',
  sentLast30Days: 42,
  lastSentAt: '2026-11-18T12:00:00.000Z',
  previewSentAt: '2026-11-18T12:00:00.000Z',
};

const STANDINGS_OFF: SystemEmailDto = {
  templateKey: 'CONTEST_STANDINGS',
  planFeature: 'EMAIL_CONTEST_STANDINGS',
  planStartsAt: 'PRO',
  status: 'OFF',
  sentLast30Days: 0,
  lastSentAt: null,
  previewSentAt: null,
};

const PASSWORD_RESET: SystemEmailDto = {
  templateKey: 'PASSWORD_RESET',
  planFeature: null,
  planStartsAt: null,
  status: 'ALWAYS_ON',
  sentLast30Days: 3,
  lastSentAt: '2026-11-17T09:00:00.000Z',
  previewSentAt: null,
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={{ isAuthenticated: true, isLoading: false, isRootAdmin: true, user: ME, clearSession: () => Promise.resolve() }}>
        <MemoryRouter>
          <RootAdminNotificationsPage />
          <Toaster />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

async function openRow(templateKey: string) {
  const row = await screen.findByTestId(`root-admin-system-emails-row-${templateKey}`);
  fireEvent.click(within(row).getByTestId('data-grid-row-opens-dialog'));
}

/** Opens the form that turns an email on or off. */
async function openEmail(templateKey: string) {
  await openRow(templateKey);
  return screen.findByTestId('root-admin-system-email-dialog');
}

/** Opens a row's "⋯" and presses one of its actions. */
async function pressRowAction(templateKey: string, action: 'preview' | 'send-to-me') {
  const row = await screen.findByTestId(`root-admin-system-emails-row-${templateKey}`);
  await userEvent.click(within(row).getByTestId(`root-admin-system-emails-actions-${templateKey}`));
  await userEvent.click(await screen.findByTestId(`root-admin-system-emails-${action}-${templateKey}`));
}

function footerButtons(dialog: HTMLElement): string[] {
  return within(dialog).getAllByRole('button').map((button) => button.textContent).filter((text) => text !== '' && text !== 'Close dialog');
}

beforeEach(() => {
  getSettingsGroupMock.mockReset();
  getSystemEmailLatestSendMock.mockReset();
  listSystemEmailsMock.mockReset();
  sendSystemEmailLatestSendToMeMock.mockReset();
  sendTestEmailMock.mockReset();
  updateSettingsGroupMock.mockReset();
  getSettingsGroupMock.mockResolvedValue({ data: DEFAULT_EMAIL });
  listSystemEmailsMock.mockResolvedValue({ data: { emails: [RESULTS, STANDINGS_OFF, PASSWORD_RESET] } });
});

afterEach(() => {
  dismissAllToasts();
});

describe('Notifications page: the list of emails', () => {
  it('lists each system email with its name, audience, when it goes, plan, status and sends of the last 30 days', async () => {
    renderPage();

    const results = within(await screen.findByTestId('root-admin-system-emails-row-CONTEST_RESULTS'));
    expect(results.getByText('Final results')).toBeInTheDocument();
    expect(results.getByText('Members')).toBeInTheDocument();
    expect(results.getByText('A contest is settled')).toBeInTheDocument();
    expect(results.getByText('Free')).toBeInTheDocument();
    expect(results.getByText('On')).toBeInTheDocument();
    expect(results.getByText('42')).toBeInTheDocument();
    const reset = within(screen.getByTestId('root-admin-system-emails-row-PASSWORD_RESET'));
    expect(reset.getByText('Every plan')).toBeInTheDocument();
    expect(reset.getByText('Always on')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-system-emails-row-CONTEST_STANDINGS')).getByText('Off')).toBeInTheDocument();
  });

  it('shows an error state, not sample rows, when the emails cannot load', async () => {
    listSystemEmailsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'down' } }, status: 500 });
    renderPage();

    expect(await screen.findByTestId('root-admin-system-emails-error')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-system-emails-row-CONTEST_RESULTS')).not.toBeInTheDocument();
  });
});

describe('Notifications page: turning an email on or off', () => {
  it('switches the email off in the email settings, sending the version it was read at', async () => {
    getSettingsGroupMock.mockResolvedValue({ data: { ...DEFAULT_EMAIL, source: 'stored', updatedAt: '2026-11-18T12:00:00.000Z', updatedBy: ADMIN } });
    updateSettingsGroupMock.mockImplementation(({ body }: { body: { value: typeof EMAIL_DEFAULTS } }) => Promise.resolve({
      data: { ...DEFAULT_EMAIL, source: 'stored', updatedAt: '2026-11-19T13:00:00.000Z', updatedBy: ADMIN, value: body.value },
    }));
    renderPage();

    const dialog = await openEmail('CONTEST_RESULTS');
    const status = within(dialog).getByTestId('root-admin-system-email-on');
    expect(status).toBeChecked();
    fireEvent.click(status);
    fireEvent.click(within(dialog).getByTestId('root-admin-system-email-save'));

    await waitFor(() => expect(screen.queryByTestId('root-admin-system-email-dialog')).not.toBeInTheDocument());
    expect(updateSettingsGroupMock.mock.calls[0][0]).toEqual(expect.objectContaining({
      path: { key: 'EMAIL_CONFIG' },
      body: {
        key: 'EMAIL_CONFIG',
        expectedUpdatedAt: '2026-11-18T12:00:00.000Z',
        value: { ...EMAIL_DEFAULTS, templates: { ...EMAIL_DEFAULTS.templates, CONTEST_RESULTS: false } },
      },
    }));
  });

  it('shows the email as Off in the list once its switch is saved', async () => {
    updateSettingsGroupMock.mockResolvedValue({ data: DEFAULT_EMAIL });
    renderPage();
    const dialog = await openEmail('CONTEST_RESULTS');
    listSystemEmailsMock.mockResolvedValue({ data: { emails: [{ ...RESULTS, status: 'OFF' }, STANDINGS_OFF, PASSWORD_RESET] } });

    fireEvent.click(within(dialog).getByTestId('root-admin-system-email-on'));
    fireEvent.click(within(dialog).getByTestId('root-admin-system-email-save'));

    expect(await within(screen.getByTestId('root-admin-system-emails-row-CONTEST_RESULTS')).findByText('Off')).toBeInTheDocument();
  });

  it('says in the row\'s form that nothing is sent while all email is off', async () => {
    getSettingsGroupMock.mockResolvedValue({ data: { ...DEFAULT_EMAIL, value: { ...EMAIL_DEFAULTS, enabled: false } } });
    renderPage();

    const dialog = await openEmail('CONTEST_RESULTS');

    expect(dialog).toHaveTextContent('"Send system email" is off in Email settings, so no email is sent whatever its status.');
  });

  it('stays open and says why when someone else saved the settings first', async () => {
    updateSettingsGroupMock.mockResolvedValue({ error: { error: { code: 'SETTINGS_CONFLICT', kind: 'CONFLICT', message: 'Saved since.' } }, status: 409 });
    renderPage();

    const dialog = await openEmail('CONTEST_RESULTS');
    fireEvent.click(within(dialog).getByTestId('root-admin-system-email-on'));
    fireEvent.click(within(dialog).getByTestId('root-admin-system-email-save'));

    expect(await within(dialog).findByText('Someone else saved these settings first, so yours were not saved. Close this and open it again to see theirs.')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-system-email-dialog')).toBeInTheDocument();
  });

  it('opens an Always on email that has no send kept as a note, with nothing to change', async () => {
    renderPage();

    await openRow('PASSWORD_RESET');

    expect(await screen.findByTestId('root-admin-system-email-preview')).toHaveTextContent('None kept from the last 30 days.');
    expect(screen.queryByTestId('root-admin-system-email-dialog')).not.toBeInTheDocument();
    expect(getSystemEmailLatestSendMock).not.toHaveBeenCalled();
  });
});

describe('Notifications page: an email\'s latest send', () => {
  it('previews it from the row\'s menu, its HTML in a sandboxed frame', async () => {
    getSystemEmailLatestSendMock.mockResolvedValue({
      data: {
        templateKey: 'CONTEST_RESULTS',
        subject: 'Final results: Masters Pool',
        htmlBody: '<html><body><p>You finished 2nd</p></body></html>',
        sentAt: '2026-11-18T12:00:00.000Z',
        recipient: 'j•••@example.com',
      },
    });
    renderPage();

    await pressRowAction('CONTEST_RESULTS', 'preview');

    const preview = await screen.findByTestId('root-admin-system-email-preview');
    expect(preview).toHaveTextContent('Final results preview');
    expect(await within(preview).findByTestId('root-admin-system-email-preview-subject')).toHaveTextContent('Final results: Masters Pool');
    expect(within(preview).getByTestId('root-admin-system-email-preview-recipient')).toHaveTextContent('j•••@example.com');
    const frame = within(preview).getByTestId('root-admin-system-email-preview-frame');
    expect(frame).toHaveAttribute('sandbox', '');
    expect(frame).toHaveAttribute('srcdoc', '<html><body><p>You finished 2nd</p></body></html>');
    expect(footerButtons(preview)).toEqual(['Close']);
    expect(getSystemEmailLatestSendMock.mock.calls[0][0]).toEqual(expect.objectContaining({ path: { templateKey: 'CONTEST_RESULTS' } }));
  });

  it('sends the admin a copy of the latest send and says it is waiting to be sent', async () => {
    sendSystemEmailLatestSendToMeMock.mockResolvedValue({ data: { status: 'QUEUED', skipReason: null } });
    renderPage();

    await pressRowAction('CONTEST_RESULTS', 'send-to-me');

    expect(await screen.findByText('Waiting to be sent. Check your inbox in a few minutes.')).toBeInTheDocument();
    await waitFor(() => expect(listSystemEmailsMock).toHaveBeenCalledTimes(2));
    expect(sendSystemEmailLatestSendToMeMock.mock.calls[0][0]).toEqual(expect.objectContaining({ path: { templateKey: 'CONTEST_RESULTS' } }));
  });

  it('says why a copy was skipped, such as the admin\'s address not in "Only send to"', async () => {
    sendSystemEmailLatestSendToMeMock.mockResolvedValue({ data: { status: 'SKIPPED', skipReason: 'NOT_ALLOWED_IN_ENVIRONMENT' } });
    renderPage();

    await pressRowAction('CONTEST_RESULTS', 'send-to-me');

    expect(await screen.findByText('Not sent: the address is not in "Only send to", or is a reserved test domain.')).toBeInTheDocument();
  });

  it('offers neither Preview nor Send me this email for an email never sent', async () => {
    renderPage();

    const row = await screen.findByTestId('root-admin-system-emails-row-CONTEST_STANDINGS');

    expect(within(row).queryByTestId('root-admin-system-emails-actions-CONTEST_STANDINGS')).not.toBeInTheDocument();
  });
});

describe('Notifications page: the header', () => {
  it('says email is off and who last changed the settings, and leads to Email settings', async () => {
    getSettingsGroupMock.mockResolvedValue({
      data: { ...DEFAULT_EMAIL, source: 'stored', updatedAt: '2026-11-18T12:00:00.000Z', updatedBy: ADMIN, value: { ...EMAIL_DEFAULTS, enabled: false } },
    });
    renderPage();

    const header = await screen.findByTestId('root-admin-system-emails-header');
    await waitFor(() => expect(header).toHaveTextContent('Email is off'));
    expect(header).toHaveTextContent('Last changed by Ada Admin on');
    expect(screen.getByTestId('root-admin-email-settings-open')).toHaveAttribute('href', '/manage/notifications/email-settings');
  });

  it('Check delivery sends the test email to the admin\'s own address and says how it went', async () => {
    sendTestEmailMock.mockResolvedValue({ data: { status: 'SENT', skipReason: null, error: null } });
    renderPage();

    fireEvent.click(await screen.findByTestId('root-admin-check-delivery'));

    expect(await screen.findByText('Sent. Check your inbox in a minute.')).toBeInTheDocument();
    expect(sendTestEmailMock.mock.calls[0][0]).toEqual(expect.objectContaining({ body: { to: 'ada@example.com' } }));
  });

  it('Check delivery says when email is switched off', async () => {
    sendTestEmailMock.mockResolvedValue({ data: { status: 'SKIPPED', skipReason: 'EMAIL_DISABLED', error: null } });
    renderPage();

    fireEvent.click(await screen.findByTestId('root-admin-check-delivery'));

    expect(await screen.findByText('Not sent: "Send system email" is off. Turn it on in Email settings first.')).toBeInTheDocument();
  });

  it('Check delivery passes on what the email provider said about a failed send', async () => {
    sendTestEmailMock.mockResolvedValue({ data: { status: 'FAILED', skipReason: null, error: 'Email address is not verified.' } });
    renderPage();

    fireEvent.click(await screen.findByTestId('root-admin-check-delivery'));

    expect(await screen.findByText('Not sent. The email provider said: Email address is not verified.')).toBeInTheDocument();
  });
});
