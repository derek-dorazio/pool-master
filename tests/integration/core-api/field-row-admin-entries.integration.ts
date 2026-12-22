/**
 * A root admin's entry of an Event Field row's fact on a synced event, through the field routes and
 * Postgres (#3286; rules/domain-model-conventions-rules.md §17 *A fed value and an admin's
 * override*): a value the feed has not stated is a FILL and a status move is a CORRECTION, each
 * written with its override in the route's one unit of work; a newer entry supersedes the standing
 * one; removing a fill returns the value to missing.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, AdminOverrideSubject, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { cleanupTestData, createTestUser, getApp, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { draftGolfEvent } from '../draft-golf-event';
import { holdSportEventLock, waitsBehind } from '../contest-lock';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A synced draft golf event whose one golfer the feed ranks and seeds but gives no odds, with the root admin's saves to it. */
async function syncedField() {
  const admin = await createTestUser({ isRootAdmin: true });
  const { event, entryId } = await draftGolfEvent(admin, { synced: true });
  const saveOdds = (oddsToWin: number, note: string, rowId = entryId) => saveRows(admin, event.id, note, [{ sportEventParticipantId: rowId, oddsToWin }]);
  const overrides = () => getPrisma().adminOverride.findMany({
    where: { sportEventParticipantId: entryId },
    select: { fact: true, kind: true, status: true, closeReason: true, enteredByUserId: true, note: true, heldFeedValue: true },
    orderBy: { enteredAt: 'asc' },
  });
  const row = async () => {
    const { oddsToWin, status } = await getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: entryId }, select: { oddsToWin: true, status: true } });
    return { oddsToWin: oddsToWin === null ? null : Number(oddsToWin), status };
  };
  return { admin, eventId: event.id, entryId, saveOdds, overrides, row };
}

function saveRows(admin: TestUserResult, eventId: string, note: string, participants: unknown[]) {
  return getApp().inject({ method: 'PATCH', url: `/api/v1/events/${eventId}/participants`, headers: admin.headers, payload: { note, participants } });
}

