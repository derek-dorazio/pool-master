import { describe, expect, it } from 'vitest';
import type {
  ContestLeaderboardResponse,
  ScoredContestEntryPickDto,
  SportEventParticipantDto,
  SportEventParticipantRoundDto,
} from '@/lib/api';
import { buildLeaderboardView, type LeaderboardPickRow, type LeaderboardView } from './contest-leaderboard';
import {
  formatCurrentRoundLabel,
  resolveRoundNumbers,
} from './contest-leaderboard-rounds';
import { formatThru } from './scoring-family-ui/stroke-play';

/** The round columns stroke play adds after THR, as round numbers. */
function roundNumbersOf(view: LeaderboardView): number[] {
  return view.detailColumns
    .filter((column) => column.key.startsWith('round-'))
    .map((column) => Number(column.key.slice('round-'.length)));
}

/** A pick's round cells, in column order. */
function roundCellsOf(pick: LeaderboardPickRow): Array<string | null> {
  return pick.detailCells.filter((cell) => cell.key.startsWith('round-')).map((cell) => cell.text);
}

/** The rounds a pick's row sets apart as not played. */
function unplayedRoundsOf(pick: LeaderboardPickRow): number[] {
  return pick.detailCells
    .filter((cell) => cell.unplayed)
    .map((cell) => Number(cell.key.slice('round-'.length)));
}

function roundFixture(
  overrides: Partial<SportEventParticipantRoundDto> & { roundNumber: number },
): SportEventParticipantRoundDto {
  return {
    id: `round-${overrides.roundNumber}`,
    sportEventRoundId: `event-round-${overrides.roundNumber}`,
    status: null,
    periodsCompleted: null,
    completedAt: null,
    golf: null,
    ...overrides,
  };
}

function participantFixture(
  overrides: Partial<SportEventParticipantDto> & { id: string; name?: string },
): SportEventParticipantDto {
  const { name = 'Rory McIlroy', ...rest } = overrides;
  return {
    sportEventId: 'event-1',
    participantId: `participant-${overrides.id}`,
    status: 'ACTIVE',
    ranking: null,
    oddsToWin: null,
    seedNumber: null,
    participant: {
      id: `participant-${overrides.id}`,
      sportLeagueId: 'league-golf',
      ranking: null,
      name,
      participantType: 'INDIVIDUAL',
      status: 'ACTIVE',
      externalIds: {},
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    },
    valuation: null,
    standing: null,
    rounds: [],
    race: null,
    affiliatedWithSportLeague: true,
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    ...rest,
  };
}

function standingFixture(eventScoreToPar: number) {
  return {
    id: 'standing-1',
    position: 1,
    displayPosition: '1',
    status: 'IN_PROGRESS' as const,
    asOf: '2026-04-11T18:00:00.000Z',
    currentRound: 2,
    golf: { eventScoreToPar, eventStrokes: 140 },
  };
}

function pickFixture(
  overrides: Partial<ScoredContestEntryPickDto> & { pickId: string; sportEventParticipantId: string },
): ScoredContestEntryPickDto {
  return {
    pickedAt: '2026-04-01T00:00:00.000Z',
    slot: null,
    isCounting: true,
    isDropped: false,
    golf: null,
    race: null,
    knockout: null,
    composite: null,
    ...overrides,
  };
}

function responseFixture(
  overrides: Partial<ContestLeaderboardResponse> = {},
): ContestLeaderboardResponse {
  return {
    contestId: 'contest-1',
    sportEventId: 'event-1',
    sport: 'GOLF',
    participantType: 'INDIVIDUAL',
    scoringFamily: 'STROKE_PLAY',
    boardLayout: 'FIELD',
    scoringDefinitionId: 'STROKES_TO_PAR_TOTAL',
    countingRule: { type: 'BEST_N', count: 2, pickCount: 6 },
    upsetBonus: false,
    levelScoreText: 'E',
    standsLevel: false,
    unplayedRoundToPar: 8,
    unplayedRoundToParText: '+8',
    currentRound: null,
    participants: [],
    entries: [],
    asOf: null,
    ...overrides,
  };
}

