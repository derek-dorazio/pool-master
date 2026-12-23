import { TEST_DATA_SOURCE } from '../../support/fed-facts';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
/**
 * A test event's per-Game write (27.2b): which series Games it takes, what it writes through the
 * feed's own Game write, and the follow-ups it collects. The route and its 409 on a real event
 * are the integration suite's.
 */
import type { SportEventRoundMatchGameSync } from '@poolmaster/shared/db';
import { HomeAway, MatchStatus, SlotKind, StartPrecision, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import type { TestSeriesGameRequest } from '@poolmaster/shared/dto';
import { DomainEventType, type DomainEvent } from '../../../packages/core-api/src/modules/domain-events';
import { TestSeriesGameService } from '../../../packages/core-api/src/modules/events/test-series-game-service';
import { SportEventError } from '../../../packages/core-api/src/modules/events/errors';
import { legacyMatch } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';
import { recordingDerivations } from '../../support/event-derivations';
import { UNCONTENDED_SCOPE_LOCKS } from '../../support/in-memory-sport-events';

const GAME_ONE_AT = new Date('2026-05-22T00:00:00Z');
const DECIDED_AT = new Date('2026-05-24T02:30:00Z');

/** Round 1 match 1 of a best of `seriesGames`, with only its Game 1, unplayed. */
function seriesMatch(seriesGames = 7): SportEventRoundMatch {
  return legacyMatch({ id: 'match-1', sportEventId: 'event-1', slot: roundSlot(SlotKind.TOURNAMENT, { seriesGames }), scheduledDate: GAME_ONE_AT, homeSportEventParticipantId: 'home', awaySportEventParticipantId: 'away' });
}

function harness(match: SportEventRoundMatch) {
  const writes: SportEventRoundMatchGameSync[] = [];
  const collected: DomainEvent[] = [];
  // What the write had stored when each derivation ran: the event derives after the write (#3111).
  const writesAtDerive: number[] = [];
  const derivations = recordingDerivations(() => writesAtDerive.push(writes.length));
  const service = new TestSeriesGameService({ derivations, ...UNCONTENDED_SCOPE_LOCKS,
    matches: { findBySportEvent: () => Promise.resolve([match]) },
    games: { applySync: (sync) => { writes.push(sync); return Promise.resolve(); } },
    domainEvents: { collect: (event) => { collected.push(event); return Promise.resolve({ jobs: [], queued: () => undefined }); } },
    now: () => DECIDED_AT,
  });
  const write = (gameNumber: number, body: TestSeriesGameRequest, place = { roundNumber: 1, matchNumber: 1 }) => service.write({ sportEventId: 'event-1', ...place, gameNumber, body }, TEST_DATA_SOURCE);
  return { write, writes, collected, derivations, writesAtDerive };
}

const gameTwo: TestSeriesGameRequest = {
  scheduledAt: '2026-05-24T00:00:00.000Z',
  status: MatchStatus.COMPLETED,
  completedAt: '2026-05-24T02:30:00.000Z',
  sides: [{ sideNumber: 1, score: 2, homeAway: HomeAway.HOME }, { sideNumber: 2, score: 3, homeAway: HomeAway.AWAY }],
};

async function refusal(promise: Promise<unknown>): Promise<[string, number]> {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  if (!(error instanceof SportEventError)) throw new Error(`Expected a SportEventError, got ${String(error)}`);
  return [error.code, error.statusCode];
}

describe('TestSeriesGameService.write', () => {
  it('creates the next Game in its match\'s slot and site with the time, status and scores sent, collects its Games changed and match Game decided events, and hands the results step its match decided', async () => {
    const match = seriesMatch();
    const [gameOne] = match.games;
    const { write, writes, collected, derivations } = harness(match);

    const response = await write(2, gameTwo);

    expect(response.created).toBe(true);
    expect(writes).toHaveLength(1);
    const [sync] = writes;
    expect(sync.providerCode).toBeNull();
    expect([sync.mapped, sync.moved, sync.periods]).toEqual([[], [], []]);
    expect(sync.created).toEqual([{
      id: response.sportEventRoundMatchGameId, sportEventId: 'event-1', sportEventRoundMatchId: 'match-1', sportEventSlotId: gameOne.sportEventSlotId, gameNumber: 2, isNeutralSite: gameOne.isNeutralSite, scheduledDate: new Date(gameTwo.scheduledAt), scheduledDatePrecision: StartPrecision.DATE_TIME,
    }]);
    expect(sync.scores).toEqual([{
      id: response.sportEventRoundMatchGameId, sportEventRoundMatchId: 'match-1', status: MatchStatus.COMPLETED, completedAt: new Date(gameTwo.completedAt ?? ''),
      sides: [{ sideNumber: 1, score: 2, homeAway: HomeAway.HOME, shootoutScore: null }, { sideNumber: 2, score: 3, homeAway: HomeAway.AWAY, shootoutScore: null }],
    }]);
    expect(collected).toEqual([
      { type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId: 'event-1' },
      { type: DomainEventType.MATCH_GAME_DECIDED, sportEventId: 'event-1', sportEventRoundMatchGameId: response.sportEventRoundMatchGameId, decidedAt: DECIDED_AT },
    ]);
    // The match decided is a result change (#3113): raised by the results step, with the event's new results version.
    expect(derivations.results).toEqual([{ type: DomainEventType.GAME_DECIDED, sportEventId: 'event-1', sportEventRoundMatchId: 'match-1', decidedAt: DECIDED_AT }]);
  });

  it('scores a Game already made in place, at its own time, and collects nothing for a Game still to finish', async () => {
    const match = seriesMatch();
    const [gameOne] = match.games;
    const { write, writes, collected } = harness(match);

    const response = await write(1, { scheduledAt: GAME_ONE_AT.toISOString(), status: MatchStatus.IN_PROGRESS, completedAt: null, sides: gameTwo.sides });

    expect(response).toEqual({ sportEventRoundMatchGameId: gameOne.id, created: false });
    expect(writes[0].created).toEqual([]);
    expect(writes[0].scores[0]).toEqual(expect.objectContaining({ id: gameOne.id, status: MatchStatus.IN_PROGRESS, completedAt: null }));
    expect(collected).toEqual([]);
  });

  it('collects no Game decided events when a completed Game is sent again unchanged, and collects them when its scores change', async () => {
    const match = seriesMatch();
    const [gameOne] = match.games;
    const final = { scheduledAt: GAME_ONE_AT.toISOString(), status: MatchStatus.COMPLETED, completedAt: '2026-05-22T02:30:00.000Z', sides: gameTwo.sides };
    const completedGame = { ...gameOne, status: MatchStatus.COMPLETED, sideResults: gameOne.sideResults.map((side) => ({ ...side, score: side.sideNumber === 1 ? 2 : 3 })) };
    const decided = harness({ ...match, games: [completedGame] });

    await decided.write(1, final);
    await decided.write(1, { ...final, sides: [{ ...gameTwo.sides[0], score: 4 }, gameTwo.sides[1]] });

    expect(decided.writes).toHaveLength(2);
    expect(decided.collected.map((event) => event.type)).toEqual([DomainEventType.MATCH_GAME_DECIDED]);
    expect(decided.derivations.results.map((change) => change.type)).toEqual([DomainEventType.GAME_DECIDED]);
    // The resend changes no Game, so derives its event's statuses only; the score change decides it again (#3117).
    expect(decided.derivations.calls.map((call) => call.wrote)).toEqual([[], [EventWrite.GAME_DECIDED]]);
  });

  it('refuses a match the event lacks with 404, and with 422 a single game, a Game past the series, a Game out of turn, a status and completion time that disagree, sides not the match\'s and a new time for a Game already made, writing nothing', async () => {
    const { write, writes } = harness(seriesMatch());
    const single = harness(seriesMatch(1));

    expect(await refusal(write(2, gameTwo, { roundNumber: 1, matchNumber: 2 }))).toEqual(['BRACKET_MATCH_NOT_FOUND', 404]);
    expect(await refusal(single.write(1, gameTwo))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect(await refusal(write(8, gameTwo))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect(await refusal(write(3, gameTwo))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect(await refusal(write(2, { ...gameTwo, completedAt: null }))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect(await refusal(write(2, { ...gameTwo, status: MatchStatus.SCHEDULED }))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect(await refusal(write(2, { ...gameTwo, sides: [gameTwo.sides[0]] }))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect(await refusal(write(2, { ...gameTwo, sides: [gameTwo.sides[0], gameTwo.sides[0]] }))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect(await refusal(write(2, { ...gameTwo, sides: [gameTwo.sides[0], { ...gameTwo.sides[1], sideNumber: 3 }] }))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect(await refusal(write(1, { ...gameTwo, scheduledAt: '2026-05-23T00:00:00.000Z' }))).toEqual(['TEST_SERIES_GAME_INVALID', 422]);
    expect([writes, single.writes]).toEqual([[], []]);
  });

  it('derives the event once, after the Game is written, and nothing for a refused Game (#3111)', async () => {
    const { write, derivations, writesAtDerive } = harness(seriesMatch());

    await refusal(write(3, gameTwo));
    expect(derivations.derived).toEqual([]);

    await write(2, gameTwo);
    expect(derivations.derived).toEqual(['event-1']);
    expect(writesAtDerive).toEqual([1]);
    // A new Game that is final: the event's games changed and a game was decided (#3117).
    expect(derivations.calls).toEqual([{ sportEventId: 'event-1', wrote: [EventWrite.GAMES_CHANGED, EventWrite.GAME_DECIDED] }]);
  });

  it('reports a Game set to CANCELLED, and one set back out of it, as a cancelled Game, which its slot\'s lock reads; a Game played reports none', async () => {
    const cancelled = { ...gameTwo, status: MatchStatus.CANCELLED, completedAt: null };
    const { write, derivations } = harness(seriesMatch());
    await write(1, { ...cancelled, scheduledAt: GAME_ONE_AT.toISOString() });

    const match = seriesMatch();
    const [gameOne] = match.games;
    const uncancelled = harness({ ...match, games: [{ ...gameOne, status: MatchStatus.CANCELLED }] });
    await uncancelled.write(1, { ...gameTwo, scheduledAt: GAME_ONE_AT.toISOString() });
    const played = harness(seriesMatch());
    await played.write(1, { ...gameTwo, scheduledAt: GAME_ONE_AT.toISOString() });

    expect(derivations.calls).toEqual([{ sportEventId: 'event-1', wrote: [EventWrite.GAMES_CANCELLED] }]);
    expect(uncancelled.derivations.calls).toEqual([{ sportEventId: 'event-1', wrote: [EventWrite.GAME_DECIDED, EventWrite.GAMES_CANCELLED] }]);
    expect(played.derivations.calls).toEqual([{ sportEventId: 'event-1', wrote: [EventWrite.GAME_DECIDED] }]);
  });
});
