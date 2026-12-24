import { overrideDepsOf } from '../../support/tier-overrides';
import { CALCULATED_PRICES } from '../../support/calculated-writes';
import { calledVia, viaAdmin, viaJobHandler, adminStart, SYSTEM_START } from '../../support/in-memory-background-jobs';
import { legacyMatch } from '../../support/match-sides';
import { recordingDerivations } from '../../support/event-derivations';
import { testEventResults } from '../../support/event-results';
import { expect, jest } from '@jest/globals';
import { AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideLockScope, AdminOverrideSubject, SlotKind, Sport, SportEventStatus, type SportLeagueSeasonSlot, SportEventParticipantStatus, TierSetKind } from '@poolmaster/shared/domain';
import { SportEventParticipantService } from '../../../packages/core-api/src/modules/events/sport-event-participant-service';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { expectDefined } from '../../support/expect-defined';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { inMemoryStandardPricing } from '../../support/budget-pricing';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { roundSlot } from '../../support/round-slots';
import { UNCONTENDED_SCOPE_LOCKS } from '../../support/in-memory-sport-events';

// The field's rules against an in-memory store: the one read every field screen uses,
// seeding from the sport league, adding anyone, the all-or-none grid save, and removal.

/** The boards a field row's move changes: two live or final contests on the event, in one league. */
const CONTESTS = { countOnEvent: async () => ({ contests: 2, leagues: 1 }) };

/** A field service that raises no override warning: what tests of other writes build it with. */
const NO_FINDINGS = { raiseOverrideFlags: async () => undefined };

/** A root admin's hand save: on a synced event an entry needs the note saying why (#3286). */
const ADMIN = { userId: 'admin-1', note: 'The league published it.' };

/** The overrides a store's field rows hold, and the entries that record them. */
function overridesOver(store: InMemorySportEvents) {
  const { overrides, entries } = overrideDepsOf(store).wiring;
  return { overrides, entries };
}

/**
 * A field service over an in-memory store with one event of its own league: a test event unless
 * `synced`, so a grid save writes as the event's own (TEST_DATA) and decides no override.
 */
function setup(sportName: Sport = Sport.GOLF, status: SportEventStatus = SportEventStatus.DRAFT, { synced = false }: { synced?: boolean } = {}) {
  const store = new InMemorySportEvents();
  const sport = store.addSport(sportName);
  const sportLeague = store.addSportLeague(sport.id);
  // A draft, so its prices are still editable (#431); pass a released status to lock them.
  const event = store.addEvent({ sportLeagueId: sportLeague.id, sport: sportName, status });
  store.eventSlotOf(event.id, { isTestData: !synced });
  const domainEvents = new RecordingDomainEvents();
  // The field's result changes reach the results step (#3113), which raises them over the recording.
  const derivations = recordingDerivations(undefined, { results: testEventResults(domainEvents, store.sportEventRepo()) });
  const rosterFollows: string[] = [];
  const { overrides, entries } = overridesOver(store);
  const raisedFlags: Array<{ sportEventId: string | null; flags: readonly { overrideId: string; flag: string }[] }> = [];
  const findings = { raiseOverrideFlags: async (input: { sportEventId: string | null; flags: readonly { overrideId: string; flag: string }[] }) => { raisedFlags.push({ sportEventId: input.sportEventId, flags: input.flags }); } };
  const service = calledVia(new SportEventParticipantService({
    overrides, entries, findings,
    now: () => new Date(),
    fieldCache: new ReadCache<SportEventParticipantView[]>(),
    sportEvents: store.sportEventRepo(),
    field: store.fieldRepo(),
    participants: store.participantRepo(),
    matches: store.matchRepo(), tiers: store.tierRepo(), valuations: store.valuationRepo(),
    playerFieldRows: async ({ sportEventId }) => { rosterFollows.push(sportEventId); },
    contests: CONTESTS,
    ...UNCONTENDED_SCOPE_LOCKS, derivations,
  }), viaAdmin(), { followSeats: viaJobHandler });
  return { store, service, sport, sportLeague, event, domainEvents, rosterFollows, overrides, raisedFlags };
}

