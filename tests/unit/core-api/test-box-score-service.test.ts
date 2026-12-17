/**
 * A test event's box score (#2031): the service checks the Game, the league and the sides before
 * handing the lines to the one box score writer, and refuses with the route's codes otherwise.
 */
import { SportStat } from '@poolmaster/shared/domain';
import type { StatGame } from '@poolmaster/shared/db';
import { TestBoxScoreService } from '../../../packages/core-api/src/modules/events/test-box-score-service';

const HOME = '00000000-0000-4000-8000-000000000001';
const AWAY = '00000000-0000-4000-8000-000000000002';
const OTHER_TEAM = '00000000-0000-4000-8000-000000000003';
const QB = '00000000-0000-4000-8000-000000000011';
const STRANGER = '00000000-0000-4000-8000-000000000012';

const GAME: StatGame = {
  sportEventRoundMatchGameId: 'game-1',
  sportEventRoundMatchId: 'match-1',
  sportEventId: 'event-1',
  sportLeagueId: 'nfl',
  sportLeagueSeasonId: 'season-2025',
  providerGameId: null,
  sides: [{ sportEventRoundMatchSideId: 'side-home', participantId: HOME }, { sportEventRoundMatchSideId: 'side-away', participantId: AWAY }],
  seasonSlotId: 'slot-sb',
  coveredBySettledPlayerPickContest: false,
  completedAt: null,
  finalBoxScoreRead: false,
};

const line = (teamId: string, participantId = QB) => ({ participantId, teamId, stats: [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 2 }] });

function build({ games = [GAME], inLeague = [HOME, AWAY, OTHER_TEAM, QB], changed = ['game-1'] }: { games?: StatGame[]; inLeague?: string[]; changed?: string[] } = {}) {
  const writes: unknown[] = [];
  const service = new TestBoxScoreService({
    stats: {
      findStatGames: async () => games,
      findLeagueParticipantIds: async () => new Set(inLeague),
    },
    writer: {
      writeTestGame: async (input) => {
        writes.push(input);
        return { changedGameIds: changed, rowCounts: new Map(changed.map((gameId) => [gameId, { before: 0, after: 3 }])), rowsWritten: changed.length === 0 ? 0 : 3, notInGame: [], changedAfterSettlement: [] };
      },
    },
  });
  const write = (lines: Array<ReturnType<typeof line>>, sportEventId = 'event-1') => service.write({ sportLeagueId: 'nfl', sportEventId, sportEventRoundMatchGameId: 'game-1', body: { lines } });
  return { write, writes };
}

describe('a test event\'s box score write', () => {
  it('hands each line to the one box score writer on its Game and answers what changed', async () => {
    const { write, writes } = build();

    await expect(write([line(HOME)])).resolves.toEqual({ changed: true, rowsWritten: 3 });
    expect(writes).toEqual([expect.objectContaining({ sportLeagueId: 'nfl', game: GAME, lines: [expect.objectContaining({ participantId: QB, teamId: HOME })] })]);
  });

  it('answers unchanged when the writer finds every line as stored', async () => {
    const { write } = build({ changed: [] });

    await expect(write([line(AWAY)])).resolves.toEqual({ changed: false, rowsWritten: 0 });
  });

  it('refuses a Game of another event with 404 BOX_SCORE_GAME_NOT_FOUND, writing nothing', async () => {
    const { write, writes } = build();

    await expect(write([line(HOME)], 'event-2')).rejects.toMatchObject({ code: 'BOX_SCORE_GAME_NOT_FOUND', statusCode: 404 });
    expect(writes).toEqual([]);
  });

  it('refuses a player or team outside the league with 422 BOX_SCORE_PLAYER_NOT_IN_LEAGUE, saying which it was, and writes nothing', async () => {
    const { write, writes } = build({ inLeague: [HOME, AWAY, QB] });

    await expect(write([line(HOME, STRANGER)])).rejects.toMatchObject({ code: 'BOX_SCORE_PLAYER_NOT_IN_LEAGUE', statusCode: 422 });
    await expect(write([line(HOME, STRANGER)])).rejects.toThrow(/^Player /);
    await expect(write([line(OTHER_TEAM)])).rejects.toMatchObject({ code: 'BOX_SCORE_PLAYER_NOT_IN_LEAGUE', statusCode: 422 });
    await expect(write([line(OTHER_TEAM)])).rejects.toThrow(/^Team /);
    expect(writes).toEqual([]);
  });

  it('refuses a line naming a stat twice with 400 BAD_REQUEST, writing nothing', async () => {
    const { write, writes } = build();
    const twice = { participantId: QB, teamId: HOME, stats: [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 2 }, { stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }] };

    await expect(write([twice])).rejects.toMatchObject({ code: 'BAD_REQUEST', statusCode: 400 });
    expect(writes).toEqual([]);
  });

  it('refuses a line whose team plays neither side with 422 BOX_SCORE_TEAM_NOT_IN_GAME, writing nothing', async () => {
    const { write, writes } = build();

    await expect(write([line(HOME), line(OTHER_TEAM)])).rejects.toMatchObject({ code: 'BOX_SCORE_TEAM_NOT_IN_GAME', statusCode: 422 });
    expect(writes).toEqual([]);
  });
});
