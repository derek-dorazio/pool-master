import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { Toaster } from '@/features/shared/ui';
import { OpenContestAction } from './open-contest-action';

const { configurationMock, mockLogger, openContestMock } = vi.hoisted(() => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };
  logger.child.mockImplementation(() => logger);
  return { configurationMock: vi.fn(), mockLogger: logger, openContestMock: vi.fn() };
});

bindApiMocks({ getContestConfiguration: configurationMock, openContest: openContestMock });

/** The read the question asks before it offers Open: what, if anything, holds the release back. */
function answerReadiness(openBlockedBy: string | null) {
  configurationMock.mockResolvedValue({ data: { contest: { id: 'contest-1', openBlockedBy } } });
}

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

function renderAction() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <OpenContestAction contestId="contest-1" leagueId="league-1" />
      <Toaster />
    </QueryClientProvider>,
  );
}

async function confirmOpen() {
  fireEvent.click(screen.getByTestId('contest-open-to-league'));
  await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toBeEnabled());
  fireEvent.click(screen.getByTestId('contest-open-to-league-confirm'));
}

describe('OpenContestAction', () => {
  beforeEach(() => {
    answerReadiness(null);
  });

  afterEach(() => {
    configurationMock.mockReset();
    openContestMock.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  it('asks first, then opens the contest for its league, closes the dialog and says so in a toast', async () => {
    openContestMock.mockResolvedValue({ data: { contest: { id: 'contest-1', name: 'Masters Pool', status: 'OPEN' } } });

    renderAction();
    await confirmOpen();

    await waitFor(() => {
      expect(openContestMock).toHaveBeenCalledWith(
        expect.objectContaining({ path: { id: 'league-1', contestId: 'contest-1' } }),
      );
    });
    await waitFor(() => expect(screen.queryByTestId('contest-open-to-league-dialog')).not.toBeInTheDocument());
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Masters Pool is open to the league');
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'contest.open.succeeded' }),
      expect.any(String),
    );
  });

  it('keeps the dialog open with the release copy when the event has already started, and clears it on cancel', async () => {
    openContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_EVENT_ALREADY_STARTED', kind: 'CONFLICT', message: 'Event started.' } },
      status: 409,
    });

    renderAction();
    await confirmOpen();

    expect(await screen.findByTestId('contest-open-to-league-dialog-error')).toHaveTextContent(
      /event has already started, so it can no longer be opened/i,
    );
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'contest.open.failed' }),
      expect.any(String),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('contest-open-to-league-dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('contest-open-to-league'));
    await screen.findByTestId('contest-open-to-league-confirm');
    expect(screen.queryByTestId('contest-open-to-league-dialog-error')).not.toBeInTheDocument();
  });

  it('keeps the dialog open and logs an error, not a refusal, when the request never reaches the server', async () => {
    openContestMock.mockResolvedValue(undefined);

    renderAction();
    await confirmOpen();

    expect(await screen.findByTestId('contest-open-to-league-dialog-error')).toBeInTheDocument();
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'contest.open.failed' }),
      expect.any(String),
    );
  });

  it('stays open on Escape while the contest is still being opened', async () => {
    openContestMock.mockReturnValue(new Promise(() => undefined));

    renderAction();
    await confirmOpen();
    await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toHaveAttribute('aria-busy', 'true'));
    await userEvent.keyboard('{Escape}');

    expect(screen.getByTestId('contest-open-to-league-dialog')).toBeInTheDocument();
  });

  it('says what holds the release back, in the API\'s own reason, and does not offer Open until nothing does', async () => {
    answerReadiness('FIELD_NOT_LOADED');

    renderAction();
    fireEvent.click(screen.getByTestId('contest-open-to-league'));

    expect(await screen.findByTestId('contest-open-to-league-not-offered')).not.toBeEmptyDOMElement();
    expect(screen.getByTestId('contest-open-to-league-confirm')).toBeDisabled();
    expect(openContestMock).not.toHaveBeenCalled();
  });

  it('asks the API again each time the question opens, so a contest that became ready can be opened', async () => {
    answerReadiness('FIELD_NOT_LOADED');
    renderAction();
    fireEvent.click(screen.getByTestId('contest-open-to-league'));
    await screen.findByTestId('contest-open-to-league-not-offered');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('contest-open-to-league-dialog')).not.toBeInTheDocument());

    answerReadiness(null);
    fireEvent.click(screen.getByTestId('contest-open-to-league'));

    await waitFor(() => expect(screen.getByTestId('contest-open-to-league-confirm')).toBeEnabled());
    expect(screen.queryByTestId('contest-open-to-league-not-offered')).not.toBeInTheDocument();
    expect(configurationMock).toHaveBeenCalledTimes(2);
  });
});
