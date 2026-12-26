/**
 * The event games reader (#3964): each question about an event's games answered from the depth of
 * read it needs, the shape or the schedule, and never from a read that carries a score.
 */
import { expect } from '@jest/globals';
import type { EventMatchStructures } from '@poolmaster/shared/db';
import {
  gameScoreOf,
  matchScoreOf,
  MatchStatus,
  SlotKind,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchSchedule,
  type SportEventRoundMatchStructure,
} from '@poolmaster/shared/domain';
import { EventGamesReader } from '../../../packages/core-api/src/modules/events/event-games-reader';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';

const WILD_CARD = roundSlot(SlotKind.WEEK, { seasonSlotId: 'season-wild-card' });
const DIVISIONAL = roundSlot(SlotKind.WEEK, { seasonSlotId: 'season-divisional' });

/** A match as its shape: a built match less its Games. */
function shapeOf({ games: _games, ...shape }: SportEventRoundMatchResults): SportEventRoundMatchStructure {
  return shape;
}

/** A match as its schedule: a built match with each Game less its side results. */
function scheduleOf(match: SportEventRoundMatchResults): SportEventRoundMatchSchedule {
  return { ...match, games: match.games.map(({ sideResults: _sideResults, ...game }) => game) };
}

const WON = legacyMatch({
  id: 'wild-card-1', sportEventId: 'event-1', roundNumber: 1, matchNumber: 1, status: MatchStatus.COMPLETED, slot: WILD_CARD,
  awaySportEventParticipantId: 'row-bills', homeSportEventParticipantId: 'row-chiefs', winnerSide: MatchSide.AWAY, awayScore: 27, homeScore: 24,
});
const UNDER_WAY = legacyMatch({
  id: 'wild-card-2', sportEventId: 'event-1', roundNumber: 1, matchNumber: 2, status: MatchStatus.IN_PROGRESS, slot: WILD_CARD,
  awaySportEventParticipantId: 'row-eagles', homeSportEventParticipantId: 'row-cowboys',
});
const WAITING = legacyMatch({
  id: 'divisional-1', sportEventId: 'event-1', roundNumber: 2, matchNumber: 1, slot: DIVISIONAL, awaySportEventParticipantId: 'row-bills',
});
const OTHER_EVENT = legacyMatch({
  id: 'week-1', sportEventId: 'event-2', roundNumber: 1, matchNumber: 1, slot: WILD_CARD, awaySportEventParticipantId: 'row-jets', homeSportEventParticipantId: 'row-giants',
});
const STORED = [WON, UNDER_WAY, WAITING, OTHER_EVENT];

/** The reader over a match repository holding `STORED`, recording which read each question made. */
function reader() {
  const reads: string[] = [];
  const of = (sportEventIds: readonly string[]) => STORED.filter((match) => sportEventIds.includes(match.sportEventId));
  const games = new EventGamesReader({
    matches: {
      findStructuresBySportEvents: async (sportEventIds): Promise<EventMatchStructures> => {
        reads.push(`shapes:${sportEventIds.join(',')}`);
        return { matches: of(sportEventIds).map(shapeOf), slotTeams: new Map() };
      },
      findSchedulesBySportEvents: async (sportEventIds) => {
        reads.push(`schedules:${sportEventIds.join(',')}`);
        return of(sportEventIds).map(scheduleOf);
      },
    },
  });
  return { games, reads };
}

describe('EventGamesReader', () => {
  it('names the field rows seated on a side of the event\'s games, each once, and none of another event\'s, from one read of the shapes', async () => {
    const { games, reads } = reader();

    const seated = await games.seatedFieldRows('event-1');

    expect([...seated].sort()).toEqual(['row-bills', 'row-chiefs', 'row-cowboys', 'row-eagles']);
    expect(reads).toEqual(['shapes:event-1']);
  });

  it('seats no field row for an event with no games', async () => {
    expect((await reader().games.seatedFieldRows('event-9')).size).toBe(0);
  });

  it('names the loser of a decided game of an earlier slot as knocked out, and nobody from a game under way or from a slot not named earlier', async () => {
    const { games, reads } = reader();

    expect([...await games.knockedOutBefore('event-1', new Set([WILD_CARD.seasonSlotId]))]).toEqual(['row-chiefs']);
    expect([...await games.knockedOutBefore('event-1', new Set([DIVISIONAL.seasonSlotId]))]).toEqual([]);
    expect(reads).toEqual(['shapes:event-1', 'shapes:event-1']);
  });

  it('counts each event\'s games in one read of the shapes, and 0 for an event with none', async () => {
    const { games, reads } = reader();

    const counts = await games.gameCounts(['event-1', 'event-2', 'event-9']);

    expect([...counts]).toEqual([['event-1', { games: 3 }], ['event-2', { games: 1 }], ['event-9', { games: 0 }]]);
    expect(reads).toEqual(['shapes:event-1,event-2,event-9']);
  });

  it('hands a rule over the bracket each event\'s matches with no Game on them', async () => {
    const { games, reads } = reader();

    const shapes = await games.bracketShapes(['event-1', 'event-2']);

    expect(shapes.map((match) => match.id)).toEqual(['wild-card-1', 'wild-card-2', 'divisional-1', 'week-1']);
    expect(shapes.some((match) => 'games' in match)).toBe(false);
    expect(reads).toEqual(['shapes:event-1,event-2']);
  });

  it('hands a rule over game times each Game\'s kickoff, lock, status and sides from the schedule read, with no result on any Game', async () => {
    const { games, reads } = reader();

    const schedules = await games.gameSchedules(['event-1']);

    expect(schedules.map((match) => match.games.map((game) => [game.id, game.status, game.locksAt, game.sides.map((side) => side.sideNumber)]))).toEqual(
      [WON, UNDER_WAY, WAITING].map((match) => match.games.map((game) => [game.id, game.status, game.locksAt, [1, 2]])),
    );
    expect(schedules.flatMap((match) => match.games).some((game) => 'sideResults' in game)).toBe(false);
    expect(reads).toEqual(['schedules:event-1']);
  });
});

describe('a match read as its shape or its schedule', () => {
  it('cannot be handed to a score helper: only a match read with its results compiles there', () => {
    const results = WON;
    const schedule = scheduleOf(WON);
    const shape = shapeOf(WON);
    const scheduledGame = expectDefined(schedule.games.at(0));

    expect(matchScoreOf(results, 1)).toBe(27);
    // Never run: each line is here for the compiler to refuse.
    const refused = [
      // @ts-expect-error A schedule's Games carry no side results, so a schedule cannot be asked for a score.
      () => matchScoreOf(schedule, 1),
      // @ts-expect-error A shape has no Games at all.
      () => matchScoreOf(shape, 1),
      // @ts-expect-error A scheduled Game has no side results to read a score from.
      () => gameScoreOf(scheduledGame, 1),
    ];
    expect(refused).toHaveLength(3);
  });
});
