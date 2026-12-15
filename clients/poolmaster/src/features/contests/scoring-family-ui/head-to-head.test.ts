import { sportPlay } from '@/test/sport-play';
import { describe, expect, it } from 'vitest';
import { ScoringFamily, Sport } from '@poolmaster/contract';
import { sportLeagueDefinitionOf } from '@poolmaster/shared/domain';
import type {
  ContestEntryStandingDto,
  ContestLeaderboardResponse,
  ScoredContestEntryPickDto,
  SportEventParticipantDto,
} from '@/lib/api';
import { getLeaderboardUi } from './registry';
import { formatKnockoutStatus, headToHeadUi } from './head-to-head';
import type { LeaderboardContext } from './types';

const basketball = sportLeagueDefinitionOf(Sport.BASKETBALL, sportPlay(Sport.BASKETBALL));

function team(overrides: Partial<SportEventParticipantDto> = {}): SportEventParticipantDto {
  return {
    id: 'sep-1',
    sportEventId: 'event-1',
    participantId: 'participant-1',
    status: 'ACTIVE',
    ranking: null,
    oddsToWin: null,
    seedNumber: 12,
    participant: {
      id: 'participant-1',
      sportLeagueId: 'league-basketball',
      ranking: null,
      name: 'Vermont',
      participantType: 'TEAM',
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
    ...overrides,
  };
}

type ScoredContestEntryPickKnockoutDto = NonNullable<ScoredContestEntryPickDto['knockout']>;
type KnockoutTeamGameDto = ScoredContestEntryPickKnockoutDto['games'][number];

/** A pick's knockout block as the API sends it: no games, no next game and not out unless told. */
function knockout(overrides: Partial<ScoredContestEntryPickKnockoutDto> & Pick<ScoredContestEntryPickKnockoutDto, 'points' | 'pointsText' | 'wins' | 'upsetBonusPoints' | 'isAlive'>): ScoredContestEntryPickKnockoutDto {
  return { outInRoundNumber: null, games: [], nextGame: null, ...overrides };
}

function pick(block: ScoredContestEntryPickKnockoutDto | null): ScoredContestEntryPickDto {
  return {
    pickId: 'pick-1',
    sportEventParticipantId: 'sep-1',
    pickedAt: '2026-04-01T00:00:00.000Z',
    slot: null,
    isCounting: true,
    isDropped: false,
    golf: null,
    race: null,
    knockout: block,
    composite: null,
  };
}

const upsetWin = pick(knockout({ points: 6, pointsText: '6', wins: 1, upsetBonusPoints: 5, isAlive: true }));
const plainWin = pick(knockout({ points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: true }));

function bracketLeaderboard(picks: ScoredContestEntryPickDto[]): ContestLeaderboardResponse {
  const entry: ContestEntryStandingDto = {
    entryId: 'entry-1',
    entryName: 'Entry 1',
    entryNumber: 1,
    squadId: 'squad-1',
    squadName: 'Squad',
    position: 1,
    tied: false, displayPosition: '1',
    countingPickLimit: 4,
    scoredPickCount: picks.length,
    totalScore: 6,
    totalScoreText: '6',
    events: [{ sportEventId: 'event-1', totalScore: 6, totalScoreText: '6', position: 1, displayPosition: '1' }],
    picks,
  };
  return {
    contestId: 'contest-1',
    sportEventId: 'event-1',
    sport: Sport.BASKETBALL,
    participantType: 'TEAM',
    scoringFamily: 'HEAD_TO_HEAD',
    boardLayout: 'MATCHUPS',
    scoringDefinitionId: 'KNOCKOUT_ROUND_POINTS',
    countingRule: { type: 'BEST_N', count: 4, pickCount: 6 },
    upsetBonus: false,
    levelScoreText: '0',
    standsLevel: false,
    unplayedRoundToPar: null,
    unplayedRoundToParText: null,
    currentRound: null,
    roundNumbers: [],
    participants: [team()],
    entries: [entry],
    asOf: null,
  };
}

const ROUND_NAMES = ['First Round', 'Round of 32', 'Sweet 16', 'Elite Eight', 'Final Four', 'National Championship'];

function context(): LeaderboardContext {
  return {
    roundName: (roundNumber) => ROUND_NAMES[roundNumber - 1] ?? `Round ${String(roundNumber)}`,
    formatStart: (startsAt) => `start ${startsAt}`,
  };
}

const gonzaga = team({ id: 'sep-2', seedNumber: 4, participant: { ...team().participant, id: 'participant-2', name: 'Gonzaga' } });
const arizona = team({ id: 'sep-3', seedNumber: 2, participant: { ...team().participant, id: 'participant-3', name: 'Arizona' } });

/** Vermont (sep-1) beat Gonzaga in the first round, then lost to Arizona in the second, as the API sends them. */
const vermontGames: KnockoutTeamGameDto[] = [
  { roundNumber: 1, opponentId: 'sep-2', outcome: 'WON', score: 81, opponentScore: 76 },
  { roundNumber: 2, opponentId: 'sep-3', outcome: 'LOST', score: 70, opponentScore: 74 },
];

describe('head-to-head leaderboard', () => {
  it('is the entry basketball resolves to through its sport league scoring family', () => {
    expect(basketball.scoringFamily).toBe(ScoringFamily.HEAD_TO_HEAD);
    expect(getLeaderboardUi('KNOCKOUT_ROUND_POINTS', basketball)).toBe(headToHeadUi);
  });

  it('heads Wins and Status after the total, and an Upset column only when the contest has the bonus on, earned or not', () => {
    const bonusOn = headToHeadUi.leaderboard({ ...bracketLeaderboard([plainWin]), upsetBonus: true }, Sport.BASKETBALL);
    const bonusOff = headToHeadUi.leaderboard(bracketLeaderboard([upsetWin]), Sport.BASKETBALL);

    expect(bonusOn.detailColumns.map((column) => column.label)).toEqual(['Wins', 'Upset', 'Status']);
    expect(bonusOff.detailColumns.map((column) => column.label)).toEqual(['Wins', 'Status']);
  });

  it('shows the pick\'s knockout points as its total, its wins, its upset bonus as +N and a green In chip while it is still in', () => {
    const board = headToHeadUi.leaderboard({ ...bracketLeaderboard([upsetWin]), upsetBonus: true }, Sport.BASKETBALL);
    const detail = board.pickDetail('entry-1', upsetWin, team());

    expect(detail.total).toBe('6');
    expect(detail.detailCells.map((cell) => [cell.testId, cell.text, cell.chip])).toEqual([
      ['contest-leaderboard-pick-wins-entry-1-pick-1', '1', undefined],
      ['contest-leaderboard-pick-upset-bonus-entry-1-pick-1', '+5', undefined],
      ['contest-leaderboard-pick-status-entry-1-pick-1', 'In', 'success'],
    ]);
  });

  it('shows a dash, not +0, for a team with no upset bonus', () => {
    const board = headToHeadUi.leaderboard({ ...bracketLeaderboard([plainWin]), upsetBonus: true }, Sport.BASKETBALL);

    expect(board.pickDetail('entry-1', plainWin, team()).detailCells[1]?.text).toBeNull();
  });

  it('shows dashes for a pick not scored yet', () => {
    const unscored = pick(knockout({ points: null, pointsText: null, wins: 0, upsetBonusPoints: 0, isAlive: true }));
    const board = headToHeadUi.leaderboard(bracketLeaderboard([unscored]), Sport.BASKETBALL);
    const detail = board.pickDetail('entry-1', unscored, team());

    expect(detail.total).toBeNull();
    expect(detail.detailCells[0]?.text).toBeNull();
  });

  it('puts the team\'s latest game under its name, with its round, result, opponent and score its way round', () => {
    const out = pick(knockout({ points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: false, outInRoundNumber: 2, games: vermontGames }));
    const board = headToHeadUi.leaderboard({ ...bracketLeaderboard([out]), participants: [team(), gonzaga, arizona] }, Sport.BASKETBALL, context());

    expect(board.pickDetail('entry-1', out, team()).statLine).toBe('Round of 32: lost to Arizona 70–\u206074');
  });

  it('names the opponent by its short name where the field has one, so the line fits a phone row', () => {
    const out = pick(knockout({ points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: false, outInRoundNumber: 2, games: vermontGames }));
    const shortArizona = team({ ...arizona, participant: { ...arizona.participant, name: 'Arizona Wildcats', shortName: 'Arizona' } });
    const board = headToHeadUi.leaderboard({ ...bracketLeaderboard([out]), participants: [team(), gonzaga, shortArizona] }, Sport.BASKETBALL, context());

    expect(board.pickDetail('entry-1', out, team()).statLine).toBe('Round of 32: lost to Arizona 70–⁠74');
  });

  it('opens Wins to every game the team played, by round', () => {
    const out = pick(knockout({ points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: false, outInRoundNumber: 2, games: vermontGames }));
    const board = headToHeadUi.leaderboard({ ...bracketLeaderboard([out]), participants: [team(), gonzaga, arizona] }, Sport.BASKETBALL, context());

    expect(board.pickDetail('entry-1', out, team()).detailCells[0]?.peek).toEqual({
      title: 'Vermont',
      facts: [
        { label: 'First Round', value: 'beat Gonzaga 81–\u206076' },
        { label: 'Round of 32', value: 'lost to Arizona 70–\u206074' },
      ],
    });
  });

  it('says a game the API sends as tied drew, never that the team lost it', () => {
    const level = pick(knockout({
      points: 0, pointsText: '0', wins: 0, upsetBonusPoints: 0, isAlive: true,
      games: [{ roundNumber: 1, opponentId: 'sep-2', outcome: 'TIED', score: 1, opponentScore: 1 }],
    }));
    const board = headToHeadUi.leaderboard({ ...bracketLeaderboard([level]), participants: [team(), gonzaga, arizona] }, Sport.BASKETBALL, context());

    expect(board.pickDetail('entry-1', level, team()).statLine).toBe('First Round: drew with Gonzaga 1–\u20601');
  });

  it('ends a team still in with its next game, its opponent and when it starts, as the API sends them', () => {
    const stillIn = pick(knockout({
      points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: true,
      games: vermontGames.slice(0, 1),
      nextGame: { roundNumber: 2, opponentId: 'sep-3', startsAt: '2026-03-28T22:09:00.000Z', inProgress: false },
    }));
    const board = headToHeadUi.leaderboard({ ...bracketLeaderboard([stillIn]), participants: [team(), gonzaga, arizona] }, Sport.BASKETBALL, context());

    expect(board.pickDetail('entry-1', stillIn, team()).detailCells[0]?.peek?.facts.at(-1))
      .toEqual({ label: 'Round of 32', value: 'vs Arizona · start 2026-03-28T22:09:00.000Z' });
    expect(board.pickDetail('entry-1', stillIn, team()).statLine).toBe('First Round: beat Gonzaga 81–\u206076');
  });

  it('says a team still in is playing now while its next game is live, and names an opponent not decided yet as TBD', () => {
    const playing = pick(knockout({
      points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: true,
      nextGame: { roundNumber: 2, opponentId: null, startsAt: '2026-03-28T22:09:00.000Z', inProgress: true },
    }));
    const board = headToHeadUi.leaderboard({ ...bracketLeaderboard([playing]), participants: [team()] }, Sport.BASKETBALL, context());

    expect(board.pickDetail('entry-1', playing, team()).detailCells[0]?.peek?.facts).toEqual([
      { label: 'Round of 32', value: 'vs TBD · playing now' },
    ]);
  });

  it('opens nothing and shows no line under the name where the board names no rounds', () => {
    const played = pick(knockout({ points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: true, games: vermontGames.slice(0, 1) }));
    const detail = headToHeadUi.leaderboard(bracketLeaderboard([played]), Sport.BASKETBALL).pickDetail('entry-1', played, team());

    expect(detail.detailCells[0]?.peek).toBeUndefined();
    expect(detail.statLine).toBeUndefined();
  });
});

describe('formatKnockoutStatus', () => {
  it('names the round a team went out in, in full, on a grey chip', () => {
    const out = pick(knockout({ points: 1, pointsText: '1', wins: 1, upsetBonusPoints: 0, isAlive: false, outInRoundNumber: 2, games: vermontGames }));
    expect(formatKnockoutStatus(out, team(), Sport.BASKETBALL, context())).toEqual({ text: 'Out · Round of 32', chip: 'neutral' });
  });

  it('names the round the API says the team went out in, Sweet 16 and Elite Eight alike', () => {
    for (const [roundNumber, name] of [[3, 'Sweet 16'], [4, 'Elite Eight']] as const) {
      const out = pick(knockout({ points: 3, pointsText: '3', wins: 2, upsetBonusPoints: 0, isAlive: false, outInRoundNumber: roundNumber }));
      expect(formatKnockoutStatus(out, team(), Sport.BASKETBALL, context()).text).toBe(`Out · ${name}`);
    }
  });

  it('says Out alone for a team out without a lost game, as one a group stage left out', () => {
    const leftOut = pick(knockout({ points: 0, pointsText: '0', wins: 0, upsetBonusPoints: 0, isAlive: false }));
    expect(formatKnockoutStatus(leftOut, team(), Sport.BASKETBALL, context())).toEqual({ text: 'Out', chip: 'neutral' });
  });

  it('says Out alone for a team that lost where the board names no rounds', () => {
    expect(formatKnockoutStatus(pick(knockout({ points: 0, pointsText: '0', wins: 0, upsetBonusPoints: 0, isAlive: false })), team(), Sport.BASKETBALL)).toEqual({ text: 'Out', chip: 'neutral' });
  });

  it('shows the team that won the final as Champion', () => {
    const champion = team({ standing: { id: 'standing-1', position: 1, displayPosition: '1', status: 'COMPLETE', asOf: null, currentRound: 2, golf: null } });
    expect(formatKnockoutStatus(plainWin, champion, Sport.BASKETBALL)).toEqual({ text: 'Champion', chip: 'success' });
  });

  it('shows a withdrawn team in the sport\'s word, and nothing for a team with no knockout result', () => {
    expect(formatKnockoutStatus(plainWin, team({ status: 'WITHDRAWN' }), Sport.BASKETBALL)).toEqual({ text: 'Withdrawn', chip: 'neutral' });
    expect(formatKnockoutStatus(pick(null), team(), Sport.BASKETBALL)).toEqual({ text: null });
  });
});