describe('SportEventParticipantService.listEventParticipants', () => {
  it('returns each field row with its participant, valuation, standing and its side result in each FIELD Game', async () => {
    const { store, service, sport, event } = setup();
    const golfer = store.addParticipant(sport.id, 'Ana');
    const entry = store.addToField(event.id, golfer.id, { seedNumber: 1 });
    const [round] = await (async () => { await store.addRounds(event.id, [{ roundNumber: 1, scheduledDate: new Date() }]); return store.roundRows; })();
    await store.fieldGameRepo().applyResults(event.id, { standingsBefore: await store.fieldGameRepo().findStandings(event.id),
      writtenAt: new Date(),
      games: [{ roundNumber: round.roundNumber, status: 'COMPLETED', completedAt: null, sides: [{ sportEventParticipantId: entry.id, score: 70, scoreToPar: -2, periodsCompleted: 18, position: null, startPosition: null, status: 'FINISHED' }] }],
      standings: [{ sportEventParticipantId: entry.id, position: 1, displayPosition: '1', status: 'COMPLETE', asOf: new Date(), total: 70, scoreToPar: -2 }],
    });
    await store.valuationRepo().assignSlotPrices({ write: CALCULATED_PRICES,
      slot: store.tierSetSlotOf(event.id),
      pricing: inMemoryStandardPricing(),
      assignments: [{ sportEventParticipantId: entry.id, price: 9, source: 'AUTO_SEED' }],
    });

    const [view] = await service.listEventParticipants(event.id);

    expect(view.participant.name).toBe('Ana');
    expect(view.valuation).toMatchObject({ price: 9 });
    expect(view.standing).toMatchObject({ scoreToPar: -2, total: 70 });
    expect(view.fieldResults).toEqual([expect.objectContaining({ roundNumber: 1, result: expect.objectContaining({ score: 70, scoreToPar: -2, periodsCompleted: 18 }) })]);
  });

  it('flags a participant of the event\'s sport league, and one invited from another league', async () => {
    const { store, service, sport, sportLeague, event } = setup();
    const member = store.addParticipant(sport.id, 'Member', { sportLeagueId: sportLeague.id });
    const guest = store.addParticipant(sport.id, 'Guest', { sportLeagueId: store.addSportLeague(sport.id, 'LIV Golf').id });
    store.addToField(event.id, member.id, { seedNumber: 1 });
    store.addToField(event.id, guest.id, { seedNumber: 2 });

    const views = await service.listEventParticipants(event.id);

    expect(views.map((view) => [view.participant.name, view.affiliatedWithSportLeague])).toEqual([['Member', true], ['Guest', false]]);
  });

  it('flags nobody as affiliated on an event of another sport league\'s series, and fails with 404 for an unknown event', async () => {
    const { store, service, sport } = setup();
    const orphan = store.addSlottedEvent();
    store.addToField(orphan.id, store.addParticipant(sport.id, 'Solo').id);

    await expect(service.listEventParticipants(orphan.id)).resolves.toEqual([expect.objectContaining({ affiliatedWithSportLeague: false })]);
    await expect(service.listEventParticipants('missing')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

// #1163 — what viewers poll is shared by every service in the container for 30 seconds; what
// a write answers with is read now.
describe('SportEventParticipantService — the field viewers share', () => {
  const T0 = new Date('2026-10-28T20:00:00.000Z');

  function sharing() {
    const context = setup();
    const fieldCache = new ReadCache<SportEventParticipantView[]>();
    let now = T0;
    const serviceSharing = () => calledVia(new SportEventParticipantService({ ...UNCONTENDED_SCOPE_LOCKS, derivations: recordingDerivations(), ...overridesOver(context.store), findings: NO_FINDINGS,
      sportEvents: context.store.sportEventRepo(),
      field: context.store.fieldRepo(),
      participants: context.store.participantRepo(),
      matches: context.store.matchRepo(), tiers: context.store.tierRepo(), valuations: context.store.valuationRepo(), playerFieldRows: async () => undefined, contests: CONTESTS,
      fieldCache,
      now: () => now,
    }), viaAdmin(), { followSeats: viaJobHandler });
    return { ...context, fieldCache, serviceSharing, advance: (ms: number) => { now = new Date(T0.getTime() + ms); } };
  }

  it('answers every service in the container with the field one of them read in the last 30 seconds, and reads it again after', async () => {
    const { store, sport, event, serviceSharing, advance } = sharing();
    const golfer = store.addToField(event.id, store.addParticipant(sport.id, 'Ana').id, { ranking: 5 });
    const contestReads = serviceSharing();
    const pickScreenReads = serviceSharing();

    await contestReads.listCachedEventParticipants(event.id);
    golfer.ranking = 1;
    advance(29_999);
    const shared = await pickScreenReads.listCachedEventParticipants(event.id);
    advance(30_000);
    const reread = await pickScreenReads.listCachedEventParticipants(event.id);

    expect(shared.map((row) => row.entry.ranking)).toEqual([5]);
    expect(reread.map((row) => row.entry.ranking)).toEqual([1]);
  });

  it('reads the field afresh within the 30 seconds once a write has forgotten it, and listEventParticipants always reads it now', async () => {
    const { store, sport, event, fieldCache, serviceSharing } = sharing();
    const golfer = store.addToField(event.id, store.addParticipant(sport.id, 'Ana').id, { ranking: 5 });
    const service = serviceSharing();

    await service.listCachedEventParticipants(event.id);
    golfer.ranking = 1;
    const now = await service.listEventParticipants(event.id);
    const stillShared = await service.listCachedEventParticipants(event.id);
    fieldCache.forget(event.id);
    const afterTheWrite = await service.listCachedEventParticipants(event.id);

    expect(now.map((row) => row.entry.ranking)).toEqual([1]);
    expect(stillShared.map((row) => row.entry.ranking)).toEqual([5]);
    expect(afterTheWrite.map((row) => row.entry.ranking)).toEqual([1]);
  });

  it('does not keep a 404 for an unknown event, so an event created since is read', async () => {
    const { serviceSharing } = sharing();

    await expect(serviceSharing().listCachedEventParticipants('missing')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

describe('SportEventParticipantService.getEventParticipant', () => {
  it('reads one field row as the field read gives it, and 404s for a row on another event or an unknown event', async () => {
    const { store, service, sport, sportLeague, event } = setup();
    const ana = store.addParticipant(sport.id, 'Ana');
    store.affiliate(sportLeague.id, ana.id);
    store.addToField(event.id, store.addParticipant(sport.id, 'Bea').id, { seedNumber: 1 });
    const row = store.addToField(event.id, ana.id, { seedNumber: 2 });
    const elsewhere = store.addToField(store.addSlottedEvent({ sportLeagueId: sportLeague.id }).id, ana.id);

    const one = await service.getEventParticipant(event.id, row.id);

    expect(one).toEqual((await service.listEventParticipants(event.id))[1]);
    expect(one).toMatchObject({ participant: { name: 'Ana' }, affiliatedWithSportLeague: true });
    await expect(service.getEventParticipant(event.id, elsewhere.id)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND', statusCode: 404 });
    await expect(service.getEventParticipant('missing', row.id)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

describe('SportEventParticipantService — who can join the field', () => {
  it('offers a real event the league\'s active roster not on the field yet, best rank first, and no test participant', async () => {
    const { store, service, sport, event } = setup(Sport.GOLF, SportEventStatus.DRAFT, { synced: true });
    const onField = store.addParticipant(sport.id, 'On Field', { ranking: 1 });
    const third = store.addParticipant(sport.id, 'Third', { ranking: 3 });
    const second = store.addParticipant(sport.id, 'Second', { ranking: 2 });
    store.addParticipant(sport.id, 'Gone', { ranking: 4, status: 'INACTIVE' });
    store.addParticipant(sport.id, 'Tester', { isTestData: true });
    store.addToField(event.id, onField.id);

    expect((await service.listFieldCandidates(event.id)).map(({ id }) => id)).toEqual([second.id, third.id]);
  });

  it('offers a test event only the league\'s active test participants not on its field (#2096)', async () => {
    const { store, service, sport, event } = setup();
    store.slotsByEvent.set(event.id, [{ id: 'slot-test', isTestData: true } as SportLeagueSeasonSlot]);
    store.addParticipant(sport.id, 'Real');
    const tester = store.addParticipant(sport.id, 'Tester', { isTestData: true });
    const entered = store.addParticipant(sport.id, 'Entered tester', { isTestData: true });
    store.addToField(event.id, entered.id);

    expect((await service.listFieldCandidates(event.id)).map(({ id }) => id)).toEqual([tester.id]);
  });

  it('answers 404 EVENT_NOT_FOUND for an unknown event', async () => {
    const { service } = setup();

    await expect(service.listFieldCandidates('missing')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

describe('SportEventParticipantService — changing the field', () => {
  it('adds anyone to the field, skipping ones already on it', async () => {
    const { store, service, sport, event } = setup();
    const already = store.addParticipant(sport.id, 'A');
    const guest = store.addParticipant(sport.id, 'G');
    store.addToField(event.id, already.id);

    await expect(service.addParticipants(event.id, [already.id, guest.id])).resolves.toEqual({ added: 1, skipped: 1, total: 2 });
    expect(store.field.map((entry) => entry.participantId)).toEqual([already.id, guest.id]);
  });

  it('adds a test participant to an event on a test slot (#2096)', async () => {
    const { store, service, sport, event } = setup();
    store.slotsByEvent.set(event.id, [{ id: 'slot-test', isTestData: true } as SportLeagueSeasonSlot]);
    const tester = store.addParticipant(sport.id, 'Test golfer', { isTestData: true });

    await expect(service.addParticipants(event.id, [tester.id])).resolves.toEqual({ added: 1, skipped: 0, total: 1 });
  });

  it('refuses a player rostered at a position no field picks with 409 FIELD_PARTICIPANT_NOT_PICKABLE, adding no one of those sent (#3715)', async () => {
    const { store, service, sport, event } = setup(Sport.FOOTBALL);
    const quarterback = store.addParticipant(sport.id, 'Quarterback');
    const kicker = store.addParticipant(sport.id, 'Kicker');
    store.notPickable.add(kicker.id);

    await expect(service.addParticipants(event.id, [quarterback.id, kicker.id])).rejects.toMatchObject({ code: 'FIELD_PARTICIPANT_NOT_PICKABLE', statusCode: 409 });
    expect(store.field).toEqual([]);
  });

  it('refuses a test participant on an event the sync keeps with 422 TEST_PARTICIPANT_NOT_ON_TEST_SLOT, adding no one (#2096)', async () => {
    const { store, service, sport, event } = setup(Sport.GOLF, SportEventStatus.DRAFT, { synced: true });
    const real = store.addParticipant(sport.id, 'Real golfer');
    const tester = store.addParticipant(sport.id, 'Test golfer', { isTestData: true });

    await expect(service.addParticipants(event.id, [real.id, tester.id])).rejects.toMatchObject({ code: 'TEST_PARTICIPANT_NOT_ON_TEST_SLOT', statusCode: 422 });
    expect(store.field).toEqual([]);
  });

  it('saves the grid all or none: a row off this event\'s field is refused with 404 before anything is written', async () => {
    const { store, service, sport, event } = setup();
    const entry = store.addToField(event.id, store.addParticipant(sport.id, 'A').id, { ranking: 4 });
    const other = store.addToField(store.addSlottedEvent().id, store.addParticipant(sport.id, 'B').id);

    await expect(service.updateParticipants(event.id, [
      { sportEventParticipantId: entry.id, ranking: 1 },
      { sportEventParticipantId: other.id, ranking: 2 },
    ], ADMIN)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND', statusCode: 404 });
    expect(entry.ranking).toBe(4);

    const [view] = await service.updateParticipants(event.id, [{ sportEventParticipantId: entry.id, ranking: null, price: 11 }], ADMIN);

    expect(view.entry.ranking).toBeUndefined();
    expect(view.valuation).toMatchObject({ price: 11 });
  });

  it('holds a tier and price a root admin sets in the grid of a synced event as overrides on the row\'s valuation, with the save\'s note (#3287)', async () => {
    const { store, service, sport, event, overrides } = setup(Sport.GOLF, SportEventStatus.DRAFT, { synced: true });
    await store.addTiers(event.id, [{ tierKey: 'tier-1', tierNumber: 1 }, { tierKey: 'tier-2', tierNumber: 2 }]);
    const entry = store.addToField(event.id, store.addParticipant(sport.id, 'A').id, { ranking: 4 });

    await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: entry.id, tierKey: 'tier-2', price: 11 }], { userId: ADMIN.userId, note: null }))
      .rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    const [view] = await service.updateParticipants(event.id, [{ sportEventParticipantId: entry.id, tierKey: 'tier-2', price: 11 }], ADMIN);

    const valuationId = expectDefined(store.valuationRows.find((row) => row.sportEventParticipantId === entry.id)).id;
    const held = await overrides.standingOverridesOn(AdminOverrideSubject.SLOT_VALUATION, [valuationId]);
    expect(held.map((override) => [override.fact, override.note]).sort(([a], [b]) => a.localeCompare(b))).toEqual([
      [AdminOverrideFact.SLOT_VALUATION_PRICE, ADMIN.note],
      [AdminOverrideFact.SLOT_VALUATION_TIER, ADMIN.note],
    ]);
    expect(view.valuation).toMatchObject({ price: 11, sportEventSlotTierId: expectDefined(store.tierRows.find((tier) => tier.tierKey === 'tier-2')).id });
  });

  it('writes only the values a grid save changes, leaving out values sent as they already are (#1252)', async () => {
    const store = new InMemorySportEvents();
    const sport = store.addSport(Sport.GOLF);
    const event = store.addEvent({ sportLeagueId: store.addSportLeague(sport.id).id, sport: Sport.GOLF, status: SportEventStatus.DRAFT });
    store.eventSlotOf(event.id, { isTestData: true });
    const field = store.fieldRepo();
    const updateMany = jest.spyOn(field, 'updateMany');
    const service = calledVia(new SportEventParticipantService({ now: () => new Date(), ...UNCONTENDED_SCOPE_LOCKS, derivations: recordingDerivations(), fieldCache: new ReadCache<SportEventParticipantView[]>(), ...overridesOver(store), findings: NO_FINDINGS,
      sportEvents: store.sportEventRepo(), field, participants: store.participantRepo(),
      matches: store.matchRepo(), tiers: store.tierRepo(), valuations: store.valuationRepo(), playerFieldRows: async () => undefined, contests: CONTESTS,
    }), viaAdmin(), { followSeats: viaJobHandler });
    const same = store.addToField(event.id, store.addParticipant(sport.id, 'Same').id, { ranking: 4, oddsToWin: 20 });
    const moved = store.addToField(event.id, store.addParticipant(sport.id, 'Moved').id, { ranking: 5, oddsToWin: 30 });

    await service.updateParticipants(event.id, [
      { sportEventParticipantId: same.id, ranking: 4, oddsToWin: 20 },
      { sportEventParticipantId: moved.id, ranking: 2, oddsToWin: 30, seedNumber: null },
    ], ADMIN);

    expect(updateMany).toHaveBeenCalledWith({
      enterableFacts: { source: { kind: 'TEST_DATA', userId: ADMIN.userId }, at: expect.any(Date), overrideEffects: [] },
      entries: [{ id: same.id, updates: {} }, { id: moved.id, updates: { ranking: 2 } }],
    }, []);
    expect([same.ranking, moved.ranking]).toEqual([4, 2]);
  });

  it('refuses a price in the grid save once the event is released (409 SPORT_EVENT_TIERS_LOCKED), writing nothing', async () => {
    const { store, service, sport, event } = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
    const entry = store.addToField(event.id, store.addParticipant(sport.id, 'A').id, { ranking: 4 });

    await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: entry.id, ranking: 1, price: 11 }], ADMIN))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_TIERS_LOCKED', statusCode: 409 });
    expect(entry.ranking).toBe(4);
    expect(store.valuationRows).toEqual([]);
  });

  it('refuses a price or a tier move in the grid save for a golfer out of the field (409 FIELD_ROW_NOT_IN_FIELD), writing nothing, since there is nothing to place (#3708)', async () => {
    const { store, service, sport, event } = setup();
    await store.addTiers(event.id, [{ tierKey: 'tier-1', tierNumber: 1 }, { tierKey: 'tier-2', tierNumber: 2 }]);
    const withdrawn = store.addToField(event.id, store.addParticipant(sport.id, 'A').id, { ranking: 4, status: SportEventParticipantStatus.WITHDRAWN });

    await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: withdrawn.id, price: 11 }], ADMIN))
      .rejects.toMatchObject({ code: 'FIELD_ROW_NOT_IN_FIELD', statusCode: 409 });
    await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: withdrawn.id, tierKey: 'tier-2' }], ADMIN))
      .rejects.toMatchObject({ code: 'FIELD_ROW_NOT_IN_FIELD', statusCode: 409 });
    expect(store.valuationRows).toEqual([]);
  });

  describe('a tier move in the same save', () => {
    async function tiered() {
      const context = setup();
      const { store, sport, event } = context;
      await store.addTiers(event.id, [{ tierKey: 'tier-1', tierNumber: 1 }, { tierKey: 'tier-2', tierNumber: 2 }]);
      const [tier1, tier2] = await store.tierRepo().findBySlot(store.tierSetSlotOf(event.id).id, TierSetKind.FIELD);
      const add = (name: string) => store.addToField(event.id, store.addParticipant(sport.id, name).id);
      return { ...context, tier1, tier2, add };
    }

    it('places the moved participant after the highest place in its new tier, so a tier with gaps never repeats a place', async () => {
      const { store, service, event, tier1, tier2, add } = await tiered();
      const [first, third, moving] = [add('First'), add('Third'), add('Moving')];
      await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [
        { sportEventParticipantId: first.id, sportEventSlotTierId: tier2.id, tierOrderIndex: 0 },
        { sportEventParticipantId: third.id, sportEventSlotTierId: tier2.id, tierOrderIndex: 2 },
        { sportEventParticipantId: moving.id, sportEventSlotTierId: tier1.id, tierOrderIndex: 0 },
      ]);

      await service.updateParticipants(event.id, [{ sportEventParticipantId: moving.id, tierKey: 'tier-2', price: 900 }], ADMIN);

      expect(store.valuationRows.find((row) => row.sportEventParticipantId === moving.id)).toMatchObject({
        sportEventSlotTierId: tier2.id, tierOrderIndex: 3, price: 900,
      });
    });

    it('gives two participants moved into one tier in one save consecutive places, starting at 0 in an empty tier', async () => {
      const { store, service, event, tier1, add } = await tiered();
      const [a, b] = [add('A'), add('B')];

      await service.updateParticipants(event.id, [
        { sportEventParticipantId: a.id, tierKey: 'tier-1' },
        { sportEventParticipantId: b.id, tierKey: 'tier-1' },
      ], ADMIN);

      expect(store.valuationRows.map((row) => [row.sportEventParticipantId, row.sportEventSlotTierId, row.tierOrderIndex])).toEqual([
        [a.id, tier1.id, 0],
        [b.id, tier1.id, 1],
      ]);
    });

    it('refuses a tier the event does not have (422 UNKNOWN_TIER_KEY) and writes none of the save', async () => {
      const { store, service, event, add } = await tiered();
      const entry = add('A');

      await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: entry.id, ranking: 3, tierKey: 'tier-9' }], ADMIN))
        .rejects.toMatchObject({ code: 'UNKNOWN_TIER_KEY', statusCode: 422 });
      expect(entry.ranking).not.toBe(3);
      expect(store.valuationRows).toEqual([]);
    });

    it('refuses a tier move once the event is released (409 SPORT_EVENT_TIERS_LOCKED)', async () => {
      const { store, service, sport, event } = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
      await store.addTiers(event.id, [{ tierKey: 'tier-1', tierNumber: 1 }]);
      const entry = store.addToField(event.id, store.addParticipant(sport.id, 'A').id);

      await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: entry.id, tierKey: 'tier-1' }], ADMIN))
        .rejects.toMatchObject({ code: 'SPORT_EVENT_TIERS_LOCKED', statusCode: 409 });
      expect(store.valuationRows).toEqual([]);
    });
  });

  it('still saves rank, odds and seed in the grid after the event is released', async () => {
    const { store, service, sport, event } = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
    const entry = store.addToField(event.id, store.addParticipant(sport.id, 'A').id, { ranking: 4 });

    const [view] = await service.updateParticipants(event.id, [
      { sportEventParticipantId: entry.id, ranking: 1, oddsToWin: 12.5, seedNumber: 3 },
    ], ADMIN);

    expect(view.entry).toMatchObject({ ranking: 1, oddsToWin: 12.5, seedNumber: 3, status: SportEventParticipantStatus.ACTIVE });
  });

  it('removes a field row, refusing one a contest entry has picked (409) or one on another event (404)', async () => {
    const { store, service, sport, event } = setup();
    const free = store.addToField(event.id, store.addParticipant(sport.id, 'Free').id);
    const picked = store.addToField(event.id, store.addParticipant(sport.id, 'Picked').id);
    store.picksByEntry.set(picked.id, 2);

    await service.removeParticipant(event.id, free.id);

    expect(store.field.map((entry) => entry.id)).toEqual([picked.id]);
    await expect(service.removeParticipant(event.id, picked.id)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_HAS_PICKS', statusCode: 409 });
    await expect(service.removeParticipant('other-event', picked.id)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND', statusCode: 404 });
  });

  it('refuses to remove a team a bracket match names (409 EVENT_PARTICIPANT_IN_BRACKET), keeping the row', async () => {
    const { store, service, sport, event } = setup(Sport.BASKETBALL);
    const duke = store.addToField(event.id, store.addParticipant(sport.id, 'Duke').id);
    store.matchRows.push(legacyMatch({
      id: 'match-1', sportEventId: event.id, roundNumber: 1, slot: roundSlot(SlotKind.FINAL), matchNumber: 1,
      homeSportEventParticipantId: null, awaySportEventParticipantId: duke.id, isNeutralSite: true,
    }));

    await expect(service.removeParticipant(event.id, duke.id)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_IN_BRACKET', statusCode: 409 });
    expect(store.field.map((entry) => entry.id)).toEqual([duke.id]);
  });
});

describe('SportEventParticipantService.followSeats — a seats-fed draft\'s field is its seated teams (10h.2d)', () => {
  it('adds each seated team the field lacks and removes each team no seat holds, in one write each way with one leaderboard rebuild', async () => {
    const { store, service, sport, event } = setup(Sport.FOOTBALL);
    const [oregon, ohioState, texas] = ['Oregon', 'Ohio State', 'Texas'].map((name) => store.addParticipant(sport.id, name));
    store.addToField(event.id, ohioState.id);
    store.addToField(event.id, texas.id);

    const result = await service.followSeats(event.id, new Set([oregon.id, ohioState.id]));

    expect(result).toEqual({ added: 1, removed: 1, kept: 0 });
    expect(store.field.filter((entry) => entry.sportEventId === event.id).map((entry) => entry.participantId).sort()).toEqual([oregon.id, ohioState.id].sort());
    expect(store.backgroundJobs).toEqual([ eventLiveStandingsJob(event.id, SYSTEM_START)]);
  });

  it('removes only the teams it is told may leave, so one slot\'s seat write never takes off a team another slot is still to seat', async () => {
    const { store, service, sport, event } = setup(Sport.FOOTBALL);
    const [seated, unseatedByWrite, otherSlots] = ['Seated', 'Unseated', 'Other slot'].map((name) => store.addParticipant(sport.id, name));
    for (const team of [seated, unseatedByWrite, otherSlots]) store.addToField(event.id, team.id);

    const result = await service.followSeats(event.id, new Set([seated.id]), new Set([unseatedByWrite.id]));

    expect(result).toEqual({ added: 0, removed: 1, kept: 0 });
    expect(store.field.filter((entry) => entry.sportEventId === event.id).map((entry) => entry.participantId).sort()).toEqual([seated.id, otherSlots.id].sort());
  });

  it('keeps an unseated team\'s row while a pick or a bracket side holds it, and writes nothing when the field already is the seats', async () => {
    const { store, service, sport, event } = setup(Sport.FOOTBALL);
    const [seated, picked, sided] = ['Seated', 'Picked', 'Sided'].map((name) => store.addParticipant(sport.id, name));
    store.addToField(event.id, seated.id);
    const pickedRow = store.addToField(event.id, picked.id);
    const sidedRow = store.addToField(event.id, sided.id);
    store.picksByEntry.set(pickedRow.id, 1);
    store.matchRows.push(legacyMatch({
      id: 'match-1', sportEventId: event.id, roundNumber: 1, slot: roundSlot(SlotKind.ROUND_OF_16), matchNumber: 1,
      homeSportEventParticipantId: sidedRow.id, awaySportEventParticipantId: null, isNeutralSite: false,
    }));

    const result = await service.followSeats(event.id, new Set([seated.id]));

    expect(result).toEqual({ added: 0, removed: 0, kept: 2 });
    expect(store.field.filter((entry) => entry.sportEventId === event.id)).toHaveLength(3);
    expect(store.backgroundJobs).toEqual([]);
  });
  it('keeps an unseated team\'s row a root admin\'s override holds, with the override standing and its feed-disagrees warning raised, and still removes the free rows (#3499)', async () => {
    const { store, service, sport, event, overrides, raisedFlags } = setup(Sport.FOOTBALL);
    const [seated, overridden, free] = ['Seated', 'Overridden', 'Free'].map((name) => store.addParticipant(sport.id, name));
    store.addToField(event.id, seated.id);
    const overriddenRow = store.addToField(event.id, overridden.id);
    store.addToField(event.id, free.id);
    const override = await overrides.open({ subject: { fact: AdminOverrideFact.FIELD_ROW_SEED, subjectId: overriddenRow.id }, kind: AdminOverrideKind.FILL, enteredByUserId: 'admin-1', enteredAt: new Date(), note: 'Seeded by the league.' });

    const result = await service.followSeats(event.id, new Set([seated.id]));

    expect(result).toEqual({ added: 0, removed: 1, kept: 1 });
    expect(store.field.filter((entry) => entry.sportEventId === event.id).map((entry) => entry.participantId).sort()).toEqual([seated.id, overridden.id].sort());
    expect(overrides.rows.map((row) => row.id)).toEqual([override.id]);
    expect(raisedFlags).toEqual([{ sportEventId: event.id, flags: [{ overrideId: override.id, flag: 'FEED_DISAGREES' }] }]);
  });
});

// A bracket's upset bonus reads seeds as they stood at release, so release locks them there (#698).
describe('SportEventParticipantService — seeds on a released bracket', () => {
  it('refuses a seed change on a released basketball event (409 SPORT_EVENT_SEEDS_LOCKED), writing nothing', async () => {
    const { store, service, sport, event } = setup(Sport.BASKETBALL, SportEventStatus.SCHEDULED);
    const duke = store.addToField(event.id, store.addParticipant(sport.id, 'Duke').id, { seedNumber: 1, ranking: 1 });

    await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: duke.id, seedNumber: 2, ranking: 3 }], ADMIN))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_SEEDS_LOCKED', statusCode: 409 });
    expect(duke).toMatchObject({ seedNumber: 1, ranking: 1 });
  });

  it('still saves a released bracket\'s other values, and a seed sent unchanged', async () => {
    const { store, service, sport, event } = setup(Sport.BASKETBALL, SportEventStatus.SCHEDULED);
    const duke = store.addToField(event.id, store.addParticipant(sport.id, 'Duke').id, { seedNumber: 1, ranking: 1 });

    const [view] = await service.updateParticipants(event.id, [{ sportEventParticipantId: duke.id, seedNumber: 1, ranking: 2 }], ADMIN);

    expect(view.entry).toMatchObject({ seedNumber: 1, ranking: 2 });
  });

  it('refuses a seed change on a seated draft test event (409 SPORT_EVENT_SEEDS_FROM_SEATS), whose seeds are its Season seats\'', async () => {
    const { store, service, sport, event } = setup(Sport.BASKETBALL, SportEventStatus.DRAFT);
    store.emptySeatCounts.set(event.id, 0);
    const duke = store.addToField(event.id, store.addParticipant(sport.id, 'Duke').id, { ranking: 1 });

    await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: duke.id, seedNumber: 2 }], ADMIN))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_SEEDS_FROM_SEATS', statusCode: 409 });
    expect(duke.seedNumber).toBeUndefined();
    // The rest of a seated row still saves.
    const [view] = await service.updateParticipants(event.id, [{ sportEventParticipantId: duke.id, ranking: 2 }], ADMIN);
    expect(view.entry).toMatchObject({ ranking: 2 });
  });

  it('changes a bracket\'s seeds freely while the event is a draft', async () => {
    const { store, service, sport, event } = setup(Sport.BASKETBALL, SportEventStatus.DRAFT);
    const duke = store.addToField(event.id, store.addParticipant(sport.id, 'Duke').id, { seedNumber: 1 });

    const [view] = await service.updateParticipants(event.id, [{ sportEventParticipantId: duke.id, seedNumber: 2 }], ADMIN);

    expect(view.entry.seedNumber).toBe(2);
  });
});

