import { describe, expect, it } from '@jest/globals';
import { contestPodiumPlace, ContestStatus, PodiumPlace, SeasonSlotStatus } from '@poolmaster/shared/domain';

describe('contestPodiumPlace', () => {
  const contest = (status: ContestStatus, ...slotStatuses: SeasonSlotStatus[]) => ({ status, coveredSlots: slotStatuses.map((slotStatus) => ({ sportEventId: 'event-1', status: slotStatus })) });
  const places = (of: ReturnType<typeof contest>, ...positions: (number | null)[]) => positions.map((position) => contestPodiumPlace(of, position));
  const { FIRST, SECOND, THIRD } = PodiumPlace;

  it('gives a final contest\'s entries 1st, 2nd and 3rd by finishing place, and none below 3rd or unplaced', () => {
    expect(places(contest(ContestStatus.COMPLETED, SeasonSlotStatus.COMPLETED), 1, 2, 3, 4, null)).toEqual([FIRST, SECOND, THIRD, null, null]);
  });

  it('lets a tie share its place: two tied for 1st are followed by 3rd, and three by nobody', () => {
    const final = contest(ContestStatus.COMPLETED, SeasonSlotStatus.COMPLETED);

    expect(places(final, 1, 1, 3)).toEqual([FIRST, FIRST, THIRD]);
    expect(places(final, 1, 1, 1, 4)).toEqual([FIRST, FIRST, FIRST, null]);
  });

  it.each([ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE])('gives nobody a place while the contest is %s, whose places still move', (status) => {
    expect(places(contest(status, SeasonSlotStatus.COMPLETED), 1, 2)).toEqual([null, null]);
  });

  it('gives nobody a place when every event of a final contest was called off, and does when one of them counted', () => {
    expect(places(contest(ContestStatus.COMPLETED, SeasonSlotStatus.CANCELLED), 1)).toEqual([null]);
    expect(places(contest(ContestStatus.COMPLETED, SeasonSlotStatus.CANCELLED, SeasonSlotStatus.COMPLETED), 1)).toEqual([FIRST]);
  });
});
