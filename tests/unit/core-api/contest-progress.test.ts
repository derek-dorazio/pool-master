import { ContestStatus, ContestType, MatchStatus, SeasonSlotStatus, SlotKind } from '@poolmaster/shared/domain';
import { describeContestProgress, slotCountedByGames } from '../../../packages/core-api/src/modules/contests/contest-progress';

type Slot = { seasonSlotId: string; slotKind: SlotKind; status: SeasonSlotStatus; sportEventId: string | null };

const slot = (seasonSlotId: string, slotKind: SlotKind, status: SeasonSlotStatus, sportEventId: string | null = 'event-1'): Slot => ({ seasonSlotId, slotKind, status, sportEventId });
const live = (contestType: ContestType, ...coveredSlots: Slot[]) => ({ contestType, status: ContestStatus.ACTIVE, coveredSlots });
const games = (seasonSlotId: string, ...statuses: MatchStatus[]) => statuses.map((status) => ({ status, slot: { seasonSlotId } }));

const { COMPLETED, IN_PROGRESS, SCHEDULED, CANCELLED } = SeasonSlotStatus;

describe('describeContestProgress', () => {
  it('counts a pick\'em or survivor season over its WEEK slots in weeks played, leaving a cancelled week out of both sides', () => {
    expect(describeContestProgress(live(ContestType.PICK_EM,
      slot('w1', SlotKind.WEEK, COMPLETED), slot('w2', SlotKind.WEEK, CANCELLED), slot('w3', SlotKind.WEEK, IN_PROGRESS), slot('w4', SlotKind.WEEK, SCHEDULED)), []))
      .toEqual({ played: 1, total: 3, unit: 'WEEKS' });
  });

  it('counts a contest over a playoff\'s knockout rounds in rounds played, whatever event plays them: 2 of 4 rounds played', () => {
    expect(describeContestProgress(live(ContestType.CLUTCH_CARD,
      slot('wild-card', SlotKind.ROUND_OF_16, COMPLETED, 'nfl-postseason'), slot('divisional', SlotKind.QUARTERFINAL, COMPLETED, 'nfl-postseason'),
      slot('conference', SlotKind.SEMIFINAL, IN_PROGRESS, 'nfl-postseason'), slot('super-bowl', SlotKind.FINAL, SCHEDULED, 'nfl-postseason')), []))
      .toEqual({ played: 2, total: 4, unit: 'ROUNDS' });
  });

  it('counts a roster contest over several TOURNAMENT slots in events played', () => {
    expect(describeContestProgress(live(ContestType.TIERED, slot('masters', SlotKind.TOURNAMENT, COMPLETED, 'masters'), slot('open', SlotKind.TOURNAMENT, IN_PROGRESS, 'open')), []))
      .toEqual({ played: 1, total: 2, unit: 'EVENTS' });
  });

  it('counts a one-slot pick\'em in the games of its own slot only, leaving cancelled games and another slot\'s games out', () => {
    const week = slot('week-12', SlotKind.WEEK, IN_PROGRESS);
    expect(describeContestProgress(live(ContestType.PICK_EM, week), [
      ...games('week-12', MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.IN_PROGRESS, MatchStatus.CANCELLED),
      ...games('week-13', MatchStatus.SCHEDULED, MatchStatus.SCHEDULED),
    ])).toEqual({ played: 2, total: 3, unit: 'GAMES' });
  });

  it('gives no progress to a one-slot pick\'em with fewer than two games to count, to a one-slot roster contest, or to a squares contest, which is its one Game', () => {
    expect(describeContestProgress(live(ContestType.PICK_EM, slot('week-12', SlotKind.WEEK, IN_PROGRESS)), games('week-12', MatchStatus.IN_PROGRESS, MatchStatus.CANCELLED))).toBeNull();
    expect(describeContestProgress(live(ContestType.TIERED, slot('masters', SlotKind.TOURNAMENT, IN_PROGRESS)), [])).toBeNull();
    expect(describeContestProgress(live(ContestType.SQUARES, slot('super-bowl', SlotKind.FINAL, IN_PROGRESS)), games('super-bowl', MatchStatus.IN_PROGRESS, MatchStatus.SCHEDULED))).toBeNull();
  });

  it('gives no progress, rather than 0 of 0, to a contest whose covered slots are all cancelled', () => {
    expect(describeContestProgress(live(ContestType.PICK_EM, slot('w1', SlotKind.WEEK, CANCELLED), slot('w2', SlotKind.WEEK, CANCELLED)), [])).toBeNull();
  });

  it('gives no progress to slots that count in different units, which no one word covers', () => {
    expect(describeContestProgress(live(ContestType.TIERED, slot('w18', SlotKind.WEEK, COMPLETED), slot('final', SlotKind.FINAL, SCHEDULED)), [])).toBeNull();
  });

  it('gives no progress to a contest that is not live', () => {
    for (const status of [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.COMPLETED]) {
      expect(describeContestProgress({ ...live(ContestType.PICK_EM, slot('w1', SlotKind.WEEK, COMPLETED), slot('w2', SlotKind.WEEK, SCHEDULED)), status }, [])).toBeNull();
    }
  });
});

describe('slotCountedByGames', () => {
  it('names the one covered slot of a live prediction contest, and none for several slots, a roster or squares contest, or a contest not live', () => {
    const week = slot('week-12', SlotKind.WEEK, IN_PROGRESS, 'week-12-event');
    expect(slotCountedByGames(live(ContestType.PICK_EM, week))).toBe(week);
    expect(slotCountedByGames(live(ContestType.PICK_EM, week, slot('week-13', SlotKind.WEEK, SCHEDULED)))).toBeNull();
    expect(slotCountedByGames(live(ContestType.TIERED, week))).toBeNull();
    expect(slotCountedByGames(live(ContestType.SQUARES, week))).toBeNull();
    expect(slotCountedByGames({ ...live(ContestType.PICK_EM, week), status: ContestStatus.OPEN })).toBeNull();
  });
});