describe('a root admin\'s entry of an Event Field row\'s fact on a synced event (#3286)', () => {
  it('writes odds the feed has not stated with a FILL override naming who entered it and why, both in the one save', async () => {
    const { admin, saveOdds, overrides, row } = await syncedField();

    expect((await saveOdds(25, 'The tour published his odds.')).statusCode).toBe(200);

    await expect(row()).resolves.toMatchObject({ oddsToWin: 25 });
    await expect(overrides()).resolves.toEqual([{
      fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.OPEN, closeReason: null, enteredByUserId: admin.user.id, note: 'The tour published his odds.', heldFeedValue: null,
    }]);
  });

  // An admin's entry and the feed's write of the same event never interleave (#3501): the entry
  // takes the event's lock first, so while another connection holds it, the save waits, then finishes.
  it('waits for the event\'s lock with a field save, then writes the value and its FILL once the lock is released', async () => {
    const { eventId, saveOdds, overrides, row } = await syncedField();

    const saved = await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), eventId), () => saveOdds(25, 'The tour published his odds.'));

    expect(saved.statusCode).toBe(200);
    await expect(row()).resolves.toMatchObject({ oddsToWin: 25 });
    await expect(overrides()).resolves.toMatchObject([{ fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.OPEN }]);
  });

  it('supersedes the standing fill with a newer entry, closing it and opening one for the new value', async () => {
    const { saveOdds, overrides, row } = await syncedField();
    await saveOdds(25, 'The tour published his odds.');

    expect((await saveOdds(30, 'The tour moved his odds.')).statusCode).toBe(200);

    await expect(row()).resolves.toMatchObject({ oddsToWin: 30 });
    await expect(overrides()).resolves.toMatchObject([
      { kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN, note: 'The tour published his odds.' },
      { kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.OPEN, closeReason: null, note: 'The tour moved his odds.' },
    ]);
  });

  it('writes neither the value nor its override when another row of the same save is refused', async () => {
    const { admin, eventId, entryId, overrides, row } = await syncedField();

    const refused = await saveRows(admin, eventId, 'The tour published his odds.', [{ sportEventParticipantId: entryId, oddsToWin: 25 }, { sportEventParticipantId: randomUUID(), oddsToWin: 40 }]);

    expect(refused.statusCode).toBe(404);
    await expect(row()).resolves.toMatchObject({ oddsToWin: null });
    await expect(overrides()).resolves.toEqual([]);
  });

  it('returns a filled value to missing when the root admin removes the fill', async () => {
    const { admin, saveOdds, overrides, row } = await syncedField();
    await saveOdds(25, 'The tour published his odds.');
    const [{ id }] = await getPrisma().adminOverride.findMany({ where: { status: AdminOverrideStatus.OPEN, fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN }, select: { id: true } });

    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${id}/removal`, headers: admin.headers, payload: {} });

    expect(removed.statusCode).toBe(200);
    await expect(row()).resolves.toMatchObject({ oddsToWin: null });
    await expect(overrides()).resolves.toMatchObject([{ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN }]);
  });

  it('moves a row\'s status with a CORRECTION override, both in the one move, holding no feed value until the feed states one', async () => {
    const { admin, eventId, entryId, overrides, row } = await syncedField();

    const moved = await getApp().inject({
      method: 'POST', url: `/api/v1/events/${eventId}/participants/${entryId}/status`, headers: admin.headers, payload: { toStatus: SportEventParticipantStatus.WITHDRAWN, note: 'He withdrew before the first round.' },
    });

    expect(moved.statusCode).toBe(200);
    await expect(row()).resolves.toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN });
    await expect(overrides()).resolves.toEqual([{
      fact: AdminOverrideFact.FIELD_ROW_STATUS, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, closeReason: null, enteredByUserId: admin.user.id, note: 'He withdrew before the first round.', heldFeedValue: null,
    }]);
  });
});

describe('a field row an override is keyed to is never deleted out from under it (#3499)', () => {
  it('reads the standing overrides keyed to the rows asked of one kind [Cases: an override of any fact keyed to one of the rows, of the kind named], leaving out closed ones and other rows', async () => {
    const { admin, entryId, saveOdds } = await syncedField();
    await saveOdds(25, 'The tour published his odds.');
    const [{ id: oddsId }] = await getPrisma().adminOverride.findMany({ where: { sportEventParticipantId: entryId }, select: { id: true } });
    expect((await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${oddsId}/removal`, headers: admin.headers, payload: {} })).statusCode).toBe(200);
    await saveOdds(30, 'The tour moved his odds.');

    const standing = await integrationAdapters().adminOverrides.standingOverridesOn(AdminOverrideSubject.FIELD_ROW, [entryId, randomUUID()]);

    expect(standing.map(({ fact, status, subjectId }) => ({ fact, status, subjectId }))).toEqual([{ fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, status: AdminOverrideStatus.OPEN, subjectId: entryId }]);
    await expect(integrationAdapters().adminOverrides.standingOverridesOn(AdminOverrideSubject.GAME, [entryId])).resolves.toEqual([]);
  });

  it('refuses a delete of the row that leaves its override, by the override\'s key', async () => {
    const { entryId, saveOdds } = await syncedField();
    await saveOdds(25, 'The tour published his odds.');

    await expect(getPrisma().sportEventParticipant.delete({ where: { id: entryId } })).rejects.toThrow(/admin_overrides_sport_event_participant_id_fkey/);
    await expect(getPrisma().sportEventParticipant.count({ where: { id: entryId } })).resolves.toBe(1);
  });

  it('removes the row from the field with its standing override when the root admin takes it off, the overrides first', async () => {
    const { admin, eventId, entryId, saveOdds, overrides } = await syncedField();
    await saveOdds(25, 'The tour published his odds.');

    const removed = await getApp().inject({ method: 'DELETE', url: `/api/v1/events/${eventId}/participants/${entryId}`, headers: { authorization: admin.headers['authorization'] } });

    expect(removed.statusCode).toBe(204);
    await expect(overrides()).resolves.toEqual([]);
    await expect(getPrisma().sportEventParticipant.count({ where: { id: entryId } })).resolves.toBe(0);
  });

  it('drops a row whose overrides are all closed together with them, as a seat write\'s removal does', async () => {
    const { admin, entryId, saveOdds, overrides } = await syncedField();
    await saveOdds(25, 'The tour published his odds.');
    const [{ id }] = await getPrisma().adminOverride.findMany({ where: { sportEventParticipantId: entryId }, select: { id: true } });
    expect((await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${id}/removal`, headers: admin.headers, payload: {} })).statusCode).toBe(200);

    await integrationAdapters().sportEventParticipants.deleteMany([entryId]);

    await expect(overrides()).resolves.toEqual([]);
    await expect(getPrisma().sportEventParticipant.count({ where: { id: entryId } })).resolves.toBe(0);
  });
});
