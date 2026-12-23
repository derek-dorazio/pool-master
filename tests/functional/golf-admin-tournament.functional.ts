import { StartPrecision } from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { deleteTestSportLeagues } from '../support/test-slots';
import {
  addEventParticipants,
  applyEventGolfRoundScores,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createEvent,
  createTestSlot,
  createParticipant,
  getEvent,
  listEventParticipants,
  listEventRounds,
  listEventSlotTiers,
  previewEventGolfRoundScores,
  previewEventSlotResettle,
  resettleEventSlot,
  releaseEvent,
  replaceEventSlotTierAssignments,
  replaceEventSlotTiers,
  updateEventParticipantGolfRoundScore,
  updateEventParticipants,
  listEventParticipantStatusMoves,
  setEventParticipantStatus,
  updateSportLeague,
  updateSportLeagueParticipantRankings,
} from '@poolmaster/contract/sdk';
import { buildRegisteredUser, promoteToRootAdmin, createTestEvent, setEventSlotsStatus } from './builders';
import {
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { standardPricingFor } from './standard-pricing';
import { standardSlotPricing } from '../support/budget-pricing';
import { sportRowKeys } from '../support/sport-rows';
import { Sport, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { insertTestSportLeague } from '../support/test-sport-league';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { GolfRoundScorePreviewResponseSchema, SportEventParticipantResponseSchema } from '@poolmaster/shared/dto';
import { tierSetSlotPath } from './tier-set-slot';

// plans/124 §8 — pool-master-z3l. End-to-end golf-admin authoring journey through
// the generated SDK: tour -> players -> roster upload -> tournament in an event
// year -> field seed/edit/guest-add -> tiers/prices -> assignments -> lifecycle
// transitions -> round-score bulk load + correction -> set the current year ->
// clone the year (plans/147 replaced the season with the event year). Plus
// root-admin permission negatives on the new operations.
//
// UC-GOLF-ADMIN-01 (manual tournament setup), UC-GOLF-ADMIN-02 (clone a tour's event
// year calendar), BR-GOLF-ADMIN-AUTHZ (every admin-golf op requires root admin).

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

// Track everything this suite creates so it can be torn down child-first — the
// shared functional cleanup keys off @functional.test users / test provider ids
// and does not know about this suite's own golf rows.
const created = {
  sportEventIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
  participantIds: new Set<string>(),
  userIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  // Safety net for a mid-run failure that created an event this suite never
  // captured (e.g. a clone): sweep by this run's name stamp too.
  const byName = await db.sportEvent.findMany({
    where: { name: { contains: RUN } },
    select: { id: true },
  });
  byName.forEach((e) => created.sportEventIds.add(e.id));
  const namedLeagues = await db.sportLeague.findMany({
    where: { name: { contains: RUN } },
    select: { id: true },
  });
  namedLeagues.forEach((l) => created.sportLeagueIds.add(l.id));

  const eventIds = [...created.sportEventIds];
  const sepRows = eventIds.length
    ? await db.sportEventParticipant.findMany({
        where: { sportEventId: { in: eventIds } },
        select: { id: true },
      })
    : [];
  const sepIds = sepRows.map((r) => r.id);

  if (sepIds.length) {
    await db.contestEntryPick.deleteMany({ where: { sportEventParticipantId: { in: sepIds } } });
    // The rounds' FIELD matches name the golfers as sides (#2008).
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipantId: { in: sepIds } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipantId: { in: sepIds } } });
    await db.sportEventParticipant.deleteMany({ where: { id: { in: sepIds } } });
  }
  if (eventIds.length) {
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  const leagueIds = [...created.sportLeagueIds];
  if (created.participantIds.size) {
    const pids = [...created.participantIds];
    await db.participantProviderMapping.deleteMany({ where: { participantId: { in: pids } } });
  }
  if (created.participantIds.size) {
    await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  }
  if (leagueIds.length) {
    await deleteTestSportLeagues(db, leagueIds);
  }
  if (created.userIds.size) {
    await db.refreshToken.deleteMany({ where: { userId: { in: [...created.userIds] } } });
    await db.user.deleteMany({ where: { id: { in: [...created.userIds] } } });
  }
}

