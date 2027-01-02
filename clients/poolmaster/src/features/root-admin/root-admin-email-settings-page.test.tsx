import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { zEmailConfig } from '@poolmaster/contract/sdk/schemas';
import { Link, Route, Routes } from 'react-router';
import type { SettingsGroup } from '@/lib/api';
import { dismissAllToasts, Toaster } from '@/features/shared/ui';
import { DataMemoryRouter } from '@/test/data-memory-router';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminEmailSettingsPage } from './root-admin-email-settings-page';

const mocks = vi.hoisted(() => ({ getSettingsGroup: vi.fn(), updateSettingsGroup: vi.fn() }));

bindApiMocks(mocks);

const ADMIN = { id: '6f7c1c55-58a4-4bd4-8a2a-0b8e3f1f4a01', name: 'Ada Admin' };
const SAVED_AT = '2026-11-18T12:00:00.000Z';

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
  source: 'stored',
  updatedAt: SAVED_AT,
  updatedBy: ADMIN,
  value: EMAIL_DEFAULTS,
  defaults: EMAIL_DEFAULTS,
};

const ID = 'root-admin-email-settings';

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <DataMemoryRouter initialEntries={['/manage/notifications/email-settings']}>
        <Routes>
          <Route element={<RootAdminEmailSettingsPage />} path="/manage/notifications/email-settings" />
          <Route element={<Link data-testid="notifications" to="/manage/notifications/email-settings">Email settings</Link>} path="/manage/notifications" />
        </Routes>
        <Toaster />
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

async function field(key: string) {
  return screen.findByTestId(`${ID}-${key}`);
}

async function type(key: string, value: string) {
  const input = await field(key);
  await userEvent.clear(input);
  if (value !== '') await userEvent.type(input, value);
}

async function save() {
  await userEvent.click(screen.getByTestId(`${ID}-save`));
}

function saved(call = 0) {
  return z.object({ body: z.object({ value: zEmailConfig, expectedUpdatedAt: z.string().nullable() }) }).parse(mocks.updateSettingsGroup.mock.calls[call]?.[0]).body;
}

