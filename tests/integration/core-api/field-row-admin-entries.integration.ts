/**
 * A root admin's entry of an Event Field row's fact on a synced event, through the field routes and
 * Postgres (#3286; rules/domain-model-conventions-rules.md §17 *A fed value and an admin's
 * override*): a value the feed has not stated is a FILL and a status move is a CORRECTION, each
 * written with its override in the route's one unit of work; a newer entry supersedes the standing
 * one; removing a fill returns the value to missing.
 */
import { refusedFieldOf } from '@poolmaster/contract/error-details';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { StartPrecision, LeagueRole, AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideRemoval, AdminOverrideStatus, AdminOverrideSubject, ProviderCode, ProviderSyncFindingAction, ProviderSyncKind, SportEventParticipantStatus, SportEventStatus } from '@poolmaster/shared/domain';
import type { AdminOverrideActionResponse, AdminOverrideResponse, FieldRowAdminActionsResponse } from '@poolmaster/shared/dto';
import { zErrorEnvelope, zSportEventResponse } from '@poolmaster/contract/sdk/schemas';
import { asWriteRoute, cleanupTestData, createTestUser, getApp, withoutJsonBodyHeaders, getPrisma, getProviderRegistry, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, type TestUserResult } from '../helpers';
import { draftGolfEvent } from '../draft-golf-event';
import { addMember, createLeague } from '../league-fixture';
import { holdSportEventLock, waitsBehind } from '../contest-lock';
import { resultsVersionsSince } from '../results-version';
import { expectDefined } from '../../support/expect-defined';
import { tierSetSlot } from '../../support/event-tier-sets';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';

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

