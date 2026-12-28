import { describe, expect, it } from '@jest/globals';
import { ContestEventGroup, ContestOpening, contestEventGroup, isLaterContestEvent } from '@poolmaster/shared/domain';

const NOW = new Date('2026-12-26T12:00:00.000Z');
const DAY = 86_400_000;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY);

describe('contestEventGroup', () => {
  it('puts an event in Ready when one of its setups opens now, however far off it starts', () => {
    expect(contestEventGroup([ContestOpening.NOT_YET, ContestOpening.OPEN], inDays(90), NOW)).toBe(ContestEventGroup.READY);
  });

  it('puts an event none of whose setups opens yet in Coming soon while it starts within the 4-week window, its last day included', () => {
    expect(contestEventGroup([ContestOpening.NOT_YET], inDays(3), NOW)).toBe(ContestEventGroup.COMING_SOON);
    expect(contestEventGroup([ContestOpening.NOT_YET], inDays(28), NOW)).toBe(ContestEventGroup.COMING_SOON);
  });

  it('lists an event none of whose setups opens yet nowhere once it starts past the window', () => {
    expect(contestEventGroup([ContestOpening.NOT_YET], new Date(inDays(28).getTime() + 1), NOW)).toBeNull();
  });

  it('lists an event every setup of which is closed, or that no setup is offered on, nowhere', () => {
    expect(contestEventGroup([ContestOpening.CLOSED], inDays(1), NOW)).toBeNull();
    expect(contestEventGroup([], inDays(1), NOW)).toBeNull();
  });
});

describe('isLaterContestEvent', () => {
  it('counts an event as later only when a setup waits on it, none opens, and it starts past the window', () => {
    expect(isLaterContestEvent([ContestOpening.NOT_YET], inDays(29), NOW)).toBe(true);
    expect(isLaterContestEvent([ContestOpening.NOT_YET], inDays(28), NOW)).toBe(false);
    expect(isLaterContestEvent([ContestOpening.NOT_YET, ContestOpening.OPEN], inDays(90), NOW)).toBe(false);
    expect(isLaterContestEvent([ContestOpening.CLOSED], inDays(90), NOW)).toBe(false);
  });
});
