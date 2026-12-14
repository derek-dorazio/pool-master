import { withCoverage } from '@/features/contests/test/covered-slots';
import { describe, expect, it } from 'vitest';
import type { ContestDto, ContestLeaderboardResponse } from '@/lib/api';
import { buildBracketTopStandings, buildTopStandings, describeLiveProgress, splitHomeContests } from './league-home';
import { bracketLeaderboardFixture } from '@/features/contests/test/bracket-fixtures';

type LeaderboardEntry = ContestLeaderboardResponse['entries'][number];

function contestFixture(overrides: Partial<ContestDto> & { id: string }): ContestDto {
  return withCoverage({
    membersPick: true,
    name: `Contest ${overrides.id}`,
    status: 'OPEN',
    contestFormat: 'ROSTER',
    contestType: 'TIERED',
    leagueId: 'league-1',
    entriesPerContest: null,
    sportEvents: [],
    // The API's answer for an Open contest still to start: it takes entries.
    entriesOpen: (overrides.status ?? 'OPEN') === 'OPEN',
    ...overrides,
  });
}

/** A listed contest whose event starts at `startDate`, as the contest list carries it: its computed start (#2015) is that event's. */
function onEvent(id: string, startDate: string, overrides: Partial<ContestDto> = {}): ContestDto {
  return contestFixture({
    id,
    startsAt: startDate,
    sportEvents: [{ sportEventId: `event-${id}`, name: `Event ${id}`, weekName: null, startDate, endDate: null, status: 'SCHEDULED', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY' }],
    ...overrides,
  });
}

function entryFixture(index: number, overrides: Partial<LeaderboardEntry> = {}): LeaderboardEntry {
  return {
    entryId: `entry-${index}`,
    entryName: `Entry ${index}`,
    entryNumber: 1,
    squadId: `squad-${index}`,
    squadName: `Squad ${index}`,
    position: index,
    tied: false,
    displayPosition: String(index),
    countingPickLimit: 4,
    scoredPickCount: 4,
    totalScore: index - 6,
    totalScoreText: index === 6 ? 'E' : index > 6 ? `+${index - 6}` : String(index - 6),
    events: [],
    picks: [],
    ...overrides,
  };
}

function leaderboardFixture(entries: LeaderboardEntry[]): ContestLeaderboardResponse {
  return {
    contestId: 'contest-1',
    sportEventId: 'event-1',
    sport: 'GOLF',
    participantType: 'INDIVIDUAL',
    scoringFamily: 'STROKE_PLAY',
    boardLayout: 'FIELD',
    scoringDefinitionId: 'STROKES_TO_PAR_TOTAL',
    countingRule: { type: 'BEST_N', count: 4, pickCount: 6 },
    upsetBonus: false,
    levelScoreText: 'E',
    standsLevel: false,
  unplayedRoundToPar: 8,
  unplayedRoundToParText: '+8',
    currentRound: null,
    roundNumbers: [],
    participants: [],
    entries,
    asOf: null,
  };
}

function entries(count: number): LeaderboardEntry[] {
  return Array.from({ length: count }, (_, offset) => entryFixture(offset + 1));
}

describe('splitHomeContests', () => {
  const live = onEvent('live', '2026-04-10T12:00:00.000Z', { status: 'ACTIVE' });
  const openLater = onEvent('open-later', '2026-05-20T12:00:00.000Z');
  const openSoon = onEvent('open-soon', '2026-04-20T12:00:00.000Z');
  const openThird = onEvent('open-third', '2026-04-25T12:00:00.000Z');
  const full = onEvent('full', '2026-04-18T12:00:00.000Z', { entriesPerContest: 4, entryCount: 4, allEntryCount: 4, isFull: true });
  const draft = onEvent('draft', '2026-06-01T12:00:00.000Z', { status: 'DRAFT' });

  it('draws live contests first, then open ones in the API\'s soonest-closing order, at most three, and lists the rest under More contests', () => {
    // In the API's order: Open soonest closing first, then Live, then Set up.
    const { heroes, more } = splitHomeContests([openSoon, openThird, openLater, live, draft], { showDrafts: true });

    expect(heroes.map((contest) => contest.id)).toEqual(['live', 'open-soon', 'open-third']);
    expect(more.map((contest) => contest.id)).toEqual(['open-later', 'draft']);
  });

  it('leaves a full contest out of the heroes, so it shows as Full in More contests', () => {
    const { heroes, more } = splitHomeContests([full, openSoon], { showDrafts: false });

    expect(heroes.map((contest) => contest.id)).toEqual(['open-soon']);
    expect(more.map((contest) => contest.id)).toEqual(['full']);
  });

  it('treats a contest as full on the API\'s isFull alone, whatever its counts say', () => {
    const fullOfDrafts = onEvent('drafts', '2026-04-18T12:00:00.000Z', { entriesPerContest: 4, entryCount: 1, allEntryCount: 1, isFull: true });
    const { heroes, more } = splitHomeContests([fullOfDrafts, openSoon], { showDrafts: false });

    expect(heroes.map((contest) => contest.id)).toEqual(['open-soon']);
    expect(more.map((contest) => contest.id)).toEqual(['drafts']);
  });

  it('makes no hero of an open contest still to start when the API says it takes no entries, as in a league no longer active', () => {
    const closed = onEvent('closed', '2099-04-14T12:00:00.000Z', { entriesOpen: false });

    expect(splitHomeContests([closed], { showDrafts: false }).heroes).toEqual([]);
  });

  it('keeps set-up contests out of More contests for a member', () => {
    expect(splitHomeContests([draft], { showDrafts: false }).more).toEqual([]);
  });
});

describe('describeLiveProgress', () => {
  it('words the list\'s progress in its unit: games, weeks, rounds or events played', () => {
    expect(describeLiveProgress({ progress: { played: 9, total: 14, unit: 'GAMES' } }, 'en-US')).toBe('9 of 14 games played');
    expect(describeLiveProgress({ progress: { played: 11, total: 18, unit: 'WEEKS' } }, 'en-US')).toBe('11 of 18 weeks played');
    expect(describeLiveProgress({ progress: { played: 1, total: 2, unit: 'EVENTS' } }, 'en-US')).toBe('1 of 2 events played');
    expect(describeLiveProgress({ progress: { played: 2, total: 4, unit: 'ROUNDS' } }, 'en-US')).toBe('2 of 4 rounds played');
  });

  it('words a total of one in the singular from the display strings: 1 of 1 game played, 0 of 1 week played', () => {
    expect(describeLiveProgress({ progress: { played: 1, total: 1, unit: 'GAMES' } }, 'en-US')).toBe('1 of 1 game played');
    expect(describeLiveProgress({ progress: { played: 0, total: 1, unit: 'WEEKS' } }, 'en-US')).toBe('0 of 1 week played');
  });

  it('formats large counts for the reader\'s locale', () => {
    expect(describeLiveProgress({ progress: { played: 1200, total: 1500, unit: 'GAMES' } }, 'en-US')).toBe('1,200 of 1,500 games played');
  });

  it('says nothing where the list gives no progress', () => {
    expect(describeLiveProgress({ progress: null }, 'en-US')).toBeNull();
    expect(describeLiveProgress({}, 'en-US')).toBeNull();
  });
});

describe('buildTopStandings', () => {
  it('returns the top three entries in the server order with formatted totals, as a live hero shows them', () => {
    const result = buildTopStandings(leaderboardFixture(entries(7)), null);

    expect(result.rows.map((row) => row.entryId)).toEqual([
      'entry-1',
      'entry-2',
      'entry-3',
    ]);
    expect(result.rows[0]).toEqual({
      entryId: 'entry-1',
      isMine: false,
      name: 'Entry 1',
      position: '1',
      squadId: 'squad-1',
      total: '-5',
    });
    expect(result.rows[2]?.total).toBe('-3');
  });

  it('labels each row with its entry name, so two entries from one team stay distinct', () => {
    const sameTeam = [
      entryFixture(1, { entryName: 'Birdie Bandits 1', squadId: 'squad-1', squadName: 'Birdie Bandits' }),
      entryFixture(2, { entryName: 'Birdie Bandits 2', squadId: 'squad-1', squadName: 'Birdie Bandits' }),
    ];

    const result = buildTopStandings(leaderboardFixture(sameTeam), null);

    expect(result.rows.map((row) => row.name)).toEqual(['Birdie Bandits 1', 'Birdie Bandits 2']);
  });

  it('does not re-sort entries the server ranked', () => {
    const ranked = [entryFixture(2), entryFixture(1), entryFixture(3)];

    const result = buildTopStandings(leaderboardFixture(ranked), null);

    expect(result.rows.map((row) => row.entryId)).toEqual(['entry-2', 'entry-1', 'entry-3']);
  });

  it("marks the viewer's squad in the top rows and returns no rows below", () => {
    const result = buildTopStandings(leaderboardFixture(entries(7)), 'squad-3');

    expect(result.rows.filter((row) => row.isMine).map((row) => row.entryId)).toEqual(['entry-3']);
    expect(result.myRowsBelow).toEqual([]);
  });

  it("returns the viewer's entry in myRowsBelow when it ranks below the top rows", () => {
    const result = buildTopStandings(leaderboardFixture(entries(8)), 'squad-7');

    expect(result.rows.some((row) => row.isMine)).toBe(false);
    expect(result.myRowsBelow).toEqual([{
      entryId: 'entry-7',
      isMine: true,
      name: 'Entry 7',
      position: '7',
      squadId: 'squad-7',
      total: '+1',
    }]);
  });

  it("returns every one of the viewer's entries below the top rows, so two entries both show", () => {
    const mine = [
      ...entries(5),
      entryFixture(6, { squadId: 'squad-mine' }),
      entryFixture(7),
      entryFixture(8, { squadId: 'squad-mine' }),
    ];

    const result = buildTopStandings(leaderboardFixture(mine), 'squad-mine');

    expect(result.myRowsBelow.map((row) => row.entryId)).toEqual(['entry-6', 'entry-8']);
  });

  it('returns no row below when the viewer has no entry on the leaderboard', () => {
    const result = buildTopStandings(leaderboardFixture(entries(7)), 'squad-unknown');

    expect(result.rows.some((row) => row.isMine)).toBe(false);
    expect(result.myRowsBelow).toEqual([]);
  });

  it('marks nothing as mine when the viewer has no squad', () => {
    const result = buildTopStandings(leaderboardFixture(entries(7)), null);

    expect(result.rows.some((row) => row.isMine)).toBe(false);
    expect(result.myRowsBelow).toEqual([]);
  });

  it('shows every entry tied 1st at even par (E) before the first score as the API places them, as the contest board does', () => {
    const result = buildTopStandings(
      { ...leaderboardFixture([
        entryFixture(1, { totalScore: null, totalScoreText: 'E', position: 1, tied: true, displayPosition: 'T1' }),
        entryFixture(2, { totalScore: null, totalScoreText: 'E', position: 1, tied: true, displayPosition: 'T1' }),
      ]), standsLevel: true },
      null,
    );

    expect(result.rows.map((row) => [row.position, row.total])).toEqual([['T1', 'E'], ['T1', 'E']]);
  });

  it('shows a null total for an unscored entry once others have scored', () => {
    const result = buildTopStandings(
      leaderboardFixture([entryFixture(1), entryFixture(2, { totalScore: null, totalScoreText: null, displayPosition: null })]),
      null,
    );

    expect(result.rows[1]).toMatchObject({ position: null, total: null });
  });

  it('honours a custom limit', () => {
    const result = buildTopStandings(leaderboardFixture(entries(7)), 'squad-6', 5);

    expect(result.rows).toHaveLength(5);
    expect(result.myRowsBelow.map((row) => row.entryId)).toEqual(['entry-6']);
  });
});

describe('buildBracketTopStandings', () => {
  it('lists a bracket contest\'s entries by entry name in the server\'s order with their points, marking the viewer\'s team', () => {
    const result = buildBracketTopStandings(bracketLeaderboardFixture(), 'squad-1');

    expect(result.rows).toEqual([
      { entryId: 'entry-2', isMine: false, name: 'Chalk All The Way', position: '1', squadId: 'squad-2', total: '12' },
      { entryId: 'entry-1', isMine: true, name: 'Derek’s Bracket', position: '2', squadId: 'squad-1', total: '8' },
    ]);
    expect(result.myRowsBelow).toEqual([]);
  });
});
