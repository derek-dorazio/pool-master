import { StartPrecision } from '@poolmaster/shared/domain';
import {
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createTestSlot,
  getEvent,
  listEventParticipants,
  listEventRounds,
  listEventSlotTiers,
  previewEventSlotResettle,
  resettleEventSlot,
  releaseEvent,
  replaceEventSlotTierAssignments,
  replaceEventSlotTiers,
  updateEventParticipantGolfRoundScore,
  updateEventParticipants,
  listEventParticipantAdminActions,
  setEventParticipantStatus,
  updateSportLeague,
} from '@poolmaster/contract/sdk';
import { buildRegisteredUser, promoteToRootAdmin, setEventSlotsStatus } from './builders';
import {
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { STANDARD_PRICING } from '../support/budget-pricing';
import { sportRowKeys } from '../support/sport-rows';
import { Sport } from '@poolmaster/shared/domain';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { SportEventParticipantResponseSchema } from '@poolmaster/shared/dto';
import { pricesInOrder, tierSetSlotPath } from './tier-set-slot';
import { unmappedSlotFor } from '../support/sync-slots';
import { committedEventLeague, deleteTestDataLeagues, loadedEventId, sendCommittedSet, strokePlaySeason, testDataCalendar, testDataLeague } from '../support/test-data-league';

// plans/124 §8 — pool-master-z3l. End-to-end journey of a root admin running a stroke-play event
// through the generated SDK, on a tournament loaded as test data documents (#3290 slice H): the
// event, its field and its rounds come from the documents, as a feed states them; the admin's own
// work stays as it is on any event: the field's seeds and odds and a withdrawal (each an override
// of the fed field, with a note), tiers and prices, assignments, release, a one-row round
// correction (an override the later scores keep) and a Re-settle. Plus root-admin permission
// negatives on the admin operations.
//
// UC-GOLF-ADMIN-01 (tournament setup), BR-GOLF-ADMIN-AUTHZ (every admin-golf op requires root admin).

const RUN = `z3l-${Date.now()}`;

async function ensureGolfSportRow(): Promise<void> {
  await getFunctionalPrisma().sport.upsert({
    where: { sport: 'GOLF' },
    create: {
      sport: 'GOLF',
      ...sportRowKeys('GOLF'),
    },
    update: {},
  });
}

// The suite's users; its league and everything loaded into it go with `deleteTestDataLeagues`.
const createdUserIds = new Set<string>();

afterAll(async () => {
  const db = getFunctionalPrisma();
  await db.refreshToken.deleteMany({ where: { userId: { in: [...createdUserIds] } } });
  await db.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

const ANY_UUID = '00000000-0000-4000-8000-000000000000';
/** The tournament's par for a round: a golfer's round of 70 + i is i - 1 to par. */
const PAR = 71;
const TOURNAMENT = 'functional-open';
/** The most golfers on one field in the committed golf sets (the LPGA Tour's full fields). */
const LARGEST_COMMITTED_FIELD = 144;


describe('SDK Functional: Golf tournament admin (pool-master-z3l, plans/124 §8; operations per #236)', () => {
  it('UC-GOLF-ADMIN-01: runs a tournament loaded as test data, from its fed field through tiers, prices, release, a round correction the feed keeps and a Re-settle', async () => {
    await ensureGolfSportRow();

    const admin = await buildRegisteredUser({ displayName: 'Golf Admin Pilot' });
    createdUserIds.add(admin.userId);
    await promoteToRootAdmin(admin);
    const c = admin.client;
    const db = getFunctionalPrisma();

    // --- The tour and its tournament, as the test data documents state them ------------
    const league = await testDataLeague(db, { sport: Sport.GOLF, name: `PGA Tour ${RUN}` });
    const { key: slotKey } = await unmappedSlotFor(db, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId] });
    const calendar = testDataCalendar();
    // 20 golfers of the tour, ranked 1..19 with the last two tied at 19 to exercise the tie-break.
    const golfers = Array.from({ length: 20 }, (_, i) => ({
      externalId: `${RUN}-golfer-${String(i)}`,
      name: `${RUN} Player ${String(i)}`,
      nationality: 'USA',
      ranking: i >= 18 ? 19 : i + 1,
      rounds: [70 + (i % 5), 71, 72, 70],
    }));
    const season = strokePlaySeason(league, calendar, {
      events: [{
        externalId: TOURNAMENT, name: `The ${RUN} Open`, slotKey, startDay: calendar.day(0), endDay: calendar.day(3),
        venue: 'Royal Functional', location: 'Testshire', rounds: 4, par: PAR, holesPerRound: 18, field: golfers,
      }],
    });
    await season.load(c);
    const eventId = await loadedEventId(c, league, TOURNAMENT);
    expect((await getEvent({ client: c, path: { eventId } })).data.event).toMatchObject({ isTestData: true, sportLeagueId: league.sportLeagueId, name: `The ${RUN} Open` });

    const rounds = await listEventRounds({ client: c, path: { eventId } });
    expect(expectDefined(rounds.data).rounds.length).toBe(4);
    const defaultTiers = await listEventSlotTiers({ client: c, path: await tierSetSlotPath(c, eventId) });
    expect(expectDefined(defaultTiers.data).tiers.length).toBe(6);

    // --- The field: the tour's 20 golfers, ranked as fed, seeded in the grid -----------------
    const loaded = expectDefined((await listEventParticipants({ client: c, path: { eventId } })).data).participants;
    expect(loaded.length).toBe(20);
    const fieldRowOf = (index: number) => expectDefined(loaded.find((e) => e.participant.name === golfers[index]?.name)).id;
    expect(golfers.map((_golfer, index) => expectDefined(loaded.find((e) => e.id === fieldRowOf(index))).ranking)).toEqual(golfers.map((golfer) => golfer.ranking));
    // A seed on a fed field is the admin's override of it, so the save carries the admin's note.
    const seedRows = golfers.map((_, index) => ({ sportEventParticipantId: fieldRowOf(index), seedNumber: index + 1 }));
    const seeding = await updateEventParticipants({ throwOnError: false, client: c, path: { eventId }, body: { participants: seedRows, note: 'Seeded by the tour ranking.' } });
    expect(seeding.response?.status).toBe(200);

    let field = await listEventParticipants({ client: c, path: { eventId } });
    expect(expectDefined(field.data).participants.length).toBe(20);
    expect(new Set(expectDefined(field.data).participants.map((e) => e.seedNumber)).size).toBe(20); // unique seed numbers
    // No odds are invented: odds come only from a feed.
    expect(expectDefined(field.data).participants.every((e) => e.oddsToWin == null)).toBe(true);

    // --- Withdraw two golfers, one row at a time (#3300) --------------------------
    // The grid save no longer takes a status: a status move answers what it does.
    const [firstOut, secondOut] = expectDefined(field.data).participants.slice(0, 2);
    const gridStatus = await updateEventParticipants({
      throwOnError: false,
      client: c,
      path: { eventId },
      body: { note: null, participants: [{ sportEventParticipantId: expectDefined(firstOut).id, status: 'WITHDRAWN' }] },
    });
    expect(gridStatus.response?.status).toBe(400);
    for (const row of [expectDefined(firstOut), expectDefined(secondOut)]) {
      const offered = await listEventParticipantAdminActions({ client: c, path: { eventId, sportEventParticipantId: row.id } });
      // The field is fed, so a withdrawal is the admin's override of it: a note is asked for, and sent.
      expect(offered.data.noteRequired).toBe(true);
      const withdrawal = offered.data.moves.find((move) => move.toStatus === 'WITHDRAWN');
      const wd = await setEventParticipantStatus({ client: c, path: { eventId, sportEventParticipantId: row.id }, body: { toStatus: 'WITHDRAWN', note: 'Withdrew before the first round.' } });
      expect(wd.data.consequence).toEqual(withdrawal);
    }

    // Every golfer of the field is one of the tour's.
    field = await listEventParticipants({ client: c, path: { eventId } });
    expectDefined(field.data).participants.forEach((e) => expect(e.affiliatedWithSportLeague).toBe(true));

    // --- Manually adjust one golfer's odds --------------------------------------
    await updateEventParticipants({
      client: c,
      path: { eventId },
      body: { note: 'Odds from the clubhouse board.', participants: [{ sportEventParticipantId: expectDefined(field.data).participants[5].id, oddsToWin: 4242 }] },
    });
    // --- A ranking or seed past a 32-bit integer is a 400, never a 500 -----------
    const oversized = 2 ** 31;
    const oversizedTarget = expectDefined(field.data).participants[5];
    expectFunctionalError(
      await updateEventParticipants({
        throwOnError: false,
        client: c,
        path: { eventId },
        body: { note: null, participants: [{ sportEventParticipantId: oversizedTarget.id, ranking: oversized }] },
      }),
      { status: 400, code: 'FST_ERR_VALIDATION' },
    );
    // --- Rankings, seeds and the field come from the feed (#2008) ----------------
    // The sport league's ranking upload and the event's field upload are gone, so even a root admin gets 404.
    const removedRoutes = await Promise.all([
      c.post({ throwOnError: false, url: '/api/v1/sport-leagues/{sportLeagueId}/participants/rankings/upload/preview', path: { sportLeagueId: league.sportLeagueId }, body: { rows: [{ participantId: oversizedTarget.participantId, ranking: 1 }] }, headers: { 'Content-Type': 'application/json' } }),
      c.post({ throwOnError: false, url: '/api/v1/sport-leagues/{sportLeagueId}/participants/rankings/upload', path: { sportLeagueId: league.sportLeagueId }, body: { rows: [{ participantId: oversizedTarget.participantId, ranking: 1 }] }, headers: { 'Content-Type': 'application/json' } }),
      c.post({ throwOnError: false, url: '/api/v1/events/{eventId}/participants/upload/preview', path: { eventId }, body: { rows: [{ participantId: oversizedTarget.participantId, ranking: 1 }] }, headers: { 'Content-Type': 'application/json' } }),
      c.post({ throwOnError: false, url: '/api/v1/events/{eventId}/participants/upload', path: { eventId }, body: { rows: [{ participantId: oversizedTarget.participantId, ranking: 1 }] }, headers: { 'Content-Type': 'application/json' } }),
    ]);
    expect(removedRoutes.map((removed) => removed.response?.status)).toEqual([404, 404, 404, 404]);
    const unchangedField = await listEventParticipants({ client: c, path: { eventId } });
    expect(expectDefined(expectDefined(unchangedField.data).participants.find((e) => e.id === oversizedTarget.id)).ranking).toBe(oversizedTarget.ranking);

    // --- Reshape to 4 tiers, then auto-assign in the field's order ---------------
    const fourTiers = await replaceEventSlotTiers({
      throwOnError: false,
      client: c,
      path: await tierSetSlotPath(c, eventId),
      body: {
        tiers: [1, 2, 3, 4].map((n) => ({ tierKey: `tier-${n}`, tierNumber: n })),
      },
    });
    expect(fourTiers.response?.status).toBe(200);
    const tierKeyById = new Map(expectDefined(fourTiers.data).tiers.map((tier) => [tier.id, tier.tierKey]));

    const autoTiers = await autoAssignEventSlotTiers({ throwOnError: false, client: c, path: await tierSetSlotPath(c, eventId), body: { tierSize: 6 } });
    expect(autoTiers.response?.status).toBe(200);

    // --- Auto-assign prices; tier placement must be untouched ------------------
    const tierKeyBySep = new Map(expectDefined(autoTiers.data).participants.map((e) => [e.id, tierKeyById.get(e.valuation?.sportEventTierId ?? '')]));
    const prices = await autoAssignEventSlotPrices({ throwOnError: false, client: c, path: await tierSetSlotPath(c, eventId) });
    expect(prices.response?.status).toBe(200);
    // Every golfer in the field is priced, for each number of picks a budget contest may ask for
    // (#4428). A withdrawn golfer keeps the price the load gave it, since a pick on it stays and
    // scores, but is no longer in the field the event counts (#3708).
    for (const row of expectDefined(prices.data).participants) {
      expect(tierKeyById.get(row.valuation?.sportEventTierId ?? '')).toBe(tierKeyBySep.get(row.id));
      if (row.inField) expect(row.valuation?.priceAssignedSource).not.toBeNull();
    }
    const inField = expectDefined(prices.data).participants.filter((row) => row.inField).map((row) => row.id);
    const [forThree, forSix] = await Promise.all([pricesInOrder(eventId, 3, inField), pricesInOrder(eventId, 6, inField)]);
    expect([Math.min(...forThree), Math.min(...forSix)].every((price) => price > 0)).toBe(true);
    // Fewer picks share the same budget, so the dearest golfer costs more.
    expect(Math.max(...forThree)).toBeGreaterThan(Math.max(...forSix));
    const pricedEvent = await getEvent({ client: c, path: { eventId } });
    expect(expectDefined(pricedEvent.data).event.salaryCap).toBe(STANDARD_PRICING.budget);

    // --- "Drag" one golfer to another tier via the assignments PUT --------------
    const placed = expectDefined(prices.data).participants.filter((e) => e.valuation?.sportEventTierId);
    // A golfer out of the field cannot be moved (#3708): the drag picks one the API says is in it.
    const mover = expectDefined(placed.find((e) => e.inField && tierKeyById.get(expectDefined(expectDefined(e.valuation).sportEventTierId)) === 'tier-1'));
    const replaced = await replaceEventSlotTierAssignments({
      throwOnError: false,
      client: c,
      path: await tierSetSlotPath(c, eventId),
      body: {
        // The load tiered the fed field, so a move by hand is the admin's override of that placement.
        note: 'Moved down a tier on recent form.',
        assignments: placed.map((e) => (e.id === mover.id
          ? { sportEventParticipantId: e.id, tierKey: 'tier-4', tierOrderIndex: 0 }
          : { sportEventParticipantId: e.id, tierKey: expectDefined(tierKeyById.get(expectDefined(expectDefined(e.valuation).sportEventTierId))), tierOrderIndex: expectDefined(e.valuation).tierOrderIndex ?? 0 })),
      },
    });
    expect(replaced.response?.status).toBe(200);
    const moved = expectDefined(expectDefined(replaced.data).participants.find((e) => e.id === mover.id));
    expect(tierKeyById.get(expectDefined(expectDefined(moved.valuation).sportEventTierId))).toBe('tier-4');

    // --- Release for contests (#431): DRAFT -> SCHEDULED, then the tiers lock ---
    // The generic status move is gone (#2013): an event moves with its slots, so the route answers 404.
    const gone = await c.post({ throwOnError: false, url: '/api/v1/events/{eventId}/transition', path: { eventId }, body: { toStatus: 'SCHEDULED' }, headers: { 'Content-Type': 'application/json' } });
    expect(gone.response?.status).toBe(404);
    const released = await releaseEvent({ throwOnError: false, client: c, path: { eventId } });
    expect(released.response?.status).toBe(200);
    expect((await getEvent({ client: c, path: { eventId } })).data.event.status).toBe('SCHEDULED');
    expectFunctionalError(
      await autoAssignEventSlotTiers({ throwOnError: false, client: c, path: await tierSetSlotPath(c, eventId), body: { tierSize: 6 } }),
      { status: 409, code: 'SPORT_EVENT_TIERS_LOCKED' },
    );

    // --- The tournament starts: the documents restate its start as just past --------------
    await season.start(c, TOURNAMENT);
    // The start is past, so the slot is moved under way as every loaded suite moves it: the
    // root admin's slot status move, which the lifecycle sweep makes in the app.
    expect((await setEventSlotsStatus(c, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');

    // --- Round 1's scores come from the feed's SCORES document; then a single-row correction ---
    await season.playThrough(c, TOURNAMENT, 1);
    const firstRowId = fieldRowOf(0);
    const scored = expectDefined(expectDefined((await listEventParticipants({ client: c, path: { eventId } })).data).participants.find((e) => e.id === firstRowId));
    expect(scored.rounds[0].golf).toMatchObject({ strokes: 70, scoreToPar: -1 });
    expect(scored.standing?.golf).toMatchObject({ eventScoreToPar: -1 });

    // The round is fed, so the correction is the admin's override of it, with a note.
    const correction = await updateEventParticipantGolfRoundScore({
      throwOnError: false,
      client: c,
      path: { eventId, roundNumber: 1, sportEventParticipantId: firstRowId },
      body: { strokes: 65, status: 'FINISHED', note: 'Scorecard misread: 65, not 70.' },
    });
    expect(correction.response?.status).toBe(200);
    expect(expectMatchesSchema(SportEventParticipantResponseSchema, correction.data).participant.rounds[0].golf).toMatchObject({ strokes: 65, scoreToPar: -1 });

    // --- The last round's scores call the event final, and it completes -------------------
    await season.playThrough(c, TOURNAMENT, 4);
    const done = expectDefined((await getEvent({ client: c, path: { eventId } })).data);
    expect(done.event.status).toBe('COMPLETED');

    // --- Re-settle (18.B): Settle again is gone; a completed slot is settled again from its findings ---
    const slot = expectDefined(done.event.slots[0]);
    const resettlePreview = await previewEventSlotResettle({ throwOnError: false, client: c, path: { eventId, seasonSlotId: slot.id } });
    expect(resettlePreview.response?.status).toBe(200);
    const resettleSentAt = new Date();
    const resettle = await resettleEventSlot({ throwOnError: false, client: c, path: { eventId, seasonSlotId: slot.id } });
    expect(resettle.response?.status).toBe(200);
    // The Re-settle answers what its preview offered (#3300).
    expect(expectDefined(resettle.data).consequence).toEqual(expectDefined(resettlePreview.data).consequence);
    const queued = await getFunctionalPrisma().backgroundJob.findMany({
      // The slot's one settle job (#4553): queued by the press, or the correction's waiting one the press joined.
      where: { type: 'SETTLE_SLOT_CONTESTS', sportEventId: eventId, OR: [{ createdAt: { gte: resettleSentAt } }, { status: 'QUEUED' }] },
      select: { type: true },
    });
    expect(queued).toEqual([{ type: 'SETTLE_SLOT_CONTESTS' }]);
    // The feed's later SCORES documents state round 1 as 70 again; the admin's correction holds.
    const afterResettle = await listEventParticipants({ client: c, path: { eventId } });
    const corrected = expectDefined(expectDefined(afterResettle.data).participants.find((row) => row.id === firstRowId));
    expect(corrected.rounds[0].golf).toMatchObject({ strokes: 65, scoreToPar: -1 });
  }, 120_000);

  // No feed of ours sends odds, so a root admin enters a whole field's odds in one grid save. Each
  // row's distinct odds cost a write of their own until #1308, so this save, on the largest field
  // the committed sets hold, is the number the route's query ceiling declares (#3830).
  it("enters odds to win for every golfer of a committed LPGA Tour field in one save, and the field reads every row's odds", async () => {
    await ensureGolfSportRow();
    const admin = await buildRegisteredUser({ displayName: 'Golf Odds Board' });
    createdUserIds.add(admin.userId);
    await promoteToRootAdmin(admin);
    const c = admin.client;
    const { league, set } = await committedEventLeague(getFunctionalPrisma(), {
      setFolder: 'golf-2026/lpga', eventExternalId: 'lpga-tour-2026-lotte-championship-presented-by-hoakalei', slotKeys: ['LOTTE_CHAMPIONSHIP'], name: `LPGA Odds ${RUN}`,
    });
    await sendCommittedSet(c, set, 'BEFORE_PLAY');
    const eventId = await loadedEventId(c, league, 'lpga-tour-2026-lotte-championship-presented-by-hoakalei');
    const loaded = expectDefined((await listEventParticipants({ client: c, path: { eventId } })).data).participants;
    expect(loaded.length).toBe(LARGEST_COMMITTED_FIELD);

    const odds = loaded.map((row, index) => ({ sportEventParticipantId: row.id, oddsToWin: 500 + index * 100 }));
    const save = await updateEventParticipants({ throwOnError: false, client: c, path: { eventId }, body: { note: 'Odds from the clubhouse board.', participants: odds } });
    expect(save.response?.status).toBe(200);

    const read = expectDefined((await listEventParticipants({ client: c, path: { eventId } })).data).participants;
    expect(new Map(read.map((row) => [row.id, row.oddsToWin]))).toEqual(new Map(odds.map((row) => [row.sportEventParticipantId, row.oddsToWin])));
  });

  it('BR-GOLF-ADMIN-AUTHZ: every golf administration write rejects a non-root-admin caller with 403, before validating its input', async () => {
    const member = await buildRegisteredUser({ displayName: 'Golf Non Admin' });
    createdUserIds.add(member.userId);
    const c = member.client;
    const deny = { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' };

    // Deliberately malformed ids and bodies: the refusal must not depend on — or reveal — the input's shape.
    expectFunctionalError(await updateSportLeague({ throwOnError: false, client: c, path: { sportLeagueId: 'x' }, body: { name: 'x' } }), deny);
    expectFunctionalError(await resettleEventSlot({ throwOnError: false, client: c, path: { eventId: 'x', seasonSlotId: 'x' } }), deny);
    expectFunctionalError(await autoAssignEventSlotTiers({ throwOnError: false, client: c, path: { eventId: 'x', seasonSlotId: 'x' }, body: {} }), deny);
    expectFunctionalError(await autoAssignEventSlotPrices({ throwOnError: false, client: c, path: { eventId: 'x', seasonSlotId: 'x' } }), deny);
    expectFunctionalError(await replaceEventSlotTierAssignments({ throwOnError: false, client: c, path: { eventId: 'x', seasonSlotId: 'x' }, body: { note: null, assignments: [] } }), deny);
    expectFunctionalError(await updateEventParticipantGolfRoundScore({ throwOnError: false, client: c, path: { eventId: 'x', roundNumber: 1, sportEventParticipantId: 'x' }, body: { strokes: 70, note: null } }), deny);
    expectFunctionalError(await createTestSlot({
      throwOnError: false,
      client: c,
      path: { sportLeagueId: ANY_UUID },
      body: { slotDefinitionId: ANY_UUID, label: 'x', start: { at: '2030-01-01T00:00:00.000Z', precision: StartPrecision.DATE_TIME } },
    }), deny);
  });
});
