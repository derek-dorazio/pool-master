import { describe, expect, it } from '@jest/globals';
import { COMING_SOON_WITHIN_DAYS, ContestEventGroup, ContestOpening, contestEventGroup } from '@poolmaster/shared/domain';

const NOW = new Date('2026-12-26T12:00:00.000Z');
const DAY = 86_400_000;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY);

describe('contestEventGroup', () => {
  it('puts an event in Ready when one of its setups opens now, however far off it starts', () => {
    expect(contestEventGroup([ContestOpening.NOT_YET, ContestOpening.OPEN], inDays(90), NOW)).toBe(ContestEventGroup.READY);
  });

  it('puts an event none of whose setups opens yet in Coming soon while it starts within the 4-week window, its last day included', () => {
    expect(COMING_SOON_WITHIN_DAYS).toBe(28);
    expect(contestEventGroup([ContestOpening.NOT_YET], inDays(3), NOW)).toBe(ContestEventGroup.COMING_SOON);
    expect(contestEventGroup([ContestOpening.NOT_YET], inDays(COMING_SOON_WITHIN_DAYS), NOW)).toBe(ContestEventGroup.COMING_SOON);
  });

  it('lists an event none of whose setups opens yet nowhere once it starts past the window', () => {
    expect(contestEventGroup([ContestOpening.NOT_YET], new Date(inDays(COMING_SOON_WITHIN_DAYS).getTime() + 1), NOW)).toBeNull();
  });

  it('lists an event every setup of which is closed, or that no setup is offered on, nowhere', () => {
    expect(contestEventGroup([ContestOpening.CLOSED], inDays(1), NOW)).toBeNull();
    expect(contestEventGroup([], inDays(1), NOW)).toBeNull();
  });
});