describe('formatCurrentRoundLabel', () => {
  const numberedRound = (roundNumber: number) => `Round ${String(roundNumber)}`;
  it('says nothing when there is no round to name', () => {
    expect(formatCurrentRoundLabel(null, numberedRound)).toBeNull();
  });

  it('labels a round still being played', () => {
    expect(formatCurrentRoundLabel({ roundNumber: 2, isComplete: false }, numberedRound))
      .toBe('Round 2 — In Progress');
  });

  it('labels a finished round', () => {
    expect(formatCurrentRoundLabel({ roundNumber: 4, isComplete: true }, numberedRound))
      .toBe('Round 4 — Complete');
  });
});

describe('resolveRoundNumbers', () => {
  it('returns no columns for a field with no rounds', () => {
    expect(resolveRoundNumbers([participantFixture({ id: 'sep-1' })])).toEqual([]);
  });

  it('unions the field\'s round numbers in order, without duplicating a shared round', () => {
    expect(resolveRoundNumbers([
      participantFixture({
        id: 'sep-1',
        rounds: [roundFixture({ roundNumber: 2 }), roundFixture({ roundNumber: 1 })],
      }),
      participantFixture({
        id: 'sep-2',
        rounds: [roundFixture({ roundNumber: 1 }), roundFixture({ roundNumber: 3 })],
      }),
    ])).toEqual([1, 2, 3]);
  });
});

