/**
 * The game results reader (#3964, #4052): the one owner of the questions about a Game's score, each
 * asking its repository for one slot of one event or for one named Game. Only a leaderboard fan-out
 * joins several slots into one statement, each board given its own.
 */
import { describe, expect, it } from '@jest/globals';
import { MatchStatus, SlotKind, type SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { GameResultsReader } from '../../../packages/core-api/src/modules/events/game-results-reader';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';

const WEEK_1 = roundSlot(SlotKind.WEEK, { seasonSlotId: 'season-week-1' });
const WEEK_2 = roundSlot(SlotKind.WEEK, { seasonSlotId: 'season-week-2' });

function game(id: string, sportEventId: string, slot: typeof WEEK_1): SportEventRoundMatchResults {
  return legacyMatch({
    id, sportEventId, roundNumber: 1, slot, status: MatchStatus.COMPLETED,
    awaySportEventParticipantId: `${id}-away`, homeSportEventParticipantId: `${id}-home`, winnerSide: MatchSide.HOME, awayScore: 10, homeScore: 24,
  });
}

const STORED = [game('bills-jets', 'event-1', WEEK_1), game('chiefs-raiders', 'event-2', WEEK_2)];

function reader() {
  const reads: string[] = [];
  const results = new GameResultsReader({
    matches: {
      findResultsInSeasonSlot: async (sportEventId, seasonSlotId) => {
        reads.push(`slot:${sportEventId}:${seasonSlotId}`);
        return STORED.filter((match) => match.sportEventId === sportEventId && match.slot.seasonSlotId === seasonSlotId);
      },
      findResultsByGameIds: async (gameIds) => {
        reads.push(`games:${gameIds.join(',')}`);
        return STORED.flatMap(({ games, ...match }) => games.filter((each) => gameIds.includes(each.id)).map((each) => ({ match, game: each })));
      },
      findMatchResults: async (matchId) => {
        reads.push(`match:${matchId}`);
        return STORED.find((match) => match.id === matchId) ?? null;
      },
      findResultsBySportEvent: async (sportEventId) => {
        reads.push(`event:${sportEventId}`);
        return STORED.filter((match) => match.sportEventId === sportEventId);
      },
      roundHoldsPeriodScore: async (sportEventId, roundNumber) => {
        reads.push(`roundScored:${sportEventId}:${String(roundNumber)}`);
        return sportEventId === 'event-1' && roundNumber === 1;
      },
    },
    slotsBatch: {
      findResultsOfSlots: async (slots) => {
        reads.push(`slots:${slots.map((slot) => `${slot.sportEventId}/${slot.seasonSlotId}`).join(',')}`);
        return STORED;
      },
    },
  });
  return { results, reads };
}

describe('GameResultsReader', () => {
  it('answers one slot of one event with its games\' scores, asking for that slot alone', async () => {
    const { results, reads } = reader();

    const [match, ...others] = await results.slotResults('event-1', WEEK_1.seasonSlotId);

    expect([match.id, others.length]).toEqual(['bills-jets', 0]);
    expect(expectDefined(match.games.at(0)).sideResults.map((side) => side.score).sort((left, right) => (left ?? 0) - (right ?? 0))).toEqual([10, 24]);
    expect(reads).toEqual(['slot:event-1:season-week-1']);
  });

  it('answers the one Game a row names with its match, and null for a Game that is gone', async () => {
    const { results, reads } = reader();
    const { id } = expectDefined(STORED[1].games.at(0));

    const found = expectDefined(await results.gameResult(id) ?? undefined);

    expect([found.match.id, found.game.id]).toEqual(['chiefs-raiders', id]);
    await expect(results.gameResult('no-such-game')).resolves.toBeNull();
    expect(reads).toEqual([`games:${id}`, 'games:no-such-game']);
  });

  it('answers the Games several rows name in one read', async () => {
    const { results, reads } = reader();
    const ids = STORED.map((match) => expectDefined(match.games.at(0)).id);

    const found = await results.gameResults(ids);

    expect(found.map(({ match }) => match.id)).toEqual(['bills-jets', 'chiefs-raiders']);
    expect(reads).toEqual([`games:${ids.join(',')}`]);
  });

  it('answers the one match an edit changed with its scores, and fails, naming it, for a match that is gone', async () => {
    const { results, reads } = reader();

    expect((await results.matchResults('chiefs-raiders')).id).toBe('chiefs-raiders');
    await expect(results.matchResults('no-such-match')).rejects.toThrow('Match no-such-match was not found.');
    expect(reads).toEqual(['match:chiefs-raiders', 'match:no-such-match']);
  });

  it('answers an event\'s matches with their scores, and whether a round holds a period score, each from its own read', async () => {
    const { results, reads } = reader();

    expect((await results.eventResults('event-2')).map((match) => match.id)).toEqual(['chiefs-raiders']);
    expect([await results.roundHoldsPeriodScore('event-1', 1), await results.roundHoldsPeriodScore('event-1', 2)]).toEqual([true, false]);
    expect(reads).toEqual(['event:event-2', 'roundScored:event-1:1', 'roundScored:event-1:2']);
  });

  it('reads the slots of leaderboards built side by side in one read, giving each board only its own slot\'s games', async () => {
    const { results, reads } = reader();
    const boards = results.batchedForLeaderboards();

    const answers = await Promise.all([
      boards.slotResults('event-1', WEEK_1.seasonSlotId),
      boards.slotResults('event-2', WEEK_2.seasonSlotId),
      boards.slotResults('event-1', WEEK_2.seasonSlotId),
    ]);

    expect(answers.map((matches) => matches.map((match) => match.id))).toEqual([['bills-jets'], ['chiefs-raiders'], []]);
    expect(reads).toEqual(['slots:event-1/season-week-1,event-2/season-week-2,event-1/season-week-2']);
  });
});
