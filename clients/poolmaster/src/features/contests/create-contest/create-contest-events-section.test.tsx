import { ContestType } from '@poolmaster/contract';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContestEventListResponse } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { CreateContestEventsSection } from './create-contest-events-section';

const { listContestEventsMock } = vi.hoisted(() => ({ listContestEventsMock: vi.fn() }));

bindApiMocks({ listContestEvents: listContestEventsMock });

const MASTERS = '62000000-0000-4000-8000-000000000001';
const HERITAGE = '62000000-0000-4000-8000-000000000002';
const LPGA = { name: 'LPGA Tour', sportLeagueId: '61000000-0000-4000-8000-000000000002' };

const event = (sportEventId: string, name: string, startDate: string) => ({ sportEventId, name, weekName: null, startDate, contestTypes: [{ contestType: ContestType.TIERED, runningContestIds: [] }] });

/** Nothing to set up on, with no time ahead to be read again at. */
const NOTHING: ContestEventListResponse = { answeredAt: '2026-04-01T12:00:00.000Z', checkAgainAt: null, groups: [], comingSoonWithinWeeks: 4, nextLaterStartDate: null };

const LISTED: ContestEventListResponse = {
  ...NOTHING,
  groups: [
    { group: 'READY', events: [event(MASTERS, 'Masters Tournament', '2026-04-09T12:00:00.000Z')] },
    { group: 'COMING_SOON', events: [event(HERITAGE, 'RBC Heritage', '2026-04-16T12:00:00.000Z')] },
  ],
};

function renderSection() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}>
      <MemoryRouter><CreateContestEventsSection leagueCode="BIGDAWGS" leagueId="league-1" sportLeague={LPGA} templateId="t1" /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Create contest › the events of one sport league', () => {
  beforeEach(() => listContestEventsMock.mockReset());

  it('lists each group under its name in the API\'s order, with the days counted from when it answered, and carries the template to Set up', async () => {
    listContestEventsMock.mockResolvedValue({ data: LISTED });
    renderSection();

    const ready = await screen.findByTestId('create-contest-group-READY');
    expect(within(ready).getByRole('heading')).toHaveTextContent(enumLabel('ContestEventGroup', 'READY'));
    expect(ready).toHaveTextContent(/Masters Tournament.*4\/9\/2026 · In 8 days/);
    expect(within(ready).getByTestId(`create-contest-event-${MASTERS}-set-up`)).toHaveAttribute('href', `/league/BIGDAWGS/admin/contests/new/${MASTERS}?template=t1`);
    const comingSoon = screen.getByTestId('create-contest-group-COMING_SOON');
    expect(comingSoon).toHaveTextContent('RBC Heritage');
    expect(ready.compareDocumentPosition(comingSoon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(listContestEventsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1', sportLeagueId: LPGA.sportLeagueId } }));
  });

  it('stands an event coming soon on the paler tile, so it reads apart from one that is ready', async () => {
    listContestEventsMock.mockResolvedValue({ data: LISTED });
    renderSection();

    expect(await screen.findByTestId(`create-contest-event-${MASTERS}`)).toHaveClass('bg-card');
    expect(screen.getByTestId(`create-contest-event-${HERITAGE}`)).toHaveClass('bg-background');
  });

  it('says when nothing is ready or coming soon within the window the API sends, naming no next event when none is known', async () => {
    listContestEventsMock.mockResolvedValue({ data: NOTHING });
    renderSection();

    const empty = await screen.findByTestId('create-contest-no-events');
    expect(empty).toHaveTextContent('No LPGA Tour events are ready for contests or start in the next 4 weeks.');
    expect(empty).toHaveTextContent('An event shows here 4 weeks before it starts');
    expect(screen.queryByTestId('create-contest-next-event')).not.toBeInTheDocument();
  });

  it('names the next event\'s date from the list\'s own answer when it knows one', async () => {
    listContestEventsMock.mockResolvedValue({ data: { ...NOTHING, nextLaterStartDate: '2026-06-11T12:00:00.000Z' } });
    renderSection();

    expect(await screen.findByTestId('create-contest-next-event')).toHaveTextContent(/The next LPGA Tour event is scheduled for .*2026/);
  });

  it('reads the events again when the API says to, so one the league can now set up is listed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      listContestEventsMock.mockResolvedValue({ data: { ...NOTHING, checkAgainAt: '2026-04-01T12:01:00.000Z' } });
      renderSection();
      await waitFor(() => expect(listContestEventsMock).toHaveBeenCalled());
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(screen.queryByTestId('create-contest-group-READY')).not.toBeInTheDocument();

      listContestEventsMock.mockResolvedValue({ data: LISTED });
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(await screen.findByTestId('create-contest-group-READY')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the events could not load, with Try again, and lists them once it succeeds', async () => {
    listContestEventsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
    renderSection();

    const error = await screen.findByTestId('create-contest-events-error');
    listContestEventsMock.mockResolvedValue({ data: LISTED });
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('create-contest-group-READY')).toBeInTheDocument();
  });
});
