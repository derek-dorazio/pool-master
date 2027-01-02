import { describe, expect, it } from 'vitest';
import { survivorGameLine, survivorPickLabel, survivorResultLine, survivorStandingDetail, type SurvivorWeekPick } from './survivor-board';
import { survivorLeaderboardFixture } from './test/pick-em-fixtures';

type Game = NonNullable<SurvivorWeekPick['game']>;

const kickoff = (startsAt: string) => `kickoff ${startsAt}`;

/** A week's pick, the Chiefs' and survived unless told otherwise. */
function pick(overrides: Partial<SurvivorWeekPick> = {}): SurvivorWeekPick {
  return { outcome: 'SURVIVED', team: 'Kansas City Chiefs', teamShortName: 'KC', game: null, ...overrides };
}

function game(overrides: Partial<Game> = {}): Game {
  return {
    opponent: 'Buffalo Bills', opponentShortName: 'BUF', sideNumber: 2, homeAway: 'HOME',
    scheduledDate: '2026-11-15T18:00:00.000Z', status: 'COMPLETED', outcome: 'WON', teamScore: 27, opponentScore: 20, ...overrides,
  };
}

describe('survivorStandingDetail', () => {
  const still = { alive: true, eliminatedInSlotId: null };
  const out = { alive: false, livesLeft: 0 };
  const board = survivorLeaderboardFixture();
  const twoLives = { ...board, rules: { ...board.rules, lives: 2 } };

  it('adds nothing for an entry still in on the contest\'s one life', () => {
    expect(survivorStandingDetail({ ...still, livesLeft: 1 }, board)).toBeUndefined();
  });

  it('reads "2 lives" for an entry in a two-life contest that has lost none, and "1 life left" once it has lost one', () => {
    expect(survivorStandingDetail({ ...still, livesLeft: 2 }, twoLives)).toBe('2 lives');
    expect(survivorStandingDetail({ ...still, livesLeft: 1 }, twoLives)).toBe('1 life left');
  });

  it('adds no lives for an entry still in when the contest is over and the API counts none', () => {
    expect(survivorStandingDetail({ ...still, livesLeft: null }, twoLives)).toBeUndefined();
  });

  it('names the week an entry went out in by that week\'s slot and name, never its place in the contest', () => {
    // A contest from NFL Week 5: its first week is called Week 5.
    const fromWeek5 = { ...board, weeks: [{ ...board.weeks[0], contestSeasonSlotId: 'slot-nfl-week-5', name: 'Week 5' }] };
    expect(survivorStandingDetail({ ...out, eliminatedInSlotId: 'slot-nfl-week-5' }, fromWeek5)).toBe('Week 5');
    expect(survivorStandingDetail({ ...out, eliminatedInSlotId: 'slot-week-2' }, board)).toBe('Week 2');
  });

  it('names no week for an entry out in a week the board does not list, or with no week named', () => {
    expect(survivorStandingDetail({ ...out, eliminatedInSlotId: 'slot-week-9' }, board)).toBeUndefined();
    expect(survivorStandingDetail({ ...out, eliminatedInSlotId: null }, board)).toBeUndefined();
  });
});

describe('survivorPickLabel', () => {
  it('names a team by its code, or by its name when it has none', () => {
    expect(survivorPickLabel({ team: 'Kansas City Chiefs', teamShortName: 'KC' })).toBe('KC');
    expect(survivorPickLabel({ team: 'Kansas City Chiefs', teamShortName: null })).toBe('Kansas City Chiefs');
  });
});

