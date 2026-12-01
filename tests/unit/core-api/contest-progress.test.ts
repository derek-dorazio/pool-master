import { ContestStatus, ContestType, MatchStatus, SportEventStatus } from '@poolmaster/shared/domain';
import { countsEventGames, describeContestProgress } from '../../../packages/core-api/src/modules/contests/contest-progress';

const live = (contestType: ContestType) => ({ contestType, status: ContestStatus.ACTIVE });
const events = (...statuses: SportEventStatus[]) => statuses.map((status) => ({ status }));
const games = (...statuses: MatchStatus[]) => statuses.map((status) => ({ status }));

describe('describeContestProgress', () => {
  it('counts a pick\'em or survivor season in weeks played, leaving a cancelled week out of both sides', () => {
    expect(describeContestProgress(live(ContestType.PICK_EM), events(SportEventStatus.COMPLETED, SportEventStatus.CANCELLED, SportEventStatus.IN_PROGRESS, SportEventStatus.SCHEDULED), []))
      .toEqual({ played: 1, total: 3, unit: 'WEEKS' });
  });

  it('counts a roster contest of several events in events played', () => {
    expect(describeContestProgress(live(ContestType.TIERED), events(SportEventStatus.COMPLETED, SportEventStatus.IN_PROGRESS), []))
      .toEqual({ played: 1, total: 2, unit: 'EVENTS' });
  });

  it('counts a one-event pick\'em in its games played, leaving cancelled games out', () => {
    expect(describeContestProgress(live(ContestType.PICK_EM), events(SportEventStatus.IN_PROGRESS), games(MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.IN_PROGRESS, MatchStatus.CANCELLED)))
      .toEqual({ played: 2, total: 3, unit: 'GAMES' });
  });

  it('gives no progress to a one-event pick\'em with fewer than two games to count, or to a one-event roster contest', () => {
    expect(describeContestProgress(live(ContestType.PICK_EM), events(SportEventStatus.IN_PROGRESS), games(MatchStatus.IN_PROGRESS, MatchStatus.CANCELLED))).toBeNull();
    expect(describeContestProgress(live(ContestType.TIERED), events(SportEventStatus.IN_PROGRESS), [])).toBeNull();
  });

  it('gives no progress, rather than 0 of 0, to a contest of several events that are all cancelled', () => {
    expect(describeContestProgress(live(ContestType.PICK_EM), events(SportEventStatus.CANCELLED, SportEventStatus.CANCELLED), [])).toBeNull();
    expect(describeContestProgress(live(ContestType.TIERED), events(SportEventStatus.CANCELLED, SportEventStatus.CANCELLED), [])).toBeNull();
  });

  it('gives no progress to a contest that is not live', () => {
    for (const status of [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.COMPLETED]) {
      expect(describeContestProgress({ contestType: ContestType.PICK_EM, status }, events(SportEventStatus.COMPLETED, SportEventStatus.SCHEDULED), [])).toBeNull();
    }
  });
});

describe('countsEventGames', () => {
  it('reads games only for a live prediction contest of one event', () => {
    expect(countsEventGames({ ...live(ContestType.PICK_EM), sportEventIds: ['week-12'] })).toBe(true);
    expect(countsEventGames({ ...live(ContestType.PICK_EM), sportEventIds: ['w1', 'w2'] })).toBe(false);
    expect(countsEventGames({ ...live(ContestType.TIERED), sportEventIds: ['masters'] })).toBe(false);
    expect(countsEventGames({ contestType: ContestType.PICK_EM, status: ContestStatus.OPEN, sportEventIds: ['week-12'] })).toBe(false);
  });
});
