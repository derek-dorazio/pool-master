import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ContestType } from '@poolmaster/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { Toaster } from '@/features/shared/ui';
import { SquaresBoxLimitDialog } from './squares-box-limit-dialog';

const { mockLogger, updateContestConfigurationMock } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return { mockLogger: logger, updateContestConfigurationMock: vi.fn() };
});

bindApiMocks({ updateContestConfiguration: updateContestConfigurationMock });

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

function renderDialog() {
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <SquaresBoxLimitDialog
        contestId="contest-1"
        fixedEntryLimit={1}
        leagueId="league-1"
        maxBoxes={100}
        onOpenChange={onOpenChange}
        open
        rules={{ contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 }}
      />
      <Toaster />
    </QueryClientProvider>,
  );
  return { onOpenChange };
}

function typeLimit(value: string) {
  fireEvent.change(screen.getByTestId('box-limit-input'), { target: { value } });
}

describe('SquaresBoxLimitDialog', () => {
  afterEach(() => {
    updateContestConfigurationMock.mockReset();
    vi.clearAllMocks();
  });

  it('sends the rules with the new limit and the fixed entry limit, then closes', async () => {
    updateContestConfigurationMock.mockResolvedValue({ data: { contest: {} } });
    const { onOpenChange } = renderDialog();

    typeLimit('5');
    fireEvent.click(screen.getByTestId('box-limit-dialog-confirm'));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Boxes per team saved');
    expect(updateContestConfigurationMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1', contestId: 'contest-1' },
      body: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: 1 },
    }));
  });

  it('keeps Save off while the box is empty', () => {
    renderDialog();

    typeLimit(' ');

    expect(screen.getByTestId('box-limit-dialog-confirm')).toBeDisabled();
  });

  it('stays open with the API\'s refusal, logged as a warning', async () => {
    updateContestConfigurationMock.mockResolvedValue({ error: { error: { code: 'CONTEST_RULES_INVALID', message: 'Pick 1 to 100 boxes.' } }, status: 400 });
    const { onOpenChange } = renderDialog();

    typeLimit('500');
    fireEvent.click(screen.getByTestId('box-limit-dialog-confirm'));

    await waitFor(() => expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'contest.boxLimit.failed' }), expect.any(String)));
    expect(screen.getByTestId('box-limit-dialog')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('logs a failure that is not an API refusal as unexpected and shows an error', async () => {
    // A mock that answers nothing stands for a request that never got a response.
    updateContestConfigurationMock.mockResolvedValue(undefined);
    renderDialog();

    fireEvent.click(screen.getByTestId('box-limit-dialog-confirm'));

    await waitFor(() => expect(mockLogger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'contest.boxLimit.failed' }), expect.any(String)));
    expect(await screen.findByTestId('box-limit-dialog-error')).toBeInTheDocument();
  });

  it('on cancel clears the typed limit and the failure, and closes', async () => {
    updateContestConfigurationMock.mockResolvedValue(undefined);
    const { onOpenChange } = renderDialog();
    typeLimit('7');
    fireEvent.click(screen.getByTestId('box-limit-dialog-confirm'));
    await screen.findByTestId('box-limit-dialog-error');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('box-limit-input')).toHaveValue(10);
    expect(screen.queryByTestId('box-limit-dialog-error')).not.toBeInTheDocument();
  });
});
