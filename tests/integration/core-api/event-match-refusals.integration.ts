/**
 * A root admin's round, match and tiebreaker saves refused over HTTP against real Postgres
 * (#2683): each refusal answers its code and leaves the event as it was. The events are test
 * events of a football league of the test's own, inserted as the sync would make them; every
 * save goes through the routes.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { MatchStatus, ParticipantType, PeriodUnit, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { freshEventEdition } from '../../support/event-edition';
import { createMatchRow } from '../../support/match-rows';
import { insertTestSportLeague } from '../../support/test-sport-league';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import type { RoundCallOffResponse } from '@poolmaster/shared/dto';
import { createSlottedEvent } from '../../support/slotted-events';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const errorOf = (response: { statusCode: number; json: () => unknown }) => [response.statusCode, zErrorEnvelope.safeParse(response.json()).data?.error.code ?? response.statusCode];
const KICKOFF = new Date('2099-09-12T17:00:00.000Z');

/**
 * A released football test event on one test slot with four teams: with `rounds` 1 a week of two
 * games, which forms no bracket; with `rounds` 2 two semifinals and a final, which does.
 */
async function footballEvent({ rounds }: { rounds: 1 | 2 }) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Match Refusals ${randomUUID().slice(0, 8)}` });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: league.id, championshipYear: 2099 });
  const event = await createSlottedEvent(prisma, { ...edition, name: `Week ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED, slots: [{ startsAt: KICKOFF }], isTestData: true, rounds });
  const eventRounds = await prisma.sportEventRound.findMany({ where: { sportEventId: event.id }, orderBy: { roundNumber: 'asc' } });
  const [first, final] = [eventRounds.at(0), eventRounds.at(1)];
  const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  // Its games are kept by quarter, as a football slot's are.
  const { sportLeagueCompetitionSlotId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueCompetitionSlotId: true } });
  await prisma.sportLeagueCompetitionSlot.update({ where: { id: sportLeagueCompetitionSlotId }, data: { periodUnit: PeriodUnit.QUARTER, periodCount: 4 } });
  const sportEventSlotId = (await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } })).id;
  const teams = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: ['Bears', 'Lions', 'Packers', 'Vikings'].map((name) => ({ sportLeagueId: league.id, name: `${name} ${randomUUID().slice(0, 4)}`, participantType: ParticipantType.TEAM })),
    select: { id: true },
  });
  const field = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })), select: { id: true } });
  const fieldRow = (index: number) => field[index]?.id ?? null;
  if (first === undefined) throw new Error('The event has no first round');
  const matches = [
    await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: first.id, sportEventSlotId, matchNumber: 1, teams: [fieldRow(0), fieldRow(1)], isNeutralSite: false, scheduledDate: KICKOFF }),
    await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: first.id, sportEventSlotId, matchNumber: 2, teams: [fieldRow(2), fieldRow(3)], isNeutralSite: false, scheduledDate: KICKOFF }),
  ];
  if (final !== undefined) {
    await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: final.id, sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: true, scheduledDate: final.scheduledDate });
  }
  const gameOf = async (matchIndex: number) => (await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: matches[matchIndex]?.id }, select: { id: true } })).id;
  return { event, seasonSlotId, gameOf, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

const matchStatuses = (sportEventId: string) => getPrisma().sportEventRoundMatch.findMany({
  where: { sportEventId }, orderBy: [{ sportEventRoundId: 'asc' }, { matchNumber: 'asc' }], select: { status: true, matchNumber: true },
});

/** Every root admin's entry carries its note, on a test event as on any (#3870). */
const ADMIN_NOTE = 'The league published it.';

describe('a root admin\'s round and match saves refused (#2683)', () => {
  it('refuses a rescheduled round the event lacks with 404 ROUND_NOT_FOUND, moving none of its rounds', async () => {
    const { event, rootAdmin } = await footballEvent({ rounds: 1 });

    const refused = await getApp().inject({
      method: 'PATCH', url: `/api/v1/events/${event.id}/rounds`, headers: rootAdmin.headers,
      payload: { rounds: [{ roundNumber: 1, scheduledDate: '2099-09-13T17:00:00.000Z' }, { roundNumber: 9, scheduledDate: '2099-09-13T17:00:00.000Z' }] },
    });

    expect(errorOf(refused)).toEqual([404, 'ROUND_NOT_FOUND']);
    await expect(getPrisma().sportEventRound.findMany({ where: { sportEventId: event.id }, select: { scheduledDate: true } })).resolves.toEqual([{ scheduledDate: KICKOFF }]);
  });

  it('takes a kickoff entered on a test event no provider feeds the same way as on any event: a day-only kickoff is filled with a FILL override holding the note, and a timed one is refused with 409 GAME_KICKOFF_FED', async () => {
    const { event, gameOf, rootAdmin } = await footballEvent({ rounds: 1 });
    const gameId = await gameOf(0);
    const timed = await getApp().inject({
      method: 'PUT', url: `/api/v1/events/${event.id}/games/${await gameOf(1)}/kickoff`, headers: rootAdmin.headers, payload: { kickoff: '2099-09-13T20:00:00.000Z', note: ADMIN_NOTE },
    });
    expect(errorOf(timed)).toEqual([409, 'GAME_KICKOFF_FED']);
    // Game 1's kickoff is its match's: stated as a day only, which a root admin fills with its time.
    await getPrisma().sportEventRoundMatch.updateMany({ where: { games: { some: { id: gameId } } }, data: { scheduledDatePrecision: 'DATE' } });

    const entered = await getApp().inject({
      method: 'PUT', url: `/api/v1/events/${event.id}/games/${gameId}/kickoff`, headers: rootAdmin.headers, payload: { kickoff: '2099-09-13T20:00:00.000Z', note: 'The league published it.' },
    });

    expect(entered.statusCode).toBe(200);
    await expect(getPrisma().adminOverride.findMany({ where: { sportEventRoundMatchGameId: gameId, fact: 'GAME_KICKOFF' }, select: { kind: true, note: true } })).resolves.toEqual([{ kind: 'FILL', note: 'The league published it.' }]);
  });

  it('refuses to cancel a game of a bracket with 422 MATCH_IN_BRACKET: a bracket cannot lose a game', async () => {
    const { event, gameOf, rootAdmin } = await footballEvent({ rounds: 2 });

    const refused = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/games/${await gameOf(0)}/status`, headers: rootAdmin.headers, payload: { status: MatchStatus.CANCELLED, note: ADMIN_NOTE } });

    expect(errorOf(refused)).toEqual([422, 'MATCH_IN_BRACKET']);
    expect((await matchStatuses(event.id)).map((match) => match.status)).toEqual([MatchStatus.SCHEDULED, MatchStatus.SCHEDULED, MatchStatus.SCHEDULED]);
  });

  it('cancels a game of a week, then refuses a side\'s line for it with 409 MATCH_CANCELLED and it as the slot\'s tiebreaker game with 409 TIEBREAKER_GAME_NOT_ELIGIBLE, leaving it cancelled', async () => {
    const { event, seasonSlotId, gameOf, rootAdmin } = await footballEvent({ rounds: 1 });
    const cancelled = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/games/${await gameOf(0)}/status`, headers: rootAdmin.headers, payload: { status: MatchStatus.CANCELLED, note: ADMIN_NOTE } });
    expect([cancelled.statusCode, cancelled.statusCode === 200 ? '' : cancelled.body]).toEqual([200, '']);

    // A side's line of the cancelled game (#3284).
    const period = await getApp().inject({
      method: 'PUT', url: `/api/v1/events/${event.id}/games/${await gameOf(0)}/sides/1/line`, headers: rootAdmin.headers,
      payload: { periodScores: [{ kind: 'REGULAR', periodNumber: 1, score: 7 }], note: ADMIN_NOTE },
    });
    const tiebreaker = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/tiebreaker-game`, headers: rootAdmin.headers, payload: { gameId: await gameOf(0) } });

    expect(errorOf(period)).toEqual([409, 'MATCH_CANCELLED']);
    expect(errorOf(tiebreaker)).toEqual([409, 'TIEBREAKER_GAME_NOT_ELIGIBLE']);
    expect(await matchStatuses(event.id)).toEqual([{ matchNumber: 1, status: MatchStatus.CANCELLED }, { matchNumber: 2, status: MatchStatus.SCHEDULED }]);
  });

  it('refuses a seed change on a released head-to-head event with no seats with 409 SPORT_EVENT_SEEDS_LOCKED, seeding no one', async () => {
    const { event, rootAdmin } = await footballEvent({ rounds: 1 });
    const prisma = getPrisma();
    const row = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });

    const seeded = await getApp().inject({
      method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: rootAdmin.headers,
      payload: { note: null, participants: [{ sportEventParticipantId: row.id, seedNumber: 3 }] },
    });

    expect(errorOf(seeded)).toEqual([409, 'SPORT_EVENT_SEEDS_LOCKED']);
    expect((await prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: row.id }, select: { seedNumber: true } })).seedNumber).toBeNull();
  });

  it('refuses a side\'s line and a status for a Game the event does not have with 404 BRACKET_MATCH_NOT_FOUND, writing neither', async () => {
    const { event, rootAdmin } = await footballEvent({ rounds: 1 });
    const missing = randomUUID();

    const line = await getApp().inject({
      method: 'PUT', url: `/api/v1/events/${event.id}/games/${missing}/sides/1/line`, headers: rootAdmin.headers,
      payload: { periodScores: [{ kind: 'REGULAR', periodNumber: 1, score: 7 }], note: ADMIN_NOTE },
    });
    const status = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/games/${missing}/status`, headers: rootAdmin.headers, payload: { status: MatchStatus.CANCELLED, note: ADMIN_NOTE } });

    expect([errorOf(line), errorOf(status)]).toEqual([[404, 'BRACKET_MATCH_NOT_FOUND'], [404, 'BRACKET_MATCH_NOT_FOUND']]);
    expect(await matchStatuses(event.id)).toEqual([{ matchNumber: 1, status: MatchStatus.SCHEDULED }, { matchNumber: 2, status: MatchStatus.SCHEDULED }]);
  });

  it('refuses a game the feed calls under way as the slot\'s tiebreaker game with 409 TIEBREAKER_GAME_STARTED, though the slot\'s lock is still ahead, choosing nothing', async () => {
    const { event, seasonSlotId, gameOf, rootAdmin } = await footballEvent({ rounds: 1 });
    // The feed calls the first game under way early, ahead of its kickoff and the slot's lock.
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: await gameOf(0) }, data: { status: MatchStatus.IN_PROGRESS } });

    const refused = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/tiebreaker-game`, headers: rootAdmin.headers, payload: { gameId: await gameOf(0) } });

    expect(errorOf(refused)).toEqual([409, 'TIEBREAKER_GAME_STARTED']);
    await expect(getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { tiebreakerGameChosenAt: true } })).resolves.toEqual({ tiebreakerGameChosenAt: null });
  });

  it('refuses the bracket of an event played as a field with 422 SPORT_EVENT_NOT_BRACKET', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const golf = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { onPgaTour: true })), name: `Field Open ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED, slots: [{ startsAt: KICKOFF }] });

    const refused = await getApp().inject({ method: 'GET', url: `/api/v1/events/${golf.id}/schedule`, headers: rootAdmin.headers });

    expect(errorOf(refused)).toEqual([422, 'SPORT_EVENT_NOT_BRACKET']);
  });
});