describe('survivorGameLine', () => {
  it('reads "KC v BUF" at home, "KC at BUF" away and "KC vs BUF" at a neutral site', () => {
    expect(survivorGameLine(pick({ game: game() }))).toBe('KC v BUF');
    expect(survivorGameLine(pick({ game: game({ sideNumber: 1, homeAway: 'AWAY' }) }))).toBe('KC at BUF');
    expect(survivorGameLine(pick({ game: game({ homeAway: 'NONE' }) }))).toBe('KC vs BUF');
  });

  it('uses full names where a team has no code, and the team alone without a game', () => {
    expect(survivorGameLine(pick({ teamShortName: null, game: game({ opponentShortName: null }) }))).toBe('Kansas City Chiefs v Buffalo Bills');
    expect(survivorGameLine(pick())).toBe('KC');
    expect(survivorGameLine(pick({ team: null, teamShortName: null, outcome: 'ELIMINATED' }))).toBe('No pick');
  });
});

describe('survivorResultLine', () => {
  it('says a survived week was won, with its score', () => {
    expect(survivorResultLine(pick({ game: game() }), kickoff)).toBe('✓ Won 27–⁠20');
  });

  it('says a lost week was lost, and that it cost a life or put the entry out', () => {
    expect(survivorResultLine(pick({ outcome: 'LIFE_LOST', game: game({ outcome: 'LOST', teamScore: 20, opponentScore: 24 }) }), kickoff)).toBe('✗ Lost 20–⁠24 · Life lost');
    expect(survivorResultLine(pick({ outcome: 'ELIMINATED', game: game({ outcome: 'LOST', teamScore: 20, opponentScore: 24 }) }), kickoff)).toBe('✗ Lost 20–⁠24 · Out');
  });

  it('still says a week settled as lost was lost when its game has been corrected to a win since, until the week is settled again', () => {
    expect(survivorResultLine(pick({ outcome: 'ELIMINATED', game: game({ outcome: 'WON', teamScore: null, opponentScore: null }) }), kickoff)).toBe('✗ Lost · Out');
  });

  it('says a lost week whose game ended level was tied by the API\'s own result, in a settled week too, where it sends no scores', () => {
    expect(survivorResultLine(pick({ outcome: 'ELIMINATED', game: game({ outcome: 'TIED', teamScore: 20, opponentScore: 20 }) }), kickoff)).toBe('✗ Tied 20–⁠20 · Out');
    expect(survivorResultLine(pick({ outcome: 'ELIMINATED', game: game({ outcome: 'TIED', teamScore: null, opponentScore: null }) }), kickoff)).toBe('✗ Tied · Out');
    expect(survivorResultLine(pick({ outcome: 'ELIMINATED', game: game({ outcome: 'LOST', teamScore: null, opponentScore: null }) }), kickoff)).toBe('✗ Lost · Out');
  });

  it('says a week with no pick cost a life or put the entry out', () => {
    expect(survivorResultLine(pick({ outcome: 'LIFE_LOST', team: null, teamShortName: null }), kickoff)).toBe('✗ No pick · Life lost');
    expect(survivorResultLine(pick({ outcome: 'ELIMINATED', team: null, teamShortName: null }), kickoff)).toBe('✗ No pick · Out');
  });

  it('gives a game still to come its kickoff, a game under way "Playing now", and a cancelled game its status', () => {
    expect(survivorResultLine(pick({ outcome: 'PENDING', game: game({ status: 'SCHEDULED', teamScore: null, opponentScore: null }) }), kickoff))
      .toBe('kickoff 2026-11-15T18:00:00.000Z');
    expect(survivorResultLine(pick({ outcome: 'PENDING', game: game({ status: 'SCHEDULED', scheduledDate: null }) }), kickoff)).toBe('Time to be set');
    expect(survivorResultLine(pick({ outcome: 'PENDING', game: game({ status: 'IN_PROGRESS' }) }), kickoff)).toBe('Playing now');
    expect(survivorResultLine(pick({ outcome: 'SURVIVED', game: game({ status: 'CANCELLED' }) }), kickoff)).toBe('Cancelled · counts as survived');
  });

  it('says nothing more for a pick still hidden', () => {
    expect(survivorResultLine(pick({ outcome: 'PENDING', team: null, teamShortName: null }), kickoff)).toBe('Hidden until kickoff');
  });
});