function saveRows(admin: TestUserResult, eventId: string, note: string | null, participants: unknown[]) {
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

  it('refuses a status move with no note with 422 ADMIN_OVERRIDE_NOTE_REQUIRED, naming the request\'s note, writing nothing (#4637)', async () => {
    const { admin, eventId, entryId, overrides, row } = await syncedField();

    const unnoted = await getApp().inject({
      method: 'POST', url: `/api/v1/events/${eventId}/participants/${entryId}/status`, headers: admin.headers, payload: { toStatus: SportEventParticipantStatus.WITHDRAWN, note: null },
    });

    expect(unnoted.statusCode).toBe(422);
    expect(unnoted.json<ErrorEnvelope>().error.code).toBe('ADMIN_OVERRIDE_NOTE_REQUIRED');
    expect(refusedFieldOf(unnoted.json<ErrorEnvelope>().error)).toBe('note');
    await expect(row()).resolves.toMatchObject({ status: SportEventParticipantStatus.ACTIVE });
    await expect(overrides()).resolves.toEqual([]);
  });

  it('answers a move to the status the row holds 200 with no note, and refuses it with one with 422 ADMIN_OVERRIDE_NOTE_UNUSED, naming the note (#4653)', async () => {
    const { admin, eventId, entryId, overrides } = await syncedField();
    const move = (note: string | null) => getApp().inject({
      method: 'POST', url: `/api/v1/events/${eventId}/participants/${entryId}/status`, headers: admin.headers, payload: { toStatus: SportEventParticipantStatus.ACTIVE, note },
    });

    const unnoted = await move(null);
    const noted = await move('He is playing.');

    expect(unnoted.statusCode).toBe(200);
    expect(noted.statusCode).toBe(422);
    expect(noted.json<ErrorEnvelope>().error.code).toBe('ADMIN_OVERRIDE_NOTE_UNUSED');
    expect(refusedFieldOf(noted.json<ErrorEnvelope>().error)).toBe('note');
    await expect(overrides()).resolves.toEqual([]);
  });

  it('offers a synced event\'s status moves as needing a note, then moves a row\'s status with a CORRECTION override, both in the one move, holding no feed value until the feed states one', async () => {
    const { admin, eventId, entryId, overrides, row } = await syncedField();

    const offered = await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}/participants/${entryId}/admin-actions`, headers: admin.headers });
    expect(offered.json<FieldRowAdminActionsResponse>().noteRequired).toBe(true);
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

describe('what a root admin\'s entry of a field row\'s and an event\'s own facts may do, read before any value (#3894)', () => {
  const adminActions = (admin: TestUserResult, eventId: string, entryId: string) => getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}/participants/${entryId}/admin-actions`, headers: withoutJsonBodyHeaders(admin.headers) });
  const codeOf = (response: { statusCode: number; json: () => unknown }) => (response.statusCode === 200 ? null : zErrorEnvelope.parse(response.json()).error.code);

  it('offers a synced row\'s odds the feed has not stated and refuses its fed ranking and seed with the code the save answers each with, the row\'s one note answer requiring a note and no entry a clear', async () => {
    const { admin, eventId, entryId, saveOdds } = await syncedField();

    const { noteRequired, entries } = (await adminActions(admin, eventId, entryId)).json<FieldRowAdminActionsResponse>();
    const ranking = await saveRows(admin, eventId, 'The tour ranks him second.', [{ sportEventParticipantId: entryId, ranking: 2 }]);
    const seed = await saveRows(admin, eventId, 'The tour seeds him second.', [{ sportEventParticipantId: entryId, seedNumber: 2 }]);
    const cleared = await saveRows(admin, eventId, 'Not ranked yet.', [{ sportEventParticipantId: entryId, ranking: null }]);
    const noNote = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${eventId}/participants`, headers: admin.headers, payload: { note: null, participants: [{ sportEventParticipantId: entryId, oddsToWin: 25 }] } });
    const odds = await saveOdds(25, 'The tour published his odds.');

    expect(entries).toEqual({
      ranking: { refusal: 'FIELD_ROW_VALUE_FROM_FEED', clearable: false },
      seedNumber: { refusal: 'FIELD_ROW_VALUE_FROM_FEED', clearable: false },
      oddsToWin: { refusal: null, clearable: false },
    });
    expect(noteRequired).toBe(true);
    expect([codeOf(ranking), codeOf(seed), codeOf(odds)]).toEqual([entries.ranking.refusal, entries.seedNumber.refusal, entries.oddsToWin.refusal]);
    expect([codeOf(noNote), codeOf(cleared)]).toEqual(['ADMIN_OVERRIDE_NOTE_REQUIRED', 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR']);
  });

  it('answers a row\'s admin actions to a root admin only, refusing a member and a league commissioner with 403', async () => {
    const { eventId, entryId } = await syncedField();
    const member = await createTestUser();
    const commissioner = await createTestUser();
    const { league } = await createLeague('Field row actions');
    await addMember(league.id, commissioner.user.id, LeagueRole.COMMISSIONER);

    expect([(await adminActions(member, eventId, entryId)).statusCode, (await adminActions(commissioner, eventId, entryId)).statusCode]).toEqual([403, 403]);
  });

  it('keeps offering a value a root admin\'s fill stands on, as the save takes a newer entry over it', async () => {
    const { admin, eventId, entryId, saveOdds } = await syncedField();
    await saveOdds(25, 'The tour published his odds.');

    const { entries } = (await adminActions(admin, eventId, entryId)).json<FieldRowAdminActionsResponse>();
    const newer = await saveOdds(30, 'The tour moved his odds.');

    expect([entries.oddsToWin.refusal, codeOf(newer)]).toEqual([null, null]);
  });

  it('answers a hand-made test event\'s row as its save does: a ranking and seed it holds with no entry standing are refused as stated values, and its odds are offered', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, entryId } = await draftGolfEvent(admin);

    const { entries } = (await adminActions(admin, event.id, entryId)).json<FieldRowAdminActionsResponse>();
    const ranking = await saveRows(admin, event.id, 'Ranked second this week.', [{ sportEventParticipantId: entryId, ranking: 2 }]);
    const seed = await saveRows(admin, event.id, 'Seeded second this week.', [{ sportEventParticipantId: entryId, seedNumber: 2 }]);
    const odds = await saveRows(admin, event.id, 'Odds published.', [{ sportEventParticipantId: entryId, oddsToWin: 25 }]);

    expect([codeOf(ranking), codeOf(seed), codeOf(odds)]).toEqual([entries.ranking.refusal, entries.seedNumber.refusal, entries.oddsToWin.refusal]);
    // The fixture's golfer holds a ranking and seed written with the row, as a sync writes them, and
    // no admin's entry stands on either; it holds no odds.
    expect([entries.ranking.refusal, entries.seedNumber.refusal, entries.oddsToWin.refusal]).toEqual(['FIELD_ROW_VALUE_FROM_FEED', 'FIELD_ROW_VALUE_FROM_FEED', null]);
  });

  it('offers a hand-made test event\'s own name, venue and location with no note and a clear of its venue, as its edit writes them', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event } = await draftGolfEvent(admin);

    const read = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}`, headers: withoutJsonBodyHeaders(admin.headers) });
    const edited = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}`, headers: admin.headers, payload: { name: 'The Hand Open', venue: null } });

    expect(zSportEventResponse.parse(read.json()).event.factEntries).toEqual({
      name: { refusal: null, noteRequired: false, clearable: false },
      venue: { refusal: null, noteRequired: false, clearable: true },
      location: { refusal: null, noteRequired: false, clearable: true },
    });
    expect(edited.statusCode).toBe(200);
    expect(await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { name: true, venue: true } })).toEqual({ name: 'The Hand Open', venue: null });
  });
});

describe('a root admin\'s field row writes give the event a new results version (#3113)', () => {
  it('moves the version once with a row\'s status move, and not when the same status is asked again', async () => {
    const { admin, eventId, entryId } = await syncedField();
    const moved = await resultsVersionsSince([eventId]);
    const move = () => getApp().inject({
      method: 'POST', url: `/api/v1/events/${eventId}/participants/${entryId}/status`, headers: admin.headers, payload: { toStatus: SportEventParticipantStatus.WITHDRAWN, note: 'He withdrew before the first round.' },
    });

    expect((await move()).statusCode).toBe(200);
    await expect(moved()).resolves.toEqual([1]);
    await move();
    await expect(moved()).resolves.toEqual([1]);
  });

  it('moves the version once with a saved number value, and not when the same value is saved again', async () => {
    const { admin, eventId, entryId, saveOdds } = await syncedField();
    const moved = await resultsVersionsSince([eventId]);

    expect((await saveOdds(25, 'The tour published his odds.')).statusCode).toBe(200);
    await expect(moved()).resolves.toEqual([1]);
    expect((await saveRows(admin, eventId, null, [{ sportEventParticipantId: entryId, oddsToWin: 25 }])).statusCode).toBe(200);
    await expect(moved()).resolves.toEqual([1]);
  });

  it('moves the version once when a row is taken off the field', async () => {
    const { admin, eventId, entryId } = await syncedField();
    const moved = await resultsVersionsSince([eventId]);

    const removed = await getApp().inject({ method: 'DELETE', url: `/api/v1/events/${eventId}/participants/${entryId}`, headers: { authorization: admin.headers['authorization'] } });

    expect(removed.statusCode).toBe(204);
    await expect(moved()).resolves.toEqual([1]);
  });
});

describe('a root admin\'s hand tier on a synced event, held against the tiering calculation (#3287)', () => {
  it('holds a tier set in the grid with a CORRECTION on the row\'s valuation, and on its removal closes it and tiers the row again by the calculation', async () => {
    const { admin, eventId, entryId } = await syncedField();
    const tierSet = await tierSetSlot(getPrisma(), eventId);
    const tierKeys = (await getPrisma().sportEventSlotTier.findMany({ where: { sportEventSlotId: tierSet.id }, orderBy: { tierNumber: 'asc' }, select: { tierKey: true } })).map((tier) => tier.tierKey);
    const [firstTier, lastTier] = [expectDefined(tierKeys[0]), expectDefined(tierKeys.at(-1))];
    expect(firstTier).not.toBe(lastTier);
    const tierKeyOfRow = async () => {
      const valuation = await getPrisma().sportEventSlotParticipantValuation.findFirstOrThrow({ where: { sportEventParticipantId: entryId }, select: { tier: { select: { tierKey: true } }, tierAssignedSource: true } });
      return { tierKey: valuation.tier?.tierKey ?? null, source: valuation.tierAssignedSource };
    };

    const saved = await saveRows(admin, eventId, 'The tour seeded him in the second group.', [{ sportEventParticipantId: entryId, tierKey: lastTier }]);

    expect(saved.statusCode).toBe(200);
    await expect(tierKeyOfRow()).resolves.toMatchObject({ tierKey: lastTier });
    const [held] = await getPrisma().adminOverride.findMany({ where: { fact: AdminOverrideFact.SLOT_VALUATION_TIER, status: AdminOverrideStatus.OPEN }, select: { id: true, kind: true, note: true, enteredByUserId: true } });
    expect(held).toMatchObject({ kind: AdminOverrideKind.CORRECTION, note: 'The tour seeded him in the second group.', enteredByUserId: admin.user.id });
    const offered = await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${expectDefined(held).id}`, headers: admin.headers });
    expect(offered.json<AdminOverrideResponse>().adminOverride.actions).toEqual(expect.arrayContaining([expect.objectContaining({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.RECALCULATES })]));

    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${expectDefined(held).id}/removal`, headers: admin.headers, payload: {} });

    expect(removed.statusCode).toBe(200);
    // The only golfer of the field: the calculation's first tier, with its basis.
    await expect(tierKeyOfRow()).resolves.toEqual({ tierKey: firstTier, source: expect.stringMatching(/^AUTO_/) });
    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: expectDefined(held).id }, select: { status: true, closeReason: true, closedValue: true } }))
      .resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedValue: lastTier });
  });
});

describe('a root admin\'s removal of an Event Field row\'s status correction brings the feed\'s status back (#3502)', () => {
  /** A synced event's row moved to WITHDRAWN by a correction, with the feed's ACTIVE held out when `held`. */
  async function correctedStatus(held: boolean) {
    const field = await syncedField();
    const moved = await getApp().inject({
      method: 'POST', url: `/api/v1/events/${field.eventId}/participants/${field.entryId}/status`, headers: field.admin.headers, payload: { toStatus: SportEventParticipantStatus.WITHDRAWN, note: 'He withdrew before the first round.' },
    });
    expect(moved.statusCode).toBe(200);
    const { id } = await getPrisma().adminOverride.findFirstOrThrow({ where: { sportEventParticipantId: field.entryId, status: AdminOverrideStatus.OPEN }, select: { id: true } });
    // Set-up: the feed's field sync held its ACTIVE out against the correction.
    if (held) await getPrisma().adminOverride.update({ where: { id }, data: { heldFeedValue: SportEventParticipantStatus.ACTIVE, heldFeedValueAt: HELD_AT } });
    const read = async () => (await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${id}`, headers: field.admin.headers })).json<AdminOverrideResponse>().adminOverride;
    const remove = () => getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${id}/removal`, headers: field.admin.headers, payload: {} });
    return { ...field, id, read, remove };
  }
  /** Completes the event a month ago, past any correction window, so its field sync runs no more (set-up only). */
  const pastItsSyncWindow = (eventId: string) => getPrisma().sportEvent.update({ where: { id: eventId }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(Date.now() - 30 * 24 * 60 * 60_000), endDatePrecision: StartPrecision.DATE_TIME } });
  const HELD_AT = new Date('2026-04-20T12:00:00.000Z');
  const removalOf = (override: AdminOverrideResponse['adminOverride']) => override.actions.find((each) => each.action === ProviderSyncFindingAction.REMOVE_OVERRIDE);

  it('removes a correction on an event its field sync still runs on by queueing that sync, unchanged: offered, then done', async () => {
    // The provider that syncs the event's field runs here.
    getProviderRegistry().register(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE }));
    const { read, remove, row } = await correctedStatus(true);

    const offered = removalOf(await read());
    const removed = await remove();

    expect(offered).toMatchObject({ removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: { fact: AdminOverrideFact.FIELD_ROW_STATUS, status: SportEventParticipantStatus.ACTIVE } });
    expect(removed.statusCode).toBe(200);
    // The correction's status stays until the queued sync writes the feed's.
    await expect(row()).resolves.toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN });
  });

  it('removes a correction on an event past its sync window by writing the status the feed held out: offered with that status and when the feed sent it, then written on the row with the override closed as released', async () => {
    const { eventId, read, remove, row, overrides } = await correctedStatus(true);
    await pastItsSyncWindow(eventId);

    const offered = removalOf(await read());
    const removed = await remove();

    expect(offered).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE, feedValue: { fact: AdminOverrideFact.FIELD_ROW_STATUS, status: SportEventParticipantStatus.ACTIVE }, feedValueAt: HELD_AT.toISOString(), automaticResettle: null });
    expect(removed.statusCode).toBe(200);
    expect(removed.json<AdminOverrideActionResponse>()).toMatchObject({ consequence: offered, resettleQueued: null });
    await expect(row()).resolves.toMatchObject({ status: SportEventParticipantStatus.ACTIVE });
    await expect(overrides()).resolves.toEqual([expect.objectContaining({ fact: AdminOverrideFact.FIELD_ROW_STATUS, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
  });

  it('removes a correction on an event whose field sync provider is switched off by writing the status the feed held out, as Sync now would refuse that sync', async () => {
    const { eventId, read, remove, row, overrides } = await correctedStatus(true);
    const { sportLeagueSeason } = await getPrisma().sportEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: { sportLeagueSeason: { select: { sportLeague: { select: { syncProviders: { where: { syncKind: ProviderSyncKind.FIELD }, select: { sportLeagueProviderMapping: { select: { providerLeague: { select: { providerId: true } } } } } } } } } } },
    });
    const { providerId } = expectDefined(sportLeagueSeason.sportLeague.syncProviders[0], 'the provider the golf league syncs its field from').sportLeagueProviderMapping.providerLeague;
    // Set-up: a root admin switched the provider that syncs the event's field off; switched back on after.
    await getPrisma().provider.update({ where: { id: providerId }, data: { isEnabled: false } });
    try {
      const offered = removalOf(await read());
      const removed = await remove();

      expect(offered).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_HELD_FEED_VALUE, feedValue: { fact: AdminOverrideFact.FIELD_ROW_STATUS, status: SportEventParticipantStatus.ACTIVE }, feedValueAt: HELD_AT.toISOString(), automaticResettle: null });
      expect(removed.statusCode).toBe(200);
      await expect(row()).resolves.toMatchObject({ status: SportEventParticipantStatus.ACTIVE });
      await expect(overrides()).resolves.toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
    } finally {
      await getPrisma().provider.update({ where: { id: providerId }, data: { isEnabled: true } });
    }
  });

  it('removes a correction on an event past its sync window that holds no feed status by writing the unstated status: offered naming it, then written with no override left standing (#3510)', async () => {
    const { eventId, read, remove, row, overrides } = await correctedStatus(false);
    await pastItsSyncWindow(eventId);

    const offered = removalOf(await read());
    const removed = await remove();

    expect(offered).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_UNSTATED_VALUE, valueBecomes: { fact: AdminOverrideFact.FIELD_ROW_STATUS, status: SportEventParticipantStatus.ACTIVE }, syncQueued: false, automaticResettle: null });
    expect(removed.statusCode).toBe(200);
    await expect(row()).resolves.toMatchObject({ status: SportEventParticipantStatus.ACTIVE });
    await expect(overrides()).resolves.toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
  });

  it('removes a correction on an event its field sync still runs on that holds no feed status by writing the unstated status now and queueing the sync, leaving no override standing (#3510)', async () => {
    getProviderRegistry().register(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE }));
    const { read, remove, row, overrides } = await correctedStatus(false);

    const offered = removalOf(await read());
    const removed = await remove();

    expect(offered).toEqual({ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.WRITES_UNSTATED_VALUE, valueBecomes: { fact: AdminOverrideFact.FIELD_ROW_STATUS, status: SportEventParticipantStatus.ACTIVE }, syncQueued: true, automaticResettle: null });
    expect(removed.statusCode).toBe(200);
    await expect(row()).resolves.toMatchObject({ status: SportEventParticipantStatus.ACTIVE });
    await expect(overrides()).resolves.toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
  });

  it('refuses moving a corrected row back to the status removing the correction writes, 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE, stacking no second correction; another status is a newer correction (#3510)', async () => {
    const { admin, eventId, entryId, row, overrides } = await correctedStatus(false);
    const move = (toStatus: SportEventParticipantStatus) => getApp().inject({ method: 'POST', url: `/api/v1/events/${eventId}/participants/${entryId}/status`, headers: admin.headers, payload: { toStatus, note: 'Changed my mind.' } });

    const back = await move(SportEventParticipantStatus.ACTIVE);

    expect([back.statusCode, back.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE']);
    await expect(row()).resolves.toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN });
    await expect(overrides()).resolves.toEqual([expect.objectContaining({ status: AdminOverrideStatus.OPEN })]);
    expect((await move(SportEventParticipantStatus.DISQUALIFIED)).statusCode).toBe(200);
    await expect(overrides()).resolves.toEqual([
      expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN }),
      expect.objectContaining({ status: AdminOverrideStatus.OPEN, kind: AdminOverrideKind.CORRECTION }),
    ]);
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

    await asWriteRoute(() => integrationAdapters().sportEventParticipants.deleteMany([entryId]));

    await expect(overrides()).resolves.toEqual([]);
    await expect(getPrisma().sportEventParticipant.count({ where: { id: entryId } })).resolves.toBe(0);
  });
});