describe('a root admin\'s call-off of a test event\'s round, and its refusals (#3700)', () => {
  const callOff = (sportEventId: string, roundNumber: number, headers: Record<string, string>) => getApp().inject({
    method: 'POST', url: `/api/v1/events/${sportEventId}/rounds/${String(roundNumber)}/call-off`, headers, payload: { note: ADMIN_NOTE },
  });
  const statusesByRound = async (sportEventId: string) => (await getPrisma().sportEventRoundMatch.findMany({
    where: { sportEventId }, orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }], select: { status: true },
  })).map(({ status }) => status);
  const readCallOff = async (sportEventId: string, roundNumber: number, headers: Record<string, string>) => (await getApp().inject({
    method: 'GET', url: `/api/v1/events/${sportEventId}/rounds/${String(roundNumber)}/call-off`, headers,
  })).json<RoundCallOffResponse>();

  it('calls off a test event\'s last round, whose one match sends no winner on, as on any event: the note asked, a GAME_STATUS override on its Game, cancelling it and leaving round 1 to play (#3870)', async () => {
    const { event, rootAdmin } = await footballEvent({ rounds: 2 });

    const offered = await readCallOff(event.id, 2, rootAdmin.headers);
    const called = await callOff(event.id, 2, rootAdmin.headers);

    expect([offered.refusal, offered.noteRequired, offered.consequence.gameCount]).toEqual([null, true, 1]);
    expect(called.statusCode).toBe(200);
    expect(await statusesByRound(event.id)).toEqual([MatchStatus.SCHEDULED, MatchStatus.SCHEDULED, MatchStatus.CANCELLED]);
    const games = await getPrisma().sportEventRoundMatchGame.findMany({ where: { sportEventId: event.id }, select: { id: true } });
    await expect(getPrisma().adminOverride.findMany({ where: { sportEventRoundMatchGameId: { in: games.map(({ id }) => id) } }, select: { fact: true, note: true } })).resolves.toEqual([{ fact: 'GAME_STATUS', note: ADMIN_NOTE }]);
  });

  it('refuses a round whose matches send their winners on with 422 MATCH_IN_BRACKET, offering it with that refusal and cancelling nothing: a knockout cannot lose a round', async () => {
    const { event, rootAdmin } = await footballEvent({ rounds: 2 });
    const semis = await getPrisma().sportEventRoundMatch.findMany({ where: { sportEventId: event.id, sportEventRound: { roundNumber: 1 } }, select: { id: true }, orderBy: { matchNumber: 'asc' } });
    const final = await getPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: event.id, sportEventRound: { roundNumber: 2 } }, select: { id: true } });
    // Each semifinal's winner takes a side of the final.
    for (const [index, semi] of semis.entries()) await getPrisma().sportEventRoundMatch.update({ where: { id: semi.id }, data: { advancesToMatchId: final.id, advancesToSideNumber: index + 1 } });

    expect((await readCallOff(event.id, 1, rootAdmin.headers)).refusal).toBe('MATCH_IN_BRACKET');
    expect(errorOf(await callOff(event.id, 1, rootAdmin.headers))).toEqual([422, 'MATCH_IN_BRACKET']);
    expect(await statusesByRound(event.id)).toEqual([MatchStatus.SCHEDULED, MatchStatus.SCHEDULED, MatchStatus.SCHEDULED]);
  });

  it('refuses a round with a game under way with 409 MATCH_ALREADY_PLAYED, and a head-to-head round with no Games with 409 ROUND_HOLDS_NO_GAMES, cancelling nothing', async () => {
    const { event, rootAdmin } = await footballEvent({ rounds: 2 });
    const first = await getPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: event.id, sportEventRound: { roundNumber: 1 } }, select: { id: true }, orderBy: { matchNumber: 'asc' } });
    await getPrisma().sportEventRoundMatch.update({ where: { id: first.id }, data: { status: MatchStatus.IN_PROGRESS } });
    const final = await getPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: event.id, sportEventRound: { roundNumber: 2 } }, select: { id: true } });
    await getPrisma().sportEventRoundMatchGame.deleteMany({ where: { sportEventRoundMatchId: final.id } });
    await getPrisma().sportEventRoundMatchSide.deleteMany({ where: { sportEventRoundMatchId: final.id } });
    await getPrisma().sportEventRoundMatch.delete({ where: { id: final.id } });

    expect(errorOf(await callOff(event.id, 1, rootAdmin.headers))).toEqual([409, 'MATCH_ALREADY_PLAYED']);
    expect((await readCallOff(event.id, 2, rootAdmin.headers)).refusal).toBe('ROUND_HOLDS_NO_GAMES');
    expect(errorOf(await callOff(event.id, 2, rootAdmin.headers))).toEqual([409, 'ROUND_HOLDS_NO_GAMES']);
    expect(await statusesByRound(event.id)).toEqual([MatchStatus.IN_PROGRESS, MatchStatus.SCHEDULED]);
  });

  it('refuses a round the event does not have with 404 ROUND_NOT_FOUND', async () => {
    const { event, rootAdmin } = await footballEvent({ rounds: 1 });

    expect(errorOf(await callOff(event.id, 9, rootAdmin.headers))).toEqual([404, 'ROUND_NOT_FOUND']);
  });

  it('refuses a round number past what a round can hold with a 400, never a 500 from the database', async () => {
    const { event, rootAdmin } = await footballEvent({ rounds: 1 });

    expect((await callOff(event.id, 3_000_000_000, rootAdmin.headers)).statusCode).toBe(400);
  });

  it('refuses a race\'s round with 422 ROUND_CALL_OFF_NOT_SUPPORTED, and offers it with that refusal: a race\'s feed has no called-off round', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const race = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.AUTO_RACING })), name: `Grand Prix ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED, slots: [{ startsAt: KICKOFF }], isTestData: true, rounds: 1 });

    expect((await readCallOff(race.id, 1, rootAdmin.headers)).refusal).toBe('ROUND_CALL_OFF_NOT_SUPPORTED');
    expect(errorOf(await callOff(race.id, 1, rootAdmin.headers))).toEqual([422, 'ROUND_CALL_OFF_NOT_SUPPORTED']);
  });
});
