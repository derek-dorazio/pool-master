/**
 * The results of a round the whole field plays, as a root admin reads and corrects them (#3284),
 * against real Postgres: each competitor's result with its source, in finishing order, in the same
 * statements however many compete.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { zErrorEnvelope, zEventResultsResponse } from '@poolmaster/contract/sdk/schemas';
import { AdminOverrideFact, AdminOverrideKind, GameSideStatus, MatchStatus } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { afterSportEventsWorlds, at, postgresSportEvents } from '../contracts/sport-events-world';
import { asWriteRouteCalls, createTestUser, getApp, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectConstantQueries } from '../query-scaling';

beforeAll(async () => { await setupIntegrationTests(); });
afterAll(async () => {
  await afterSportEventsWorlds();
  await teardownIntegrationTests();
});

/** A two-round golf event whose first round each golfer finished, each a stroke behind the one before; the last one withdrew with no place. */
async function playedRound(golfers: number) {
  const w = await postgresSportEvents();
  const league = await w.sportLeague();
  const sportEventId = await w.event(league, { startsAt: at(7) });
  await w.roundsOn(sportEventId, 2);
  const rows: string[] = [];
  for (let index = 0; index < golfers; index += 1) rows.push(await w.enter(sportEventId, await w.participant(league.id, `Golfer ${String(index + 1).padStart(2, '0')}`)));
  await w.fieldGames.applyResults(sportEventId, {
    standingsBefore: [], standings: [], writtenAt: new Date(),
    games: [{
      roundNumber: 1, status: MatchStatus.COMPLETED, completedAt: at(7.5),
      // Written last place first, so the order read is the answer's own.
      sides: rows.map((sportEventParticipantId, index) => ({
        sportEventParticipantId, score: 70 + index, scoreToPar: index - 2, periodsCompleted: 18, startPosition: null,
        position: index === golfers - 1 ? null : index + 1, status: index === golfers - 1 ? GameSideStatus.DID_NOT_FINISH : GameSideStatus.FINISHED,
      })).reverse(),
    }],
  });
  return { w, sportEventId, rows, headers: (await createTestUser({ isRootAdmin: true })).headers };
}

const readRound = (sportEventId: string, roundNumber: number, headers: Record<string, string>) =>
  getApp().inject({ method: 'GET', url: `/api/v1/events/${sportEventId}/rounds/${String(roundNumber)}/results`, headers });

describe('GET /api/v1/events/:eventId/rounds/:roundNumber/results', () => {
  it('answers each competitor\'s round by finishing place, one with no place last, a corrected one as the admin\'s and the rest as the feed\'s', async () => {
    const { w, sportEventId, rows, headers } = await playedRound(3);
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const side = expectDefined((await w.fieldGames.findResults(sportEventId)).find((result) => result.sportEventParticipantId === rows[1]));
    await asWriteRouteCalls(integrationAdapters().adminOverrides).open({
      subject: { fact: AdminOverrideFact.STROKE_PLAY_ROUND, subjectId: side.sideResultId }, kind: AdminOverrideKind.CORRECTION, enteredByUserId: admin.id, enteredAt: at(8), note: 'Scorecard misread.',
    });

    const response = await readRound(sportEventId, 1, headers);

    expect(response.statusCode).toBe(200);
    const [game, ...others] = zEventResultsResponse.parse(response.json()).games;
    expect(others).toEqual([]);
    expect(expectDefined(game).values).toEqual([{ fact: 'GAME_STATUS', value: { fact: 'GAME_STATUS', status: 'COMPLETED' }, source: 'FEED', adminOverride: null, entryRefusal: 'SPORT_EVENT_NOT_BRACKET' }]);
    expect(expectDefined(game).sides.map(({ sportEventParticipantId, name, values }) => [sportEventParticipantId, name, values.map(({ fact, source, entryRefusal }) => [fact, source, entryRefusal])])).toEqual([
      [rows[0], 'Golfer 01', [['STROKE_PLAY_ROUND', 'FEED', null]]],
      [rows[1], 'Golfer 02', [['STROKE_PLAY_ROUND', 'ADMIN', null]]],
      [rows[2], 'Golfer 03', [['STROKE_PLAY_ROUND', 'FEED', null]]],
    ]);
    expect(expectDefined(expectDefined(game).sides[1]).values[0]).toMatchObject({ value: { strokes: 71, scoreToPar: -1, thru: 18 }, adminOverride: { enteredBy: { id: admin.id }, note: 'Scorecard misread.' } });
  });

  it('answers no Game for a round not yet played, and refuses a round the event lacks, an unknown event and anyone but a root admin', async () => {
    const { sportEventId, headers } = await playedRound(1);

    expect((await readRound(sportEventId, 2, headers)).json()).toEqual({ games: [] });
    expect(zErrorEnvelope.parse((await readRound(sportEventId, 9, headers)).json()).error.code).toBe('ROUND_NOT_FOUND');
    expect(zErrorEnvelope.parse((await readRound(randomUUID(), 1, headers)).json()).error.code).toBe('EVENT_NOT_FOUND');
    expect((await readRound(sportEventId, 1, (await createTestUser()).headers)).statusCode).toBe(403);
  });

  it('sends the same statements for 2 competitors as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/rounds/{roundNumber}/results',
      seed: playedRound,
      call: async ({ sportEventId, headers }) => zEventResultsResponse.parse((await readRound(sportEventId, 1, headers)).json()),
      rowsShown: ({ games }) => expectDefined(games[0]).sides.length,
    });
  });
});