describe('buildLeaderboardView', () => {
  const rory = participantFixture({
    id: 'sep-1',
    name: 'Rory McIlroy',
    standing: standingFixture(-5),
    rounds: [
      roundFixture({
        roundNumber: 1,
        status: 'FINISHED',
        periodsCompleted: 18,
        golf: { strokes: 68, scoreToPar: -3, scoreText: '68' },
      }),
      roundFixture({
        roundNumber: 2,
        status: null,
        periodsCompleted: 9,
        golf: { strokes: 34, scoreToPar: -2, scoreText: '-2' },
      }),
    ],
  });
  const scottie = participantFixture({
    id: 'sep-2',
    name: 'Scottie Scheffler',
    standing: standingFixture(-2),
    rounds: [
      roundFixture({
        roundNumber: 1,
        status: 'FINISHED',
        periodsCompleted: 18,
        golf: { strokes: 71, scoreToPar: 0, scoreText: '71' },
      }),
    ],
  });
  const unscored = participantFixture({
    id: 'sep-3',
    name: 'Ludvig Åberg',
    // Nothing scored means no round rows: a row is only written with the status its scores came with.
    rounds: [],
  });

  /** A to-par total as the API states it, for the fixture's texts. */
  const toParText = (score: number | null): string | null => (score === null ? null : score === 0 ? 'E' : score > 0 ? `+${score}` : String(score));

  function entryFixture(overrides: Partial<ContestLeaderboardResponse['entries'][number]> = {}) {
    const totalScore = overrides.totalScore === undefined ? -7 : overrides.totalScore;
    return {
      entryId: 'entry-1',
      entryName: 'Birdie Hunters Entry 1',
      entryNumber: 1,
      squadId: 'squad-1',
      squadName: 'Birdie Hunters',
      position: 1,
      tied: false,
      displayPosition: '1',
      countingPickLimit: 2,
      scoredPickCount: 2,
      totalScore,
      totalScoreText: toParText(totalScore),
      events: [{ sportEventId: 'event-1', totalScore: -7, totalScoreText: '-7', position: 1, displayPosition: '1' }],
      picks: [],
      ...overrides,
    };
  }

  it('renders a finished round as strokes and the round being played as relative to par', () => {
    // The whole strokes-vs-to-par rule is the scoring definition's; this proves the view
    // routes each cell through it rather than deciding for itself.
    const view = buildLeaderboardView(responseFixture({
      participants: [rory],
      entries: [entryFixture({
        picks: [pickFixture({
          pickId: 'pick-1',
          sportEventParticipantId: 'sep-1',
          golf: { scoreToPar: -5, scoreToParText: '-5', unplayedRoundNumbers: [] },
        })],
      })],
    }));

    expect(roundNumbersOf(view)).toEqual([1, 2]);
    expect(roundCellsOf(view.entries[0].picks[0])).toEqual(['68', '-2']);
    expect(view.entries[0].picks[0].total).toBe('-5');
    expect(view.footnote).toBeNull();
  });

  it('shows a cut golfer\'s contest score with the contest\'s unplayed-round score against par in each unplayed round, adding columns for rounds nobody has played yet', () => {
    const cut = participantFixture({
      id: 'sep-cut',
      name: 'Cut Golfer',
      standing: { ...standingFixture(2), status: 'ELIMINATED' },
      rounds: [
        roundFixture({ roundNumber: 1, status: 'FINISHED', periodsCompleted: 18, golf: { strokes: 72, scoreToPar: 0, scoreText: '72' } }),
        roundFixture({ roundNumber: 2, status: 'FINISHED', periodsCompleted: 18, golf: { strokes: 74, scoreToPar: 2, scoreText: '74' } }),
      ],
    });
    const view = buildLeaderboardView(responseFixture({
      participants: [cut],
      entries: [entryFixture({
        picks: [pickFixture({
          pickId: 'pick-1',
          sportEventParticipantId: 'sep-cut',
          golf: { scoreToPar: 18, scoreToParText: '+18', unplayedRoundNumbers: [3, 4] },
        })],
      })],
    }));

    expect(roundNumbersOf(view)).toEqual([1, 2, 3, 4]);
    // Played rounds still render through the scoring definition; the unplayed ones read the
    // contest's unplayed-round score against par.
    expect(roundCellsOf(view.entries[0].picks[0])[0]).toBe('72');
    expect(roundCellsOf(view.entries[0].picks[0]).slice(2)).toEqual(['+8', '+8']);
    expect(view.entries[0].picks[0].total).toBe('+18');
    expect(unplayedRoundsOf(view.entries[0].picks[0])).toEqual([3, 4]);
    expect(view.footnote?.text).toContain('count as +8 against par');
  });

  it('keeps the server\'s order and its tie-aware display positions', () => {
    const view = buildLeaderboardView(responseFixture({
      participants: [rory, scottie],
      entries: [
        entryFixture({ entryId: 'entry-a', displayPosition: 'T1', totalScore: -7 }),
        entryFixture({ entryId: 'entry-b', displayPosition: 'T1', totalScore: -7 }),
        entryFixture({ entryId: 'entry-c', displayPosition: '3', totalScore: -2 }),
      ],
    }));

    expect(view.entries.map((entry) => [entry.entryId, entry.displayPosition, entry.total]))
      .toEqual([
        ['entry-a', 'T1', '-7'],
        ['entry-b', 'T1', '-7'],
        ['entry-c', '3', '-2'],
      ]);
  });

  it('shows a level board as the API places it: every entry sharing 1st at the level score, and the board marked unscored', () => {
    const view = buildLeaderboardView(responseFixture({
      standsLevel: true,
      entries: [
        entryFixture({ entryId: 'entry-a', position: 1, tied: true, displayPosition: 'T1', totalScore: null, totalScoreText: 'E' }),
        entryFixture({ entryId: 'entry-b', position: 1, tied: true, displayPosition: 'T1', totalScore: null, totalScoreText: 'E' }),
      ],
    }));

    expect(view.isUnscored).toBe(true);
    expect(view.entries.map((entry) => [entry.entryId, entry.position, entry.displayPosition, entry.total]))
      .toEqual([['entry-a', 1, 'T1', 'E'], ['entry-b', 1, 'T1', 'E']]);
  });

  it('places no entry itself: a board with nothing scored that the API does not call level keeps its entries unplaced (#2632)', () => {
    const view = buildLeaderboardView(responseFixture({
      entries: [
        entryFixture({ entryId: 'entry-a', position: null, displayPosition: null, totalScore: null, totalScoreText: null }),
        entryFixture({ entryId: 'entry-b', position: null, displayPosition: null, totalScore: null, totalScoreText: null }),
      ],
    }));

    expect(view.isUnscored).toBe(false);
    expect(view.entries.map((entry) => [entry.position, entry.displayPosition, entry.total])).toEqual([[null, null, null], [null, null, null]]);
  });

  it('leaves an unscored final board unplaced, so a contest whose events were all cancelled crowns nobody', () => {
    const view = buildLeaderboardView(responseFixture({
      entries: [
        entryFixture({ entryId: 'entry-a', position: null, displayPosition: null, totalScore: null }),
        entryFixture({ entryId: 'entry-b', position: null, displayPosition: null, totalScore: null }),
      ],
    }));

    expect(view.isUnscored).toBe(false);
    expect(view.entries.map((entry) => [entry.position, entry.displayPosition, entry.total])).toEqual([[null, null, null], [null, null, null]]);
  });

  it('shows no total for an entry with nothing scored yet while others are scored', () => {
    // Rory's rounds give the field its round columns; the unscored pick has a gap in each.
    const view = buildLeaderboardView(responseFixture({
      participants: [rory, unscored],
      entries: [entryFixture({
        displayPosition: null,
        scoredPickCount: 0,
        totalScore: null,
        picks: [pickFixture({
          pickId: 'pick-1',
          sportEventParticipantId: 'sep-3',
          isCounting: false,
        })],
      }), entryFixture({ entryId: 'entry-scored', displayPosition: '1', totalScore: -3 })],
    }));

    expect(view.isUnscored).toBe(false);
    expect(view.entries[0].total).toBeNull();
    expect(view.entries[0].displayPosition).toBeNull();
    expect(view.entries[0].picks[0].total).toBeNull();
    expect(roundCellsOf(view.entries[0].picks[0])).toEqual([null, null]);
  });

  it('carries the dropped flag through for the picks that fall outside the counting places', () => {
    const view = buildLeaderboardView(responseFixture({
      participants: [rory, scottie],
      entries: [entryFixture({
        countingPickLimit: 1,
        scoredPickCount: 2,
        totalScore: -5,
        picks: [
          pickFixture({ pickId: 'pick-1', sportEventParticipantId: 'sep-1' }),
          pickFixture({
            pickId: 'pick-2',
            sportEventParticipantId: 'sep-2',
            isCounting: false,
            isDropped: true,
          }),
        ],
      })],
    }));

    expect(view.entries[0].picks.map((pick) => [pick.participantName, pick.isDropped])).toEqual([
      ['Rory McIlroy', false],
      ['Scottie Scheffler', true],
    ]);
  });

  it('strikes out no pick of an entry holding fewer scored picks than the counting rule counts', () => {
    // A three-of-five entry on day one, with one golfer posted: that golfer counts, and nobody is dropped yet.
    const view = buildLeaderboardView(responseFixture({
      participants: [rory],
      entries: [entryFixture({
        countingPickLimit: 3,
        scoredPickCount: 1,
        totalScore: -5,
        picks: [pickFixture({ pickId: 'pick-1', sportEventParticipantId: 'sep-1', isCounting: true, isDropped: false })],
      })],
    }));

    expect(view.entries[0].picks.map((pick) => pick.isDropped)).toEqual([false]);
  });

  it('drops a pick whose pointer does not resolve to a field row', () => {
    // A pick is a pointer into `participants`; one that resolves to nothing has no golfer to
    // name, so it contributes no row.
    const view = buildLeaderboardView(responseFixture({
      participants: [rory],
      entries: [entryFixture({
        picks: [
          pickFixture({ pickId: 'pick-1', sportEventParticipantId: 'sep-1' }),
          pickFixture({ pickId: 'pick-2', sportEventParticipantId: 'sep-missing' }),
        ],
      })],
    }));

    expect(view.entries[0].picks.map((pick) => pick.pickId)).toEqual(['pick-1']);
  });

  it('pads a golfer\'s row to the field\'s round columns', () => {
    // Scottie has only round 1; Rory's round 2 still creates the column, so the cell is a gap
    // rather than a shifted score.
    const view = buildLeaderboardView(responseFixture({
      participants: [rory, scottie],
      entries: [entryFixture({
        picks: [
          pickFixture({ pickId: 'pick-1', sportEventParticipantId: 'sep-1' }),
          pickFixture({ pickId: 'pick-2', sportEventParticipantId: 'sep-2' }),
        ],
      })],
    }));

    expect(roundNumbersOf(view)).toEqual([1, 2]);
    expect(roundCellsOf(view.entries[0].picks[1])).toEqual(['71', null]);
  });

  it('names the round the API says the field is on in the current-round cue, and none when it names none', () => {
    expect(buildLeaderboardView(responseFixture({ participants: [rory], currentRound: { roundNumber: 2, isComplete: false } })).currentRoundLabel)
      .toBe('Round 2 — In Progress');
    expect(buildLeaderboardView(responseFixture({ participants: [rory], currentRound: null })).currentRoundLabel)
      .toBeNull();
  });

  it('returns no entries for a contest nobody has entered', () => {
    const view = buildLeaderboardView(responseFixture({ participants: [rory] }));

    expect(view.entries).toEqual([]);
    expect(roundNumbersOf(view)).toEqual([1, 2]);
  });
});

