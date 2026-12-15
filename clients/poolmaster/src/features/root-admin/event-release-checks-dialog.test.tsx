import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { sportEventQueryOptions } from '@/features/contests/use-contest-schedule';
import { EventReleaseChecksDialog } from './event-release-checks-dialog';
import { passingReleaseChecks, releaseConsequenceFixture, sportEventFixture } from './sport-test-fixtures';

// The release confirm (#3300): it words the consequence the event's read answers, read again when
// the confirm opens, and offers the release only while that answer is in and offers it.

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn(),
  releaseEvent: vi.fn(),
}));

bindApiMocks(mocks);

const EVENT_ID = 'tour-1';
const draft = sportEventFixture({
  id: EVENT_ID,
  status: 'DRAFT',
  releaseChecks: passingReleaseChecks(),
  releaseConsequence: releaseConsequenceFixture(),
});

/** The dialog as the event page holds it: open over the page's own read of the event. */
function DialogOverEventRead() {
  const event = useQuery(sportEventQueryOptions(EVENT_ID)).data;
  return event === undefined ? null : <EventReleaseChecksDialog event={event} onClose={vi.fn()} overview={undefined} />;
}

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DialogOverEventRead />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('EventReleaseChecksDialog', () => {
  it('keeps the release confirm off and says it could not read what releasing does when the read on open fails, never confirming on the last answer', async () => {
    mocks.getEvent.mockResolvedValueOnce({ data: { event: draft } });
    renderDialog();
    const release = await screen.findByTestId('root-admin-sport-event-release');
    await waitFor(() => expect(release).toBeEnabled());

    mocks.getEvent.mockRejectedValue(new Error('network down'));
    await userEvent.click(release);
    const modal = await screen.findByTestId('root-admin-sport-event-release-modal');

    await waitFor(() => expect(within(modal).getByTestId('root-admin-sport-event-release-consequence')).not.toHaveTextContent('Commissioners can make contests'));
    expect(within(modal).getByTestId('root-admin-sport-event-release-consequence')).toHaveTextContent(/./);
    expect(within(modal).getByTestId('root-admin-sport-event-release-confirm')).toBeDisabled();
    expect(mocks.releaseEvent).not.toHaveBeenCalled();
  });

  it('offers the release confirm once the read on open answers, with what releasing does', async () => {
    mocks.getEvent.mockResolvedValue({ data: { event: draft } });
    renderDialog();
    await userEvent.click(await screen.findByTestId('root-admin-sport-event-release'));
    const modal = await screen.findByTestId('root-admin-sport-event-release-modal');

    await waitFor(() => expect(within(modal).getByTestId('root-admin-sport-event-release-confirm')).toBeEnabled());
    expect(within(modal).getByTestId('root-admin-sport-event-release-consequence')).toHaveTextContent('The event becomes Scheduled.');
    expect(mocks.getEvent).toHaveBeenCalledTimes(2);
  });
});