// The field upload adjusts golfers already on the field; it resolves rows against the field
// alone and never adds a field row or a participant.
describe('SportEventParticipantService — the field comes from the feed (#2008)', () => {
  it('offers no field upload: a field row changes only through the grid save, named by its id', () => {
    const methods = Object.getOwnPropertyNames(SportEventParticipantService.prototype);

    expect(methods.filter((name) => /upload/i.test(name))).toEqual([]);
    expect(methods).toContain('updateParticipants');
  });
});

describe('SportEventParticipantService — leaderboard rebuild (#1466)', () => {
  it('writes the event\'s live standings job with each field write (add, grid save, removal) and wakes the runner after each', async () => {
    const { store, service, sport, event, domainEvents } = setup();
    const guest = store.addParticipant(sport.id, 'Guest', { sportLeagueId: store.addSportLeague(sport.id, 'LIV Golf').id });

    await service.addParticipants(event.id, [guest.id]);
    const added = expectDefined(store.field.find((entry) => entry.participantId === guest.id));
    await service.updateParticipants(event.id, [{ sportEventParticipantId: added.id, ranking: 3 }], ADMIN);
    await service.removeParticipant(event.id, added.id);

    expect(store.backgroundJobs).toEqual(Array.from({ length: 3 }, () => [ eventLiveStandingsJob(event.id, adminStart())]).flat());
    expect(domainEvents.changedSportEventIds).toEqual([event.id, event.id, event.id]);
  });

  it('writes no rebuild when an add finds everyone already on the field, and none for a refused removal', async () => {
    const { store, service, sport, event, domainEvents } = setup();
    const already = store.addParticipant(sport.id, 'Already');
    const picked = store.addToField(event.id, already.id);
    store.picksByEntry.set(picked.id, 1);

    await service.addParticipants(event.id, [already.id]);
    await expect(service.removeParticipant(event.id, picked.id)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_HAS_PICKS' });

    expect(store.backgroundJobs).toEqual([]);
    expect(domainEvents.handedOutSportEventIds).toEqual([]);
  });
});

describe('SportEventParticipantService status moves (#3300)', () => {
  it('offers each status a field row may move to with what the move does, and that a move on a test event needs no note, and the move answers the same consequence it offered', async () => {
    const { store, service, sport, event } = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
    const entry = store.addToField(event.id, store.addParticipant(sport.id, 'A').id);

    const { noteRequired, moves } = await service.statusMoves(event.id, entry.id);
    expect(noteRequired).toBe(false);
    expect(moves.map((move) => move.toStatus)).toEqual([SportEventParticipantStatus.WITHDRAWN, SportEventParticipantStatus.ELIMINATED, SportEventParticipantStatus.DISQUALIFIED]);
    const offered = moves.find((move) => move.toStatus === SportEventParticipantStatus.WITHDRAWN);
    expect(offered).toEqual({ toStatus: SportEventParticipantStatus.WITHDRAWN, boardsShowingIt: { contests: 2, leagues: 1 }, undoable: true });

    await expect(service.setStatus(event.id, entry.id, SportEventParticipantStatus.WITHDRAWN, ADMIN)).resolves.toEqual(offered);
    expect(entry.status).toBe(SportEventParticipantStatus.WITHDRAWN);
  });

  it('returns a withdrawn row to the field as its move back offered, rebuilding the event\'s boards with the write', async () => {
    const { store, service, sport, event, domainEvents } = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
    const entry = store.addToField(event.id, store.addParticipant(sport.id, 'A').id, { status: SportEventParticipantStatus.WITHDRAWN });

    const back = (await service.statusMoves(event.id, entry.id)).moves.find((move) => move.toStatus === SportEventParticipantStatus.ACTIVE);
    await expect(service.setStatus(event.id, entry.id, SportEventParticipantStatus.ACTIVE, ADMIN)).resolves.toEqual(back);

    expect(entry.status).toBe(SportEventParticipantStatus.ACTIVE);
    expect(domainEvents.collected.map((collected) => collected.type)).toContain('SPORT_EVENT_RESULTS_CHANGED');
  });

  it('writes the player rows of a draft event\'s field from the roster when a row\'s status moves, and leaves a released event\'s alone', async () => {
    const draft = setup(Sport.GOLF, SportEventStatus.DRAFT);
    const draftRow = draft.store.addToField(draft.event.id, draft.store.addParticipant(draft.sport.id, 'A').id);
    await draft.service.setStatus(draft.event.id, draftRow.id, SportEventParticipantStatus.WITHDRAWN, ADMIN);
    expect(draft.rosterFollows).toEqual([draft.event.id]);

    const released = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
    const releasedRow = released.store.addToField(released.event.id, released.store.addParticipant(released.sport.id, 'A').id);
    await released.service.setStatus(released.event.id, releasedRow.id, SportEventParticipantStatus.WITHDRAWN, ADMIN);
    expect(released.rosterFollows).toEqual([]);
  });

  it('answers null and writes nothing for the status the row already has', async () => {
    const { store, service, sport, event, domainEvents } = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
    const entry = store.addToField(event.id, store.addParticipant(sport.id, 'A').id);

    await expect(service.setStatus(event.id, entry.id, SportEventParticipantStatus.ACTIVE, ADMIN)).resolves.toBeNull();
    expect(domainEvents.collected).toEqual([]);
  });

  it('refuses a row on another event\'s field with 404 EVENT_PARTICIPANT_NOT_FOUND, writing nothing', async () => {
    const { store, service, sport, event, sportLeague } = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
    const other = store.addSlottedEvent({ sportLeagueId: sportLeague.id, sport: Sport.GOLF, status: SportEventStatus.SCHEDULED });
    const entry = store.addToField(other.id, store.addParticipant(sport.id, 'A').id);

    await expect(service.statusMoves(event.id, entry.id)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND', statusCode: 404 });
    await expect(service.setStatus(event.id, entry.id, SportEventParticipantStatus.WITHDRAWN, ADMIN)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND', statusCode: 404 });
    expect(entry.status).toBe(SportEventParticipantStatus.ACTIVE);
  });
});

// On an event a feed syncs, a value a root admin enters is an override of the feed's (#3286): a
// ranking, seed or odds the feed states none of is a fill; a status the feed states is a correction.
describe('SportEventParticipantService — a hand save on a synced event is an admin\'s entry (#3286)', () => {
  it('fills a seed the feed states none of, recording a FILL with who and why, and replaces the fill with a newer entry of the same kind', async () => {
    const { store, service, sport, event, overrides } = setup(Sport.BASKETBALL, SportEventStatus.DRAFT, { synced: true });
    const okc = store.addToField(event.id, store.addParticipant(sport.id, 'Thunder').id, { ranking: 1 });

    await service.updateParticipants(event.id, [{ sportEventParticipantId: okc.id, seedNumber: 2 }], ADMIN);
    const [first] = overrides.rows;
    await service.updateParticipants(event.id, [{ sportEventParticipantId: okc.id, seedNumber: 3 }], ADMIN);

    expect(okc.seedNumber).toBe(3);
    expect(first).toMatchObject({ fact: AdminOverrideFact.FIELD_ROW_SEED, kind: AdminOverrideKind.FILL, subjectId: okc.id, enteredByUserId: ADMIN.userId, note: ADMIN.note });
    expect(overrides.closed).toEqual([{ id: first.id, reason: AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN, closedValue: 2 }]);
    expect(overrides.rows).toEqual([expect.objectContaining({ fact: AdminOverrideFact.FIELD_ROW_SEED, kind: AdminOverrideKind.FILL, subjectId: okc.id })]);
  });

  it('takes the event\'s lock once for a grid save and once for a status move, so the field sync\'s write cannot come between an entry\'s read and its write (#3501)', async () => {
    const { store, service, sport, event, overrides } = setup(Sport.BASKETBALL, SportEventStatus.DRAFT, { synced: true });
    const okc = store.addToField(event.id, store.addParticipant(sport.id, 'Thunder').id, { ranking: 1 });
    const eventLock = { kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: event.id };

    await service.updateParticipants(event.id, [{ sportEventParticipantId: okc.id, seedNumber: 2 }], ADMIN);
    expect(overrides.locked).toEqual([eventLock]);

    await service.setStatus(event.id, okc.id, SportEventParticipantStatus.WITHDRAWN, ADMIN);
    expect(overrides.locked).toEqual([eventLock, eventLock]);
  });

  it('refuses a ranking, seed or odds the feed states (409 FIELD_ROW_VALUE_FROM_FEED), writing none of the save', async () => {
    const { store, service, sport, event, overrides } = setup(Sport.BASKETBALL, SportEventStatus.DRAFT, { synced: true });
    const okc = store.addToField(event.id, store.addParticipant(sport.id, 'Thunder').id, { seedNumber: 1 });
    const den = store.addToField(event.id, store.addParticipant(sport.id, 'Nuggets').id);

    await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: den.id, ranking: 4 }, { sportEventParticipantId: okc.id, seedNumber: 2 }], ADMIN))
      .rejects.toMatchObject({ code: 'FIELD_ROW_VALUE_FROM_FEED', statusCode: 409 });
    expect([okc.seedNumber, den.ranking, overrides.rows]).toEqual([1, undefined, []]);
    // A value sent unchanged is no entry, so the rest of the row still saves.
    const [view] = await service.updateParticipants(event.id, [{ sportEventParticipantId: okc.id, seedNumber: 1, ranking: 2 }], ADMIN);
    expect(view.entry).toMatchObject({ seedNumber: 1, ranking: 2 });
  });

  it('refuses clearing a value by hand (409 ADMIN_OVERRIDE_REMOVE_TO_CLEAR): a fill is taken back by removing its override', async () => {
    const { store, service, sport, event } = setup(Sport.GOLF, SportEventStatus.DRAFT, { synced: true });
    const ana = store.addToField(event.id, store.addParticipant(sport.id, 'Ana').id, { oddsToWin: 12 });

    await expect(service.updateParticipants(event.id, [{ sportEventParticipantId: ana.id, oddsToWin: null }], ADMIN))
      .rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR', statusCode: 409 });
    expect(ana.oddsToWin).toBe(12);
  });

  it('refuses an entry with no note (422 ADMIN_OVERRIDE_NOTE_REQUIRED), and needs none for a test event\'s own write', async () => {
    const synced = setup(Sport.GOLF, SportEventStatus.DRAFT, { synced: true });
    const ana = synced.store.addToField(synced.event.id, synced.store.addParticipant(synced.sport.id, 'Ana').id);
    const test = setup(Sport.GOLF, SportEventStatus.DRAFT);
    const bea = test.store.addToField(test.event.id, test.store.addParticipant(test.sport.id, 'Bea').id, { ranking: 4 });

    await expect(synced.service.updateParticipants(synced.event.id, [{ sportEventParticipantId: ana.id, ranking: 3 }], { userId: ADMIN.userId, note: null }))
      .rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await expect(synced.service.setStatus(synced.event.id, ana.id, SportEventParticipantStatus.WITHDRAWN, { userId: ADMIN.userId, note: null }))
      .rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await test.service.updateParticipants(test.event.id, [{ sportEventParticipantId: bea.id, ranking: null }], { userId: ADMIN.userId, note: null });

    expect([ana.ranking, ana.status, bea.ranking, synced.overrides.rows, test.overrides.rows]).toEqual([undefined, SportEventParticipantStatus.ACTIVE, undefined, [], []]);
  });

  it('records a status move as a CORRECTION carrying the feed\'s status, and none on a test event', async () => {
    const synced = setup(Sport.GOLF, SportEventStatus.SCHEDULED, { synced: true });
    const ana = synced.store.addToField(synced.event.id, synced.store.addParticipant(synced.sport.id, 'Ana').id);
    const test = setup(Sport.GOLF, SportEventStatus.SCHEDULED);
    const bea = test.store.addToField(test.event.id, test.store.addParticipant(test.sport.id, 'Bea').id);

    await synced.service.setStatus(synced.event.id, ana.id, SportEventParticipantStatus.WITHDRAWN, ADMIN);
    await test.service.setStatus(test.event.id, bea.id, SportEventParticipantStatus.WITHDRAWN, ADMIN);

    expect([ana.status, bea.status]).toEqual([SportEventParticipantStatus.WITHDRAWN, SportEventParticipantStatus.WITHDRAWN]);
    expect(synced.overrides.rows).toEqual([expect.objectContaining({ fact: AdminOverrideFact.FIELD_ROW_STATUS, kind: AdminOverrideKind.CORRECTION, subjectId: ana.id, note: ADMIN.note })]);
    expect(test.overrides.rows).toEqual([]);
  });
});
