import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContestDetailDto, ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { apiSuccess } from '@/features/leagues/test/fixtures';
import { OpenContestFromListDialog } from './open-contest-from-list-dialog';
import { buildContest, buildManagedContest, buildSportEvent } from './test/contest-admin-fixtures';

const getContestMock = vi.fn();
const getEventMock = vi.fn();
const getContestConfigurationMock = vi.fn();
const openContestMock = vi.fn();

bindApiMocks({
  getContest: getContestMock,
  getEvent: getEventMock,
  getContestConfiguration: getContestConfigurationMock,
  openContest: openContestMock,
});

function renderDialog(contest: ContestDetailDto = buildContest(), open = true) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <OpenContestFromListDialog contest={contest} onOpenChange={() => undefined} open={open} />
    </QueryClientProvider>,
  );
}

/** The reads the open dialog makes: the contest whole (the list's row names no event), its first event, and its own readiness. */
function primeEvent(overrides: Partial<SportEventDto> = {}, managed: Partial<ContestManagementDetailDto> = {}) {
  getContestMock.mockResolvedValue(apiSuccess({ contest: buildContest() }));
  getEventMock.mockResolvedValue(apiSuccess({ event: buildSportEvent(overrides) }));
  getContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest(managed) }));
}

describe('OpenContestFromListDialog', () => {
  afterEach(() => {
    for (const mock of [getContestMock, getEventMock, getContestConfigurationMock, openContestMock]) {
      mock.mockReset();
    }
  });

  it('reads nothing while it is closed', () => {
    primeEvent();
    renderDialog(buildContest(), false);

    expect(getContestMock).not.toHaveBeenCalled();
    expect(getEventMock).not.toHaveBeenCalled();
    expect(getContestConfigurationMock).not.toHaveBeenCalled();
  });

  it('shows the contest page\'s readiness checks under the question and lets a ready contest open', async () => {
    primeEvent();
    openContestMock.mockResolvedValue(apiSuccess({ contest: buildContest({ status: 'OPEN' }) }));
    renderDialog();

    const checks = await screen.findByTestId('contest-open-readiness-checks');
    expect(within(checks).getByTestId('contest-open-readiness-field')).toHaveTextContent('89 golfers in 6 tiers');
    expect(within(checks).getByTestId('contest-open-readiness-can-open')).toHaveAttribute('data-met', 'true');
    expect(getEventMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1' } }));

    await userEvent.click(screen.getByTestId('contest-open-confirm'));
    await waitFor(() => expect(openContestMock).toHaveBeenCalled());
  });

  it('holds Open while the API says the event is not released, in its words, judging nothing from the event read', async () => {
    primeEvent({}, { openBlockedBy: 'EVENT_NOT_RELEASED' });
    renderDialog();

    expect(await screen.findByTestId('contest-open-readiness-can-open')).toHaveAttribute('data-met', 'false');
    expect(screen.getByTestId('contest-open-readiness-can-open')).toHaveTextContent('Waiting for the event to be released');
    expect(screen.queryByTestId('contest-open-readiness-field')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-open-confirm')).toBeDisabled();
  });

  it('lets Open be tried when the event read says it waits but the API says the contest can open: the API\'s rule is the one shown', async () => {
    primeEvent({ readinessStatus: 'NOT_RELEASED', contestEligible: false });
    renderDialog();

    expect(await screen.findByTestId('contest-open-readiness-can-open')).toHaveAttribute('data-met', 'true');
    expect(screen.getByTestId('contest-open-confirm')).toBeEnabled();
  });

  it('holds Open while the API says the contest\'s first-round teams are still to be decided, in its words', async () => {
    primeEvent({}, { openBlockedBy: 'FIELD_NOT_DECIDED' });
    renderDialog();

    expect(await screen.findByTestId('contest-open-readiness-can-open')).toHaveAttribute('data-met', 'false');
    expect(screen.getByTestId('contest-open-readiness-can-open')).toHaveTextContent('Waiting for the games before it to decide its teams');
    expect(screen.getByTestId('contest-open-confirm')).toBeDisabled();
  });

  it('holds Open while the checks load', () => {
    getContestMock.mockResolvedValue(apiSuccess({ contest: buildContest() }));
    getEventMock.mockReturnValue(new Promise(() => undefined));
    renderDialog();

    expect(screen.getByTestId('contest-open-readiness-loading')).toBeInTheDocument();
    expect(screen.getByTestId('contest-open-confirm')).toBeDisabled();
  });

  it('says the checks could not be read, offers to try again, and still lets the server decide', async () => {
    getContestMock.mockResolvedValue(apiSuccess({ contest: buildContest() }));
    getEventMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } } });
    getContestConfigurationMock.mockResolvedValue(apiSuccess({ contest: buildManagedContest() }));
    renderDialog();

    expect(await screen.findByTestId('contest-open-readiness-error')).toHaveTextContent('We couldn\'t check whether this contest is ready.');
    expect(screen.getByTestId('contest-open-confirm')).toBeEnabled();

    primeEvent();
    await userEvent.click(within(screen.getByTestId('contest-open-readiness-error')).getByRole('button'));
    expect(await screen.findByTestId('contest-open-readiness-checks')).toBeInTheDocument();
  });
});
