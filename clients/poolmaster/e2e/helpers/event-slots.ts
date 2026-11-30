import { expect, type Page } from '@playwright/test';
import { submitAndRead } from './browser-writes';

interface EventSlotRead {
  id: string;
  status: string;
  allowedStatusMoves: string[];
}

/**
 * Takes an event to `status` as a root admin does (#2013): in its Slots tab, opens each slot to set
 * and sets it in the slot's dialog. In Progress starts its first slot when none has started;
 * Completed completes every slot not yet complete or cancelled, leaving those its results
 * finished. The event follows its slots, so the step ends once it reads `status`.
 */
export async function setEventSlotsInSlotsTab(page: Page, sportUrlSegment: string, eventId: string, status: 'IN_PROGRESS' | 'COMPLETED') {
  const read = await page.request.get(`/api/v1/events/${eventId}`);
  expect(read.ok(), `GET event answered ${read.status()}`).toBe(true);
  const { slots } = ((await read.json()) as { event: { slots: EventSlotRead[] } }).event;
  const movable = slots.filter((slot) => slot.allowedStatusMoves.includes(status));
  const toSet = status === 'COMPLETED' ? movable : slots.some((slot) => slot.status !== 'SCHEDULED') ? [] : movable.slice(0, 1);
  for (const slot of toSet) {
    await page.goto(`/manage/sports/${sportUrlSegment}/events/${eventId}/slots`);
    await page.getByTestId(`root-admin-event-slot-${slot.id}`).getByRole('button', { name: /open/i }).click();
    await page.getByTestId(`root-admin-event-slot-dialog-status-${status}`).click();
    await submitAndRead(page, 'root-admin-event-slot-dialog-status-confirm', 'POST', `/api/v1/events/${eventId}/slots/${slot.id}/status`);
  }
  await expect.poll(async () => {
    const event = await page.request.get(`/api/v1/events/${eventId}`);
    return ((await event.json()) as { event: { status: string } }).event.status;
  }).toBe(status);
}
