/**
 * What a root admin's move of a field row's status will do, against Postgres through the app's own
 * routes (#3300, `rules/service-rules.md` §4 *A root admin action answers its consequence before it
 * is taken*): the read that offers each move counts the live and final contests whose next
 * board shows the move, the move answers the same consequence, and the grid's save no longer sets a status.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { FieldRowStatusConsequenceDto, FieldRowAdminActionsResponse, SetFieldRowStatusResponse } from '@poolmaster/shared/dto';
import { ContestStatus, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { get } from '../list-route-seeds';
import { expectFixedQueries } from '../query-scaling';
import { homePicks, predictionService, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';
import { passSlotKickoffs } from '../../support/clock-passes';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

type Season = Awaited<ReturnType<typeof seedSeasonOfTwoWeeks>>;

const movesUrl = (eventId: string, rowId: string) => `/api/v1/events/${eventId}/participants/${rowId}/admin-actions`;

/** One of the event's field rows. */
async function fieldRowOf(season: Season): Promise<string> {
  return (await getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId: season.event.id }, select: { id: true } })).id;
}

/**
 * The contest live, its board showing picks a field row's move reaches (#3114): the entry's first
 * week submitted and the clock past its kickoffs, so the week locks and the contest goes live.
 */
async function liveBoardFor(season: Season) {
  const service = predictionService();
  await service.saveGamePicks({ ...season.week1.input, picks: homePicks(season.week1.games), tiebreakerValue: 37 });
  await service.submitGamePicks(season.week1.input);
  const covered = expectDefined(season.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === season.week1.input.contestSeasonSlotId));
  await passSlotKickoffs(getPrisma(), season.event.id, covered.seasonSlotId);
  await drainBackgroundJobs();
  expect((await getPrisma().contest.findUniqueOrThrow({ where: { id: season.contest.id }, select: { status: true } })).status).toBe(ContestStatus.ACTIVE);
}

async function offered(admin: TestUserResult, eventId: string, rowId: string): Promise<FieldRowStatusConsequenceDto[]> {
  const res = await get(movesUrl(eventId, rowId), admin);
  expect(res.statusCode).toBe(200);
  const body = res.json<FieldRowAdminActionsResponse>();
  expect(body.sportEventParticipantId).toBe(rowId);
  return body.moves;
}

async function move(admin: TestUserResult, eventId: string, rowId: string, toStatus: SportEventParticipantStatus, note: string | null = 'The tour posted the change.') {
  const res = await getApp().inject({ method: 'POST', url: `/api/v1/events/${eventId}/participants/${rowId}/status`, headers: admin.headers, payload: { toStatus, note } });
  expect(res.statusCode).toBe(200);
  return res.json<SetFieldRowStatusResponse>();
}

