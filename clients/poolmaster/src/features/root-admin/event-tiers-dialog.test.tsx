import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PlatformTierProfileLastTier } from '@poolmaster/contract';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import type { SportEventSlotTierSettingsResponse } from '@/lib/api';
import { EventTiersDialog } from './event-tiers-dialog';
import { sportEventFixture } from './sport-test-fixtures';

// An event slot's own tiers (#3289): three values, and a question that says which hand placements end.

const { previewMock, replaceMock } = vi.hoisted(() => ({ previewMock: vi.fn(), replaceMock: vi.fn() }));

bindApiMocks({ previewEventSlotTiersReplace: previewMock, replaceEventSlotTiers: replaceMock });

const TEST_ID = 'root-admin-event-tiers';
const PATH = { eventId: 'evt-1', seasonSlotId: 'slot-1' };
const SIX_OF_TEN: SportEventSlotTierSettingsResponse = { tierCount: 6, tierSize: 10, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null, changeRefusal: null };

function renderDialog({ dropped = 0, settings = SIX_OF_TEN }: { dropped?: number; settings?: SportEventSlotTierSettingsResponse } = {}) {
  const onClose = vi.fn();
  replaceMock.mockReset().mockResolvedValue({ data: { tiers: [] } });
  previewMock.mockReset().mockResolvedValue({ data: { droppedHandPlacements: Array.from({ length: dropped }, (_, index) => ({ sportEventParticipantId: `row-${String(index)}`, tierKey: 'tier-6' })) } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EventTiersDialog event={sportEventFixture({ id: 'evt-1', name: 'Open' })} onClose={onClose} seasonSlotId="slot-1" settings={settings} />
    </QueryClientProvider>,
  );
  return { onClose };
}

const field = (key: string) => screen.getByTestId(`${TEST_ID}-${key}`);

async function type(key: string, value: string) {
  await userEvent.clear(field(key));
  await userEvent.type(field(key), value);
}

describe('the event tiers dialog', () => {
  it('opens with the tiers the API says the slot has, and asks for the last tier\'s most only while it is capped', async () => {
    renderDialog();

    expect(field('tierCount')).toHaveValue('6');
    expect(field('tierSize')).toHaveValue('10');
    expect(screen.queryByTestId(`${TEST_ID}-lastTierMax`)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'Capped' }));

    expect(field('lastTierMax')).toHaveValue('');
  });

  it('asks before it saves, sends the three values with no cap for a last tier that takes everyone left, and closes', async () => {
    const { onClose } = renderDialog();

    await type('tierCount', '4');
    await type('tierSize', '8');
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));

    expect(await screen.findByText(/Anyone placed by hand stays where they are/)).toBeInTheDocument();
    expect(previewMock).toHaveBeenCalledWith(expect.objectContaining({ path: PATH, query: { tierCount: 4 } }));
    expect(replaceMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Change tiers' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(replaceMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: PATH, body: { tierCount: 4, tierSize: 8, lastTier: 'ALL_REMAINING' } }));
  });

  it('sends the most a capped last tier takes', async () => {
    renderDialog({ settings: { ...SIX_OF_TEN, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 10 } });

    await type('lastTierMax', '12');
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));
    await userEvent.click(await screen.findByRole('button', { name: 'Change tiers' }));

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith(expect.objectContaining({ body: { tierCount: 6, tierSize: 10, lastTier: 'CAPPED', lastTierMax: 12 } })));
  });

  it('says how many hand placements the API counts in the tiers that go, before anything is saved', async () => {
    renderDialog({ dropped: 2 });

    await type('tierCount', '5');
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));

    expect(await screen.findByText(/2 participants placed by hand are in tiers that go/)).toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('refuses more tiers than the API takes, under the field, and asks nothing', async () => {
    renderDialog();

    await type('tierCount', '21');
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));

    expect(field('tierCount')).toBeInvalid();
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('stays open with the API\'s reason when the tiers locked in the meantime', async () => {
    const { onClose } = renderDialog();
    replaceMock.mockResolvedValue({ error: { error: { code: 'SPORT_EVENT_TIERS_LOCKED', kind: 'CONFLICT', message: 'Locked.' } }, response: { status: 409 } });

    await type('tierSize', '9');
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));
    await userEvent.click(await screen.findByRole('button', { name: 'Change tiers' }));

    expect(await screen.findByText('This event has been released, so its tiers and prices are locked.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
