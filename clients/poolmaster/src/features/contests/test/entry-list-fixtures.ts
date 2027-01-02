import { LineupValue, type ContestEntryStatus } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryDetailDto, ContestEntrySummaryDto } from '@/lib/api';
import { rosterContestFixture } from './leaderboard-fixtures';

/** A lineup contest still taking entries, two of them the viewer's, which the API says they can change and withdraw. */
export function openContestFixture(overrides: Partial<ContestDetailDto> = {}): ContestDetailDto {
  return rosterContestFixture({ status: 'OPEN', canWithdraw: true, entryRefusal: null, myEntryIds: ['entry-1', 'entry-2'], ...overrides });
}

/** One row of the entry list. Only the viewer's own says whether its picks are in, as the API answers it. */
export function listedEntryFixture(n: number, name: string, currentSlotStatus: ContestEntryStatus | null = null, overrides: Partial<ContestEntrySummaryDto> = {}): ContestEntrySummaryDto {
  return { id: `entry-${String(n)}`, name, squad: { id: `squad-${String(n)}`, name: `Team ${String(n)}` }, currentPick: null, currentSlotStatus, ...overrides };
}

/** The viewer's two entries, one with its picks in, then another team's. */
export const openEntriesFixture = (): ContestEntrySummaryDto[] => [
  listedEntryFixture(1, 'Birdie Hunters', 'SUBMITTED'),
  listedEntryFixture(2, 'Birdie Hunters 2', 'DRAFT'),
  listedEntryFixture(3, 'Chalk Talk'),
];

/** The first of those entries whole: two priced golfers, out of a $50,000 cap. */
export function ownEntryFixture(contest: ContestDetailDto, overrides: Partial<ContestEntryDetailDto> = {}): ContestEntryDetailDto {
  const { contestSeasonSlotId } = contest.coveredSlots[0];
  const pick = (n: number, participantName: string, price: number) => ({
    pickId: `pick-${String(n)}`, sportEventParticipantId: `event-participant-${String(n)}`, sportEventId: 'event-1', participantId: `participant-${String(n)}`,
    participantName, pickedAt: '2026-04-08T12:00:00.000Z', tierNumber: null, price,
  });
  return {
    ...listedEntryFixture(1, 'Birdie Hunters', 'SUBMITTED'),
    contestId: contest.id,
    slots: [{ contestSeasonSlotId, status: 'SUBMITTED', editRefusal: null }],
    shownSlotId: contestSeasonSlotId,
    resultSlotIds: [],
    tiebreakerValue: null,
    picksCount: 2,
    lineups: [{ sportEventId: 'event-1', picks: [pick(1, 'Scottie Scheffler', 12000), pick(2, 'Rory McIlroy', 11000)], spend: { spent: 23000, salaryCap: 50000 } }],
    lineupValue: LineupValue.PRICE,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    ...overrides,
  };
}