afterAll(async () => {
  await cleanup();
  await disconnectFunctionalPrisma();
});

const ANY_UUID = '00000000-0000-4000-8000-000000000000';

describe('SDK Functional: Golf tournament admin (pool-master-z3l, plans/124 §8; operations per #236)', () => {
  it('UC-GOLF-ADMIN-01/02: walks the full manual authoring journey, the event going in the tour\'s current Season', async () => {
    await ensureGolfSportRow();

    const admin = await buildRegisteredUser({ displayName: 'Golf Admin Pilot' });
    created.userIds.add(admin.userId);
    await promoteToRootAdmin(admin);
    const c = admin.client;

    // --- Sport league (tour) ------------------------------------------------------
    const { id: sportLeagueId } = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.GOLF, name: `PGA Tour ${RUN}` });
    created.sportLeagueIds.add(sportLeagueId);

    // --- 20 participants of the tour, ranked (incl. a tied ranking pair) ------------
    const players: Array<{ id: string; rank: number }> = [];
    for (let i = 0; i < 20; i += 1) {
      const p = await createParticipant({
        throwOnError: false,
        client: c,
        body: { sportLeagueId, participantType: 'INDIVIDUAL', name: `${RUN} Player ${i}`, shortName: `P${i}`, nationality: 'USA' },
      });
      expect(p.response?.status).toBe(201);
      created.participantIds.add(expectDefined(p.data).participant.id);
      // ranks 1..19 with p18 and p19 tied at 19 to exercise the tie-break
      players.push({ id: expectDefined(p.data).participant.id, rank: i >= 18 ? 19 : i + 1 });
    }

    const rosterApply = await updateSportLeagueParticipantRankings({
      throwOnError: false,
      client: c,
      path: { sportLeagueId },
      body: { rankings: players.map((p) => ({ participantId: p.id, ranking: p.rank })) },
    });
    expect(rosterApply.response?.status).toBe(200);
    expect(expectDefined(rosterApply.data).participants.length).toBe(20);

    // --- Event: seeds 4 rounds + 6 default tiers --------------------------------
    const tournament = await createTestEvent({
      client: c,
      body: {
        name: `The ${RUN} Open`,
        venue: 'Royal Functional',
        location: 'Testshire',
        // Far future so the release step below never meets a start that has passed.
        startDate: '2099-07-16T08:00:00.000Z',
        endDate: '2099-07-19T20:00:00.000Z',
        rounds: 4,
        sportLeagueId,
        championshipYear: 2026,
        autoLifecycleEnabled: false,
      },
    });
    expect(tournament.response?.status).toBe(201);
    const eventId = expectDefined(tournament.data).event.id;
    created.sportEventIds.add(eventId);
    expect(expectDefined(tournament.data).event).toMatchObject({ providerMappings: [], isTestData: true, sportLeagueId, championshipYear: 2026, startDate: '2099-07-16T08:00:00.000Z', endDate: '2099-07-19T20:00:00.000Z' });

    const rounds = await listEventRounds({ client: c, path: { eventId } });
    expect(expectDefined(rounds.data).rounds.length).toBe(4);
    const defaultTiers = await listEventSlotTiers({ client: c, path: await tierSetSlotPath(c, eventId) });
    expect(expectDefined(defaultTiers.data).tiers.length).toBe(6);

    // --- The field: the tour's 20 golfers, ranked and seeded in the grid ------------
    const fieldAdd = await addEventParticipants({ throwOnError: false, client: c, path: { eventId }, body: { participantIds: players.map((p) => p.id) } });
    expect(fieldAdd.response?.status).toBe(200);
    expect(expectDefined(fieldAdd.data).added).toBe(20);
    // Each row's distinct values cost a write of their own, so the 20 rows go up in two saves of
    // ten to stay inside the per-request query budget.
    const added = expectDefined((await listEventParticipants({ client: c, path: { eventId } })).data).participants;
    const fieldRowOf = (participantId: string) => expectDefined(added.find((e) => e.participantId === participantId)).id;
    const seedRows = players.map((p, index) => ({ sportEventParticipantId: fieldRowOf(p.id), ranking: p.rank, seedNumber: index + 1 }));
    for (const participants of [seedRows.slice(0, 10), seedRows.slice(10)]) {
      const seeding = await updateEventParticipants({ throwOnError: false, client: c, path: { eventId }, body: { participants, note: null } });
      expect(seeding.response?.status).toBe(200);
    }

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
      const offered = await listEventParticipantStatusMoves({ client: c, path: { eventId, sportEventParticipantId: row.id } });
      // A test event's move is its own write: no note is asked for, and none is sent.
      expect(offered.data.noteRequired).toBe(false);
      const withdrawal = offered.data.moves.find((move) => move.toStatus === 'WITHDRAWN');
      const wd = await setEventParticipantStatus({ client: c, path: { eventId, sportEventParticipantId: row.id }, body: { toStatus: 'WITHDRAWN', note: null } });
      expect(wd.data.consequence).toEqual(withdrawal);
    }

    // --- 21st participant, of another tour, added straight to the field -------
    const guestTour = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.GOLF, name: `LIV ${RUN}` });
    const guestTourId = guestTour.id;
    created.sportLeagueIds.add(guestTourId);
    const guest = await createParticipant({
      client: c,
      body: { sportLeagueId: guestTourId, participantType: 'INDIVIDUAL', name: `${RUN} LIV Guest`, shortName: 'GUEST', nationality: 'ESP' },
    });
    const guestId = expectDefined(guest.data).participant.id;
    created.participantIds.add(guestId);
    const bulkAdd = await addEventParticipants({ throwOnError: false, client: c, path: { eventId }, body: { participantIds: [guestId] } });
    expect(bulkAdd.response?.status).toBe(200);
    expect(expectDefined(bulkAdd.data).added).toBe(1);

    field = await listEventParticipants({ client: c, path: { eventId } });
    expect(expectDefined(expectDefined(field.data).participants.find((e) => e.participantId === guestId)).affiliatedWithSportLeague).toBe(false);
    expectDefined(field.data).participants
      .filter((e) => e.participantId !== guestId)
      .forEach((e) => expect(e.affiliatedWithSportLeague).toBe(true));

    // --- Manually adjust one golfer's odds --------------------------------------
    await updateEventParticipants({
      client: c,
      path: { eventId },
      body: { note: null, participants: [{ sportEventParticipantId: expectDefined(field.data).participants[5].id, oddsToWin: 4242 }] },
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
      c.post({ throwOnError: false, url: '/api/v1/sport-leagues/{sportLeagueId}/participants/rankings/upload/preview', path: { sportLeagueId }, body: { rows: [{ participantId: oversizedTarget.participantId, ranking: 1 }] }, headers: { 'Content-Type': 'application/json' } }),
      c.post({ throwOnError: false, url: '/api/v1/sport-leagues/{sportLeagueId}/participants/rankings/upload', path: { sportLeagueId }, body: { rows: [{ participantId: oversizedTarget.participantId, ranking: 1 }] }, headers: { 'Content-Type': 'application/json' } }),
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
    // The guest golfer is tiered alongside everyone else (tiering ignores affiliation).
    const guestAfterTiering = expectDefined(expectDefined(autoTiers.data).participants.find((e) => e.participantId === guestId));
    expect(guestAfterTiering.valuation?.sportEventTierId).not.toBeNull();

    // --- Auto-assign prices; tier placement must be untouched ------------------
    const tierKeyBySep = new Map(expectDefined(autoTiers.data).participants.map((e) => [e.id, tierKeyById.get(e.valuation?.sportEventTierId ?? '')]));
    const prices = await autoAssignEventSlotPrices({ throwOnError: false, client: c, path: await tierSetSlotPath(c, eventId), body: await standardPricingFor(c) });
    expect(prices.response?.status).toBe(200);
    let pricedCount = 0;
    expectDefined(prices.data).participants.forEach((e) => {
      expect(tierKeyById.get(e.valuation?.sportEventTierId ?? '')).toBe(tierKeyBySep.get(e.id));
      // Every active golfer, the unseeded guest included, gets a price between the Standard
      // profile's floor and top shares of its $50,000 cap (#93).
      if (e.valuation?.price != null) {
        expect(e.valuation.price).toBeGreaterThanOrEqual(6000);
        expect(e.valuation.price).toBeLessThanOrEqual(12000);
        pricedCount += 1;
      }
    });
    expect(pricedCount).toBe(expectDefined(prices.data).participants.filter((e) => e.status === SportEventParticipantStatus.ACTIVE).length);
    const pricedEvent = await getEvent({ client: c, path: { eventId } });
    expect(expectDefined(pricedEvent.data).event.pricing).toMatchObject(await standardPricingFor(c));

    // --- "Drag" one golfer to another tier via the assignments PUT --------------
    const placed = expectDefined(prices.data).participants.filter((e) => e.valuation?.sportEventTierId);
    const mover = expectDefined(placed.find((e) => tierKeyById.get(expectDefined(expectDefined(e.valuation).sportEventTierId)) === 'tier-1'));
    const replaced = await replaceEventSlotTierAssignments({
      throwOnError: false,
      client: c,
      path: await tierSetSlotPath(c, eventId),
      body: {
        note: null,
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

    // --- Lifecycle: SCHEDULED -> IN_PROGRESS ------------------------------------
    const toLive = await setEventSlotsStatus(c, eventId, 'IN_PROGRESS');
    expect(toLive.response?.status).toBe(200);
    expect(expectDefined(toLive.data).event.status).toBe('IN_PROGRESS');

    // --- Round-1 scores: bulk preview + apply, then a single-row correction -----
    const scoreRows = expectDefined(field.data).participants.slice(0, 5).map((e, i) => ({
      participantId: e.participantId,
      strokes: 70 + i,
      scoreToPar: i - 1,
      thru: 18,
      status: 'FINISHED' as const,
    }));
    const preview = await previewEventGolfRoundScores({ throwOnError: false, client: c, path: { eventId, roundNumber: 1 }, body: { rows: scoreRows } });
    expect(preview.response?.status).toBe(200);
    expect(expectMatchesSchema(GolfRoundScorePreviewResponseSchema, preview.data).rollup.unresolved).toBe(0);

    const applyScores = await applyEventGolfRoundScores({ throwOnError: false, client: c, path: { eventId, roundNumber: 1 }, body: { rows: scoreRows } });
    expect(applyScores.response?.status).toBe(200);
    const scored = expectDefined(expectDefined(applyScores.data).participants.find((e) => e.id === expectDefined(field.data).participants[0].id));
    expect(scored.rounds[0].golf).toMatchObject({ strokes: 70, scoreToPar: -1 });
    expect(scored.standing?.golf).toMatchObject({ eventScoreToPar: -1 });

    const correction = await updateEventParticipantGolfRoundScore({
      throwOnError: false,
      client: c,
      path: { eventId, roundNumber: 1, sportEventParticipantId: expectDefined(field.data).participants[0].id },
      body: { strokes: 65, status: 'FINISHED', note: null },
    });
    expect(correction.response?.status).toBe(200);
    expect(expectMatchesSchema(SportEventParticipantResponseSchema, correction.data).participant.rounds[0].golf).toMatchObject({ strokes: 65, scoreToPar: -1 });

    // --- COMPLETE the event -----------------------------------------------------
    const toDone = await setEventSlotsStatus(c, eventId, 'COMPLETED');
    expect(toDone.response?.status).toBe(200);
    expect(expectDefined(toDone.data).event.status).toBe('COMPLETED');

    // --- Re-settle (18.B): Settle again is gone; a completed slot is settled again from its findings ---
    const slot = expectDefined(expectDefined(toDone.data).event.slots[0]);
    const resettlePreview = await previewEventSlotResettle({ throwOnError: false, client: c, path: { eventId, seasonSlotId: slot.id } });
    expect(resettlePreview.response?.status).toBe(200);
    const resettleSentAt = new Date();
    const resettle = await resettleEventSlot({ throwOnError: false, client: c, path: { eventId, seasonSlotId: slot.id } });
    expect(resettle.response?.status).toBe(200);
    // The Re-settle answers what its preview offered (#3300).
    expect(expectDefined(resettle.data).consequence).toEqual(expectDefined(resettlePreview.data).consequence);
    const queued = await getFunctionalPrisma().backgroundJob.findMany({
      where: { type: 'RESETTLE_SLOT_CONTESTS', createdAt: { gte: resettleSentAt }, sportEventId: eventId },
      select: { type: true },
    });
    expect(queued).toEqual([{ type: 'RESETTLE_SLOT_CONTESTS' }]);
    const correctedId = expectDefined(field.data).participants[0].id;
    const afterResettle = await listEventParticipants({ client: c, path: { eventId } });
    const corrected = expectDefined(expectDefined(afterResettle.data).participants.find((row) => row.id === correctedId));
    expect(corrected.rounds[0].golf).toMatchObject({ strokes: 65, scoreToPar: -1 });
  }, 60_000);

  it('BR-GOLF-ADMIN-AUTHZ: every golf administration write rejects a non-root-admin caller with 403, before validating its input', async () => {
    const member = await buildRegisteredUser({ displayName: 'Golf Non Admin' });
    created.userIds.add(member.userId);
    const c = member.client;
    const deny = { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' };

    // Deliberately malformed ids and bodies: the refusal must not depend on — or reveal — the input's shape.
    expectFunctionalError(await updateSportLeague({ throwOnError: false, client: c, path: { sportLeagueId: 'x' }, body: { name: 'x' } }), deny);
    expectFunctionalError(await resettleEventSlot({ throwOnError: false, client: c, path: { eventId: 'x', seasonSlotId: 'x' } }), deny);
    expectFunctionalError(await addEventParticipants({ throwOnError: false, client: c, path: { eventId: 'x' }, body: { participantIds: [] } }), deny);
    expectFunctionalError(await autoAssignEventSlotTiers({ throwOnError: false, client: c, path: { eventId: 'x', seasonSlotId: 'x' }, body: {} }), deny);
    expectFunctionalError(await autoAssignEventSlotPrices({ throwOnError: false, client: c, path: { eventId: 'x', seasonSlotId: 'x' }, body: standardSlotPricing(randomUUID()) }), deny);
    expectFunctionalError(await replaceEventSlotTierAssignments({ throwOnError: false, client: c, path: { eventId: 'x', seasonSlotId: 'x' }, body: { note: null, assignments: [] } }), deny);
    expectFunctionalError(await applyEventGolfRoundScores({ throwOnError: false, client: c, path: { eventId: 'x', roundNumber: 1 }, body: { rows: [] } }), deny);
    expectFunctionalError(await updateEventParticipantGolfRoundScore({ throwOnError: false, client: c, path: { eventId: 'x', roundNumber: 1, sportEventParticipantId: 'x' }, body: { strokes: 70, note: null } }), deny);
    expectFunctionalError(await createEvent({
      throwOnError: false,
      client: c,
      body: { seasonSlotIds: [ANY_UUID], name: 'x' },
    }), deny);
    expectFunctionalError(await createTestSlot({
      throwOnError: false,
      client: c,
      path: { sportLeagueId: ANY_UUID },
      body: { slotDefinitionId: ANY_UUID, label: 'x', startsAt: '2030-01-01T00:00:00.000Z', startsAtPrecision: StartPrecision.DATE_TIME },
    }), deny);
    expectFunctionalError(await createParticipant({ throwOnError: false, client: c, body: { sportLeagueId: ANY_UUID, participantType: 'INDIVIDUAL', name: `denied-${RUN}` } }), deny);
  });
});
