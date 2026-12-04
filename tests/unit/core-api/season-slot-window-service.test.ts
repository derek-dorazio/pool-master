import { expect } from '@jest/globals';
import type { SeasonSlotWindowTarget } from '@poolmaster/shared/db';
import { SeasonSlotStatus, SlotWindowStatus, type SlotWindow } from '@poolmaster/shared/domain';
import { SeasonSlotWindowService } from '../../../packages/core-api/src/modules/events/season-slot-window-service';

// A root admin's date window on a Season slot, with the slot as a test fake: what is refused, and
// what is written.

const WINDOW: SlotWindow = { startsAt: new Date('2027-12-18T10:00:00Z'), endsAt: new Date('2027-12-21T12:00:00Z'), status: SlotWindowStatus.CONFIRMED };

const targetOf = (overrides: Partial<SeasonSlotWindowTarget> = {}): SeasonSlotWindowTarget => ({
  seasonSlotId: 'first-round', placedByWindow: true, status: SeasonSlotStatus.SCHEDULED, otherWindows: [], ...overrides,
});

function serviceOver(target: SeasonSlotWindowTarget | null) {
  const writes: Array<[string, SlotWindow]> = [];
  const service = new SeasonSlotWindowService({
    seasons: {
      findSlotWindowTarget: async () => target,
      setSlotWindow: async (seasonSlotId, window) => {
        writes.push([seasonSlotId, window]);
      },
    },
  });
  return { service, writes };
}

describe('SeasonSlotWindowService', () => {
  it('writes all three parts of the window on a slot placed by date window and answers it', async () => {
    const { service, writes } = serviceOver(targetOf());

    await expect(service.setWindow('first-round', WINDOW, 'admin')).resolves.toEqual(WINDOW);
    expect(writes).toEqual([['first-round', WINDOW]]);
  });

  it('refuses a window on a slot its provider does not place by date window with 409 and writes nothing', async () => {
    const { service, writes } = serviceOver(targetOf({ seasonSlotId: 'bowl', placedByWindow: false }));

    await expect(service.setWindow('bowl', WINDOW, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_TAKES_NO_WINDOW', statusCode: 409 });
    expect(writes).toEqual([]);
  });

  it('refuses a window that ends at or before its start with 422 before reading the slot', async () => {
    const { service, writes } = serviceOver(null);

    await expect(service.setWindow('first-round', { ...WINDOW, endsAt: WINDOW.startsAt }, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_WINDOW_INVALID', statusCode: 422 });
    await expect(service.setWindow('first-round', { ...WINDOW, endsAt: new Date('2027-12-17T00:00:00Z') }, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_WINDOW_INVALID', statusCode: 422 });
    expect(writes).toEqual([]);
  });

  it('answers 404 for an unknown slot', async () => {
    const { service } = serviceOver(null);

    await expect(service.setWindow('missing', WINDOW, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
  });

  it('refuses a window overlapping another window of the competition with 422, and accepts one that ends as the next starts', async () => {
    const quarterfinal = { seasonSlotId: 'quarterfinal', key: 'QUARTERFINAL', startsAt: new Date('2027-12-30T00:00:00Z'), endsAt: new Date('2028-01-02T00:00:00Z') };
    const { service, writes } = serviceOver(targetOf({ otherWindows: [quarterfinal] }));

    await expect(service.setWindow('first-round', { ...WINDOW, endsAt: new Date('2027-12-31T00:00:00Z') }, 'admin'))
      .rejects.toMatchObject({ code: 'SEASON_SLOT_WINDOW_OVERLAPS', statusCode: 422, message: expect.stringContaining('QUARTERFINAL') });
    expect(writes).toEqual([]);

    // The window's end is exclusive, so one ending as the next begins holds no game of both.
    await service.setWindow('first-round', { ...WINDOW, endsAt: quarterfinal.startsAt }, 'admin');
    expect(writes).toHaveLength(1);
  });

  it('refuses a window on a completed slot with 409, since the sync would re-place its played games', async () => {
    const { service, writes } = serviceOver(targetOf({ status: SeasonSlotStatus.COMPLETED }));

    await expect(service.setWindow('first-round', WINDOW, 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_WINDOW_LOCKED', statusCode: 409 });
    expect(writes).toEqual([]);
  });
});
