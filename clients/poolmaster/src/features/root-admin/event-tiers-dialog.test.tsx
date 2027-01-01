import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { EventTiersDialog } from './event-tiers-dialog';
import { eventTiersRequestBody, eventTiersValuesOf, nextTierKey } from './event-tiers-form';
import { sportEventFixture, tierFixture } from './sport-test-fixtures';

// The tier-set slot's tiers, edited from ⚙ (#1890, #2044): reorder, add and remove, each named by its place
// (Tier 1 first). A removed tier's hand placements end on Save, and the dialog says how many the API counts (#3287).

const { mockLogger, previewMock, replaceEventSlotTiersMock } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return { mockLogger: logger, previewMock: vi.fn(), replaceEventSlotTiersMock: vi.fn() };
});

bindApiMocks({ previewEventSlotTiersReplace: previewMock, replaceEventSlotTiers: replaceEventSlotTiersMock });

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const TIERS = [tierFixture({ tierNumber: 1 }), tierFixture({ tierNumber: 2 }), tierFixture({ tierNumber: 3 })];
const TEST_ID = 'root-admin-event-tiers-dialog';

function renderDialog(droppedHandPlacements: Array<{ sportEventParticipantId: string; tierKey: string }> = []) {
  const onClose = vi.fn();
  replaceEventSlotTiersMock.mockResolvedValue({ data: { tiers: [] } });
  previewMock.mockResolvedValue({ data: { droppedHandPlacements } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EventTiersDialog event={sportEventFixture({ id: 'evt-1', name: 'Open' })} onClose={onClose} seasonSlotId="slot-1" tiers={TIERS} />
    </QueryClientProvider>,
  );
  return { onClose };
}

describe('the event tiers form', () => {
  it('reads the tiers in tier order and gives a new tier a key none has, so it never takes another\'s participants', () => {
    expect(eventTiersValuesOf([TIERS[1], TIERS[0]]).tiers.map((tier) => tier.tierKey)).toEqual(['TIER_1', 'TIER_2']);
    expect(nextTierKey(['TIER_1', 'TIER_2'])).toBe('TIER_3');
    expect(nextTierKey(['TIER_1', 'TIER_3'])).toBe('TIER_4');
  });

  it('numbers the tiers in list order', () => {
    expect(eventTiersRequestBody({ tiers: [{ tierKey: 'TIER_2' }, { tierKey: 'TIER_1' }] })).toEqual({
      tiers: [{ tierKey: 'TIER_2', tierNumber: 1 }, { tierKey: 'TIER_1', tierNumber: 2 }],
    });
  });
});

describe('the event tiers dialog', () => {
  it('saves reordered, added and removed tiers in list order, each named by its place, a new tier never reusing a removed tier\'s key, then closes', async () => {
    const { onClose } = renderDialog();

    await userEvent.click(screen.getByTestId(`${TEST_ID}-down-0`));
    expect(screen.getByTestId(`${TEST_ID}-label-0`)).toHaveTextContent('Tier 1');
    await userEvent.click(screen.getByTestId(`${TEST_ID}-remove-2`));
    await userEvent.click(screen.getByTestId(`${TEST_ID}-add`));
    expect(screen.queryByTestId(`${TEST_ID}-dropped`)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId(`${TEST_ID}-save`)).toBeEnabled());
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));

    await waitFor(() => expect(replaceEventSlotTiersMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'evt-1', seasonSlotId: 'slot-1' },
      body: {
        tiers: [
          { tierKey: 'TIER_2', tierNumber: 1 },
          { tierKey: 'TIER_1', tierNumber: 2 },
          { tierKey: 'TIER_4', tierNumber: 3 },
        ],
      },
    })));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('leaves the last tier unremovable', async () => {
    renderDialog();

    await userEvent.click(screen.getByTestId(`${TEST_ID}-remove-2`));
    await userEvent.click(screen.getByTestId(`${TEST_ID}-remove-1`));

    expect(screen.getByTestId(`${TEST_ID}-remove-0`)).toBeDisabled();
  });

  it('asks the API which hand placements a removed tier ends, says how many, and saves without asking where they go', async () => {
    renderDialog([{ sportEventParticipantId: 'sep-b', tierKey: 'TIER_3' }]);

    await userEvent.click(screen.getByTestId(`${TEST_ID}-remove-2`));

    expect(await screen.findByTestId(`${TEST_ID}-dropped`)).toHaveTextContent('1 placed by hand is in a removed tier.');
    expect(previewMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'evt-1', seasonSlotId: 'slot-1' } }));
    await waitFor(() => expect(screen.getByTestId(`${TEST_ID}-save`)).toBeEnabled());
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));
    await waitFor(() => expect(replaceEventSlotTiersMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { tiers: [{ tierKey: 'TIER_1', tierNumber: 1 }, { tierKey: 'TIER_2', tierNumber: 2 }] },
    })));
  });

  it('does not ask the API for a preview while no tier is removed', async () => {
    renderDialog();

    await userEvent.click(screen.getByTestId(`${TEST_ID}-down-0`));

    await waitFor(() => expect(screen.getByTestId(`${TEST_ID}-save`)).toBeEnabled());
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('closes unsaved on Escape', async () => {
    const { onClose } = renderDialog();

    await userEvent.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalled();
    expect(replaceEventSlotTiersMock).not.toHaveBeenCalled();
  });

  it('shows the refusal and stays open when the save is rejected', async () => {
    const { onClose } = renderDialog();
    replaceEventSlotTiersMock.mockResolvedValue({ error: { error: { code: 'SPORT_EVENT_TIERS_LOCKED', kind: 'CONFLICT', message: 'Tiers are locked.' } } });

    await userEvent.click(screen.getByTestId(`${TEST_ID}-down-0`));
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));

    expect(await screen.findByText('This event has been released, so its tiers and prices are locked.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says the tiers may have saved and to Save again when the save fails unexpectedly, as when placing the field fails', async () => {
    const { onClose } = renderDialog();
    replaceEventSlotTiersMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Internal server error' } } });

    await userEvent.click(screen.getByTestId(`${TEST_ID}-down-0`));
    await userEvent.click(screen.getByTestId(`${TEST_ID}-save`));

    expect(await screen.findByText('The tiers may have saved, but placing the field in them failed. Save again to finish.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
