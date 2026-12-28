import { describe, expect, it } from '@jest/globals';
import { ContestEventGroup, ContestOpening, ContestOpeningReason, ContestType, SportEventStatus } from '@poolmaster/shared/domain';
import { contestEventListOf, type ListedEvent } from '../../../packages/core-api/src/modules/contest-management/event-list';
import type { EventLevelOffering } from '../../../packages/core-api/src/modules/contest-management/offerings';
import { buildContestOffering } from '../../factories';

const NOW = new Date('2026-12-26T12:00:00.000Z');
const DAY = 86_400_000;

function listedEvent(id: string, daysAhead: number): ListedEvent {
  return { id, name: `Event ${id}`, weekName: null, status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + daysAhead * DAY), participantCount: 32, playsMatches: true };
}

/** An event-level offering of `contestType` on `sportEventId`, open unless `opening` says otherwise. */
function offering(sportEventId: string, contestType: ContestType, templateId: string, opening: EventLevelOffering['opening'] = ContestOpening.OPEN): EventLevelOffering {
  return buildContestOffering({ sportEventId, contestType, templateId, opening, openingReason: opening === ContestOpening.OPEN ? null : ContestOpeningReason.EVENT_NOT_RELEASED });
}

describe('contestEventListOf listings', () => {
  /** The list's events, as the list sends them. */
  const contestEventListingsOf: (...args: Parameters<typeof contestEventListOf>) => ReturnType<typeof contestEventListOf>['listings'] = (...args) => contestEventListOf(...args).listings;

  it('groups each event by its offerings\' openings, soonest first, and leaves out one further off than the window that cannot open yet', () => {
    const events = new Map([listedEvent('ready', 1), listedEvent('soon', 5), listedEvent('later', 40)].map((event) => [event.id, event]));
    const offerings = [
      offering('ready', ContestType.TIERED, 't-tiered'),
      offering('soon', ContestType.TIERED, 't-tiered', ContestOpening.NOT_YET),
      offering('later', ContestType.TIERED, 't-tiered', ContestOpening.NOT_YET),
    ];

    const listings = contestEventListingsOf(offerings, events, NOW);

    expect(listings.map((listing) => [listing.event.id, listing.group])).toEqual([['ready', ContestEventGroup.READY], ['soon', ContestEventGroup.COMING_SOON]]);
  });

  it('names each contest type on an event once, in the order its offerings first name them, with every offering of that type kept for the running marks', () => {
    const events = new Map([[listedEvent('ready', 1).id, listedEvent('ready', 1)]]);
    const offerings = [
      offering('ready', ContestType.BRACKET, 't-bracket'),
      offering('ready', ContestType.TIERED, 't-tiered-a'),
      offering('ready', ContestType.TIERED, 't-tiered-b', ContestOpening.NOT_YET),
    ];

    const [listing] = contestEventListingsOf(offerings, events, NOW);

    expect(listing.contestTypes.map((type) => [type.contestType, type.offerings.map((each) => each.templateId)])).toEqual([
      [ContestType.BRACKET, ['t-bracket']],
      [ContestType.TIERED, ['t-tiered-a', 't-tiered-b']],
    ]);
  });

  it('leaves out an offering whose event the reader did not answer', () => {
    expect(contestEventListingsOf([offering('gone', ContestType.TIERED, 't')], new Map(), NOW)).toEqual([]);
  });
});

describe('contestEventListOf', () => {
  it('names the soonest start among the events left off for being further off, from the same offerings, and the list beside it', () => {
    const events = new Map([listedEvent('soon', 5), listedEvent('later', 40), listedEvent('latest', 60)].map((event) => [event.id, event]));
    const offerings = [
      offering('soon', ContestType.TIERED, 't-tiered', ContestOpening.NOT_YET),
      offering('latest', ContestType.TIERED, 't-tiered', ContestOpening.NOT_YET),
      offering('later', ContestType.TIERED, 't-tiered', ContestOpening.NOT_YET),
    ];

    const list = contestEventListOf(offerings, events, NOW);

    expect(list.listings.map((listing) => listing.event.id)).toEqual(['soon']);
    expect(list.nextLaterStartDate).toEqual(listedEvent('later', 40).startDate);
  });

  it('names no later start when every event that waits is already listed', () => {
    const events = new Map([[listedEvent('soon', 5).id, listedEvent('soon', 5)]]);

    expect(contestEventListOf([offering('soon', ContestType.TIERED, 't', ContestOpening.NOT_YET)], events, NOW).nextLaterStartDate).toBeNull();
  });
});