describe('formatThru', () => {
  function golferOnRound2(
    status: 'ACTIVE' | 'IN_PROGRESS' | 'COMPLETE' | 'WITHDRAWN' | 'ELIMINATED',
    round2PeriodsCompleted: number | null,
    round2Status: SportEventParticipantRoundDto['status'],
  ) {
    return participantFixture({
      id: 'sep-1',
      standing: { ...standingFixture(-3), status, currentRound: 2 },
      rounds: [
        roundFixture({ roundNumber: 1, status: 'FINISHED', periodsCompleted: 18 }),
        roundFixture({ roundNumber: 2, status: round2Status, periodsCompleted: round2PeriodsCompleted }),
      ],
    });
  }

  it('shows the holes the feed says the golfer has completed while their round is still being played', () => {
    expect(formatThru(golferOnRound2('IN_PROGRESS', 12, null), 'GOLF')).toBe('12');
  });

  it('shows F once the current round\'s side status says the golfer finished it', () => {
    expect(formatThru(golferOnRound2('IN_PROGRESS', 18, 'FINISHED'), 'GOLF')).toBe('F');
  });

  it('shows the short form of how a round ended short, such as DNF, while the standing still has the golfer in', () => {
    expect(formatThru(golferOnRound2('IN_PROGRESS', 9, 'DID_NOT_FINISH'), 'GOLF')).toBe('DNF');
  });

  it('shows F for a golfer whose event is complete', () => {
    expect(formatThru(golferOnRound2('COMPLETE', 18, 'FINISHED'), 'GOLF')).toBe('F');
  });

  it('shows CUT for a golfer the standing has eliminated, even with their last round finished', () => {
    expect(formatThru(golferOnRound2('ELIMINATED', 18, 'FINISHED'), 'GOLF')).toBe('CUT');
  });

  it('names a FIELD participant who is out of the event with their own sport\'s short word, not golf\'s', () => {
    expect(formatThru(golferOnRound2('ELIMINATED', 18, 'FINISHED'), null)).toBe('Out');
    expect(formatThru(golferOnRound2('WITHDRAWN', 7, null), null)).toBe('WD');
  });

  it('shows WD for a withdrawn golfer, even mid-round', () => {
    expect(formatThru(golferOnRound2('WITHDRAWN', 7, null), 'GOLF')).toBe('WD');
  });

  it('shows a dash before the golfer tees off, whether the feed reports no holes or zero', () => {
    expect(formatThru(golferOnRound2('ACTIVE', null, null), 'GOLF')).toBeNull();
    expect(formatThru(golferOnRound2('ACTIVE', 0, null), 'GOLF')).toBeNull();
  });

  it('shows a dash for a golfer with no standing yet', () => {
    expect(formatThru(participantFixture({ id: 'sep-1' }), 'GOLF')).toBeNull();
  });
});