describe('RootAdminEmailSettingsPage', () => {
  beforeEach(() => {
    mocks.getSettingsGroup.mockResolvedValue({ data: DEFAULT_EMAIL });
    mocks.updateSettingsGroup.mockImplementation(({ body }: { body: { value: typeof EMAIL_DEFAULTS } }) => Promise.resolve({ data: { ...DEFAULT_EMAIL, value: body.value } }));
  });

  afterEach(() => {
    mocks.getSettingsGroup.mockReset();
    mocks.updateSettingsGroup.mockReset();
    dismissAllToasts();
  });

  it('starts from the saved settings, the allowed recipients one to a line and the reminder hours with commas', async () => {
    mocks.getSettingsGroup.mockResolvedValue({ data: { ...DEFAULT_EMAIL, value: { ...EMAIL_DEFAULTS, allowedRecipients: ['a@gmail.com', '@b.com'] } } });
    renderPage();

    expect(await field('enabled')).toBeChecked();
    expect(await field('allowedRecipients')).toHaveValue('a@gmail.com\n@b.com');
    expect(await field('entryReminderHours')).toHaveValue('48, 24, 3');
    expect(await field('sendRatePerSecond')).toHaveValue('10');
    expect(await field('weeklyDigestHour')).toHaveValue('3');
  });

  it('saves every setting against the version it opened with, keeping each email\'s own switch, and goes back to Notifications', async () => {
    renderPage();

    await userEvent.click(await field('enabled'));
    await type('allowedRecipients', 'Derek+Alice@Gmail.com{Enter}{Enter}  @simulator.amazonses.com  ');
    await type('sendRatePerSecond', '5');
    await type('entryReminderHours', '72, 24, 2');
    await type('manualEntryReminderWaitHours', '48');
    await type('standingsBufferMinutes', '45');
    await type('rescheduleNoticeGapHours', '12');
    await type('weeklyDigestHour', '5');
    await save();

    expect(await screen.findByTestId('notifications')).toBeInTheDocument();
    expect(saved()).toEqual({
      expectedUpdatedAt: SAVED_AT,
      value: {
        enabled: false,
        allowedRecipients: ['Derek+Alice@Gmail.com', '@simulator.amazonses.com'],
        sendRatePerSecond: 5,
        entryReminderHours: [72, 24, 2],
        manualEntryReminderWaitHours: 48,
        standingsBufferMinutes: 45,
        rescheduleNoticeGapHours: 12,
        weeklyDigestHour: 5,
        templates: EMAIL_DEFAULTS.templates,
      },
    });
  });

  it('says what switching email off does as soon as the box is cleared', async () => {
    renderPage();

    await userEvent.click(await field('enabled'));

    expect(screen.getByText(/No system email is sent:/)).toBeInTheDocument();
  });

  it('quotes the "Only send to" line that is not an address or @domain, and counts the others, sending nothing', async () => {
    renderPage();

    await type('allowedRecipients', 'ok@example.com{Enter}not an address{Enter}gmail.com');
    await save();

    expect(await within(screen.getByTestId(`${ID}-form`)).findByText('"not an address" and 1 more are not valid.')).toBeInTheDocument();
    expect(mocks.updateSettingsGroup).not.toHaveBeenCalled();
  });

  it.each([
    ['sendRatePerSecond', '0', /Emails a second must be at least 1/],
    ['standingsBufferMinutes', '300', /Standings email delay must be at most 240/],
    ['weeklyDigestHour', '24', /Weekly digest hour must be at most 23/],
    ['entryReminderHours', '48, soon', /soon is not a whole number/],
  ])('refuses %s of "%s", sending nothing', async (key, value, words) => {
    renderPage();

    await type(key, value);
    await save();

    expect(await within(screen.getByTestId(`${ID}-form`)).findByText(words)).toBeInTheDocument();
    expect(mocks.updateSettingsGroup).not.toHaveBeenCalled();
  });

  it('saves settings nobody has saved yet as having no version', async () => {
    mocks.getSettingsGroup.mockResolvedValue({ data: { ...DEFAULT_EMAIL, source: 'defaults', updatedAt: null, updatedBy: null } });
    renderPage();

    await type('sendRatePerSecond', '5');
    await save();

    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(1));
    expect(saved().expectedUpdatedAt).toBeNull();
  });

  it('opened again right after a save, waits for the saved settings and saves against their version', async () => {
    renderPage();
    await type('sendRatePerSecond', '5');
    let answer: (response: { data: SettingsGroup }) => void = () => undefined;
    mocks.getSettingsGroup.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await save();

    await userEvent.click(await screen.findByTestId('notifications'));
    expect(await screen.findByTestId(`${ID}-latest-loading`)).toBeInTheDocument();
    answer({ data: { ...DEFAULT_EMAIL, updatedAt: '2026-11-19T12:00:00.000Z', value: { ...EMAIL_DEFAULTS, sendRatePerSecond: 5 } } });

    expect(await field('sendRatePerSecond')).toHaveValue('5');
    await type('standingsBufferMinutes', '45');
    await save();
    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(2));
    expect(saved(1)).toMatchObject({ expectedUpdatedAt: '2026-11-19T12:00:00.000Z', value: { sendRatePerSecond: 5, standingsBufferMinutes: 45 } });
  });

  it('stays on the form and says why when someone else saved first, still naming the version it opened with', async () => {
    mocks.updateSettingsGroup.mockResolvedValue({ error: { error: { code: 'SETTINGS_CONFLICT', kind: 'CONFLICT', message: 'Saved since.' } }, status: 409 });
    renderPage();

    await type('sendRatePerSecond', '5');
    mocks.getSettingsGroup.mockResolvedValue({ data: { ...DEFAULT_EMAIL, updatedAt: '2026-11-19T12:00:00.000Z' } });
    await save();
    expect(await screen.findByText(/Someone else saved these settings first/)).toBeInTheDocument();
    await waitFor(() => expect(mocks.getSettingsGroup).toHaveBeenCalledTimes(2));
    await save();

    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(2));
    expect(saved(1).expectedUpdatedAt).toBe(SAVED_AT);
    expect(screen.queryByTestId('notifications')).not.toBeInTheDocument();
  });

  it('shows an error, not an empty form, when the settings cannot be read', async () => {
    mocks.getSettingsGroup.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'down' } }, status: 500 });
    renderPage();

    expect(await screen.findByTestId('root-admin-email-settings-page-error')).toBeInTheDocument();
    expect(screen.queryByTestId(`${ID}-save`)).not.toBeInTheDocument();
  });
});
