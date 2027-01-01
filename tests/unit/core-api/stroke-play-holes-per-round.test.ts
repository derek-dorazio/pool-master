import { MatchFormat, PeriodUnit, SlotKind, SportEventStatus } from '@poolmaster/shared/domain';
import { buildUnplayedRoundContext, holesPerRound } from '../../../packages/core-api/src/modules/scoring-families/stroke-play/unplayed-rounds';
import { ofKind } from '../../support/slot-kind-definitions';

// A stroke-play round's holes are the period count of the slot its rounds are played in (#2047).
function slot(id: string, count: number | null) {
  return { id, ...ofKind(SlotKind.TOURNAMENT), canEndTied: false, periods: count === null ? null : { unit: PeriodUnit.HOLE, count }, matchFormat: MatchFormat.FIELD };
}

describe('holesPerRound', () => {
  it('is the hole count of the slot the event\'s rounds are played in', () => {
    expect(holesPerRound({ slotDefinitions: [slot('open', 18)] })).toBe(18);
    expect(holesPerRound({ slotDefinitions: [slot('par-3', 9)] })).toBe(9);
  });

  it('is unknown for an event that covers no slot, a slot with no hole count, or slots that disagree', () => {
    expect(holesPerRound({ slotDefinitions: [] })).toBeNull();
    expect(holesPerRound({ slotDefinitions: [slot('open', null)] })).toBeNull();
    expect(holesPerRound({ slotDefinitions: [slot('open', 18), slot('par-3', 9)] })).toBeNull();
  });
});

describe('buildUnplayedRoundContext scheduled rounds', () => {
  // The event's Round rows by number, each called off or not.
  const roundRows = (roundNumbers: number[], calledOff: number[] = []) => roundNumbers.map((roundNumber) => ({ roundNumber, calledOff: calledOff.includes(roundNumber) }));
  const rounds = (roundCount: number, status: SportEventStatus, cancelledRoundNumbers: number[] = []) =>
    scheduled(roundRows(Array.from({ length: roundCount }, (_, index) => index + 1), cancelledRoundNumbers), status);
  const scheduled = (eventRounds: ReturnType<typeof roundRows>, status: SportEventStatus) =>
    buildUnplayedRoundContext([], { rounds: eventRounds, status, slotDefinitions: [slot('open', 18)] }, 8).scheduledRoundNumbers;

  it('schedules every round of an event under way, and only the rounds the field played for an event with no rounds set', () => {
    expect(rounds(4, SportEventStatus.IN_PROGRESS)).toEqual([1, 2, 3, 4]);
    expect(rounds(0, SportEventStatus.IN_PROGRESS)).toEqual([]);
  });

  it('schedules the event\'s own Round rows by their numbers, in round order however they are read, never a count from 1 (#3523)', () => {
    expect(scheduled(roundRows([3, 1, 2]), SportEventStatus.IN_PROGRESS)).toEqual([1, 2, 3]);
    expect(scheduled(roundRows([1, 2, 4]), SportEventStatus.IN_PROGRESS)).toEqual([1, 2, 4]);
  });

  it('schedules no round for a completed event whose field reached none, so a called-off round penalises nobody (#2384)', () => {
    expect(rounds(4, SportEventStatus.COMPLETED)).toEqual([]);
  });

  it('schedules no round the feed called off, so an event under way with rounds 3 and 4 cancelled scores rounds 1 and 2 alone (#3359)', () => {
    expect(rounds(4, SportEventStatus.IN_PROGRESS, [3, 4])).toEqual([1, 2]);
  });
});
