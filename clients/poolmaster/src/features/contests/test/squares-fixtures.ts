import { buildContest } from './contest-admin-fixtures';
import { SlotKind } from '@poolmaster/contract';
import type {
  ContestDetailDto,
  LeagueContextResponse,
  SportEventRoundMatchGameDto,
  SquaresBoardResponse,
} from '@/lib/api';
import { bracketLeagueContextFixture } from './bracket-fixtures';
import { homeAwayMatchFixture, homeAwaySideResults, type HomeAwayMatchFixture } from './match-fixtures';
import { roundSlot } from './round-slots';

export const SQUARES_KICKOFF = '2099-02-07T23:30:00.000Z';

/** A squares contest on the Super Bowl, open for claims. */
export function squaresContestFixture(overrides: Partial<ContestDetailDto> = {}): ContestDetailDto {
  return buildContest({
    id: 'contest-1',
    leagueId: 'league-1',
    sport: 'FOOTBALL',
    name: 'Super Bowl Squares',
    status: 'OPEN',
    contestFormat: 'SQUARES',
    contestType: 'SQUARES',
    entryMethod: 'BOXES',
    myEntryIds: ['entry-1'],
    sportEvents: [{ tierSetSeasonSlotId: null, sportEventId: 'event-1', name: 'NFL Playoffs', weekName: null, startDate: '2099-01-10T18:00:00.000Z', endDate: null, status: 'IN_PROGRESS', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD' }],
    ...overrides,
  });
}

/** The one Game a board is played on: Game 1 of the Super Bowl, the Chiefs on side 1 and the Eagles on side 2. */
export function squaresBoardGameFixture(overrides: HomeAwayMatchFixture = {}): SportEventRoundMatchGameDto {
  const described: HomeAwayMatchFixture = {
    id: 'game-1',
    sportEventId: 'event-1',
    roundNumber: 4,
    slot: roundSlot(SlotKind.FINAL, 'Super Bowl'),
    matchNumber: 1,
    home: 'field-eagles',
    away: 'field-chiefs',
    isNeutralSite: true,
    scheduledDate: SQUARES_KICKOFF,
    ...overrides,
  };
  const [{ id, gameNumber, status, isFinal, scheduledDate }] = homeAwayMatchFixture(described).games;
  return { id, gameNumber, status, isFinal, scheduledDate, isNeutralSite: described.isNeutralSite ?? false, sideResults: homeAwaySideResults(described) };
}

/** The board of an open contest: two entries, the viewer's entry-1 holding one box. Claims closed, no entry can claim, as the API answers. */
export function squaresBoardFixture(overrides: Partial<SquaresBoardResponse> = {}): SquaresBoardResponse {
  const claimRefusal = overrides.claimsOpen === false ? 'SQUARES_CLAIMING_CLOSED' : null;
  return {
    contestId: 'contest-1',
    contestStatus: 'OPEN',
    maxSquaresPerEntry: 2,
    gridSize: 10,
    periods: { unit: 'QUARTER', count: 4 },
    scoringMoments: [1, 2, 3, 4].map((periodNumber) => ({ periodNumber, isFinal: periodNumber === 4 })),
    game: squaresBoardGameFixture(),
    scoreLines: {
      row: { periods: [null, null, null, null], total: null },
      column: { periods: [null, null, null, null], total: null },
      livePeriodNumber: null,
    },
    liveBox: null,
    columnTeamName: 'Eagles',
    rowTeamName: 'Chiefs',
    claimsOpen: true,
    drawOpen: true,
    boxes: [
      { rowIndex: 0, columnIndex: 0, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' },
      { rowIndex: 1, columnIndex: 1, contestEntryId: 'entry-2', entryName: 'Derek’s Great Golf Guys' },
    ],
    digits: null,
    winners: [],
    entries: [
      { contestEntryId: 'entry-2', entryName: 'Derek’s Great Golf Guys', squadId: 'squad-2', boxCount: 1, claimRefusal, displayPosition: null },
      { contestEntryId: 'entry-1', entryName: 'Morgan’s Madness', squadId: 'squad-1', boxCount: 1, claimRefusal, displayPosition: null },
    ],
    claimOpensOnEntryId: 'entry-2',
    answeredAt: '2026-04-11T18:00:00.000Z',
    checkAgainAt: null,
    ...overrides,
  };
}

/** The digits as drawn: rows read 0 to 9 in order, columns start 3, 0, 1, 2. */
export const DRAWN_DIGITS: NonNullable<SquaresBoardResponse['digits']> = {
  rowDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  columnDigits: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9],
  drawnAt: '2099-02-07T20:00:00.000Z',
};

/** The league as its context read returns it: the viewer a member owning squad-1, or its commissioner. */
export function squaresLeagueContextFixture(role: 'MEMBER' | 'COMMISSIONER' = 'MEMBER'): LeagueContextResponse {
  const context = bracketLeagueContextFixture();
  return context.membership ? { ...context, membership: { ...context.membership, role }, managesLeague: role === 'COMMISSIONER', seesSetupGuide: role === 'COMMISSIONER' } : context;
}