describe('a root admin is told what a field row\'s status move will do before making it (#3300)', () => {
  it('offers each status the row may take with the live contests whose boards show it, and each move answers what was offered, the move back to active being the override\'s removal (#3870)', async () => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Field Row Moves Admin', isRootAdmin: true });
    const rowId = await fieldRowOf(season);
    // While the contest is open its board shows no picks, so no board is reached yet.
    expect((await offered(admin, season.event.id, rowId))[0]?.boardsShowingIt).toEqual({ contests: 0, leagues: 0 });
    await liveBoardFor(season);

    const fromActive = await offered(admin, season.event.id, rowId);
    expect(fromActive.map((each) => each.toStatus)).toEqual([SportEventParticipantStatus.WITHDRAWN, SportEventParticipantStatus.ELIMINATED, SportEventParticipantStatus.DISQUALIFIED]);
    expect(fromActive[0]).toEqual({ toStatus: SportEventParticipantStatus.WITHDRAWN, boardsShowingIt: { contests: 1, leagues: 1 }, undoable: true });

    const withdrawn = await move(admin, season.event.id, rowId, SportEventParticipantStatus.WITHDRAWN);
    expect(withdrawn).toEqual({ sportEventParticipantId: rowId, consequence: fromActive[0] });
    expect((await getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: rowId } })).status).toBe(SportEventParticipantStatus.WITHDRAWN);

    // Back to active is the removal of the admin's override (#3510), so it is not offered as a move (#3870).
    const fromWithdrawn = await offered(admin, season.event.id, rowId);
    expect(fromWithdrawn.map((each) => each.toStatus)).toEqual([SportEventParticipantStatus.ELIMINATED, SportEventParticipantStatus.DISQUALIFIED]);
    const withdrawal = await getPrisma().adminOverride.findFirstOrThrow({ where: { sportEventParticipantId: rowId, status: 'OPEN' }, select: { id: true } });
    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${withdrawal.id}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });
    expect(removed.statusCode).toBe(200);
    expect((await getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: rowId } })).status).toBe(SportEventParticipantStatus.ACTIVE);
  });

  it('answers a null consequence and changes nothing when the row already has the status', async () => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Field Row Same Admin', isRootAdmin: true });
    const rowId = await fieldRowOf(season);

    expect(await move(admin, season.event.id, rowId, SportEventParticipantStatus.ACTIVE, null)).toEqual({ sportEventParticipantId: rowId, consequence: null });
  });

  it('refuses a status sent through the grid\'s save with 400, leaving the row as it was', async () => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Field Row Grid Admin', isRootAdmin: true });
    const rowId = await fieldRowOf(season);

    const res = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${season.event.id}/participants`,
      headers: admin.headers,
      payload: { note: 'The tour posted the change.', participants: [{ sportEventParticipantId: rowId, status: SportEventParticipantStatus.WITHDRAWN }] },
    });
    expect(res.statusCode).toBe(400);
    expect((await getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: rowId } })).status).toBe(SportEventParticipantStatus.ACTIVE);
  });

  it('answers 404 for a row that is not on the event, and 403 to anyone but a root admin', async () => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Field Row Missing Admin', isRootAdmin: true });
    const member = await createTestUser({ displayName: 'Field Row Member' });
    const rowId = await fieldRowOf(season);

    expect((await get(movesUrl(season.event.id, randomUUID()), admin)).statusCode).toBe(404);
    expect((await get(movesUrl(season.event.id, rowId), member)).statusCode).toBe(403);
    const memberMove = await getApp().inject({ method: 'POST', url: `/api/v1/events/${season.event.id}/participants/${rowId}/status`, headers: member.headers, payload: { toStatus: SportEventParticipantStatus.WITHDRAWN, note: 'The tour posted the change.' } });
    expect(memberMove.statusCode).toBe(403);
  });

  // 6 since #3894: the row's value entries read the event (its seeds locked or not) and its seats (taken from them or not), and its overrides of every fact in the one read the status's took.
  it('reads a row\'s moves and value entries in 7 statements whatever the number of moves offered, whether a move needs a note one of them', async () => {
    const season = await seedSeasonOfTwoWeeks();
    const admin = await createTestUser({ displayName: 'Field Row Scaling Admin', isRootAdmin: true });
    const rowId = await fieldRowOf(season);
    await liveBoardFor(season);

    await expectFixedQueries({
      route: 'GET /api/v1/events/{eventId}/participants/{sportEventParticipantId}/admin-actions',
      fixedBy: 'the statuses a field row may move to (SPORT_EVENT_PARTICIPANT_STATUS_MOVES)',
      call: () => get(movesUrl(season.event.id, rowId), admin),
      rowsShown: (response) => {
        expect(response.statusCode).toBe(200);
        const { moves } = response.json<FieldRowAdminActionsResponse>();
        expect(moves.every((each) => each.boardsShowingIt.contests === 1)).toBe(true);
        return moves.length;
      },
      // One is whether the event's championship year still takes a change (#4017).
      statements: 7,
    });
  });
});
