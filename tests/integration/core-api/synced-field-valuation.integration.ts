import { expect } from '@jest/globals';
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { JobStartedAs, AdminOverrideFact, AdminOverrideKind, ProviderCode, providerRowOf, ProviderSyncFindingKind, ProviderSyncFindingStatus, SportEventStatus, budgetRosterSizes } from '@poolmaster/shared/domain';
import { calledVia } from '../../support/in-memory-background-jobs';
import { ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { testDomainEvents, testJobQueue } from '../../support/domain-events';
import { SyncedFieldValuationService } from '../../../packages/core-api/src/modules/events/synced-field-valuation';
import { cleanupTestData, getAppPrisma, getPrisma, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationTiers, providerRowIdOf, integrationAdapters, integrationOverrideOffers, viaFieldSyncUnit, asWriteRoute, integrationSportEventServices, asRootAdminRequest, createTestUser, integrationParticipantService, integrationEventDerivations, integrationPlayerFieldRows, integrationOwners } from '../helpers';
import { createSportEventParticipantService } from '../../../packages/core-api/src/modules/events/wiring';
import { seedEventWithField } from '../list-route-seeds';
import { mapEventToProvider } from '../../support/event-edition';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements } from '../statement-log';
import { whileTableRefuses } from '../refused-writes';
import { expectDefined } from '../../support/expect-defined';
import { tierSetSlot } from '../../support/event-tier-sets';
import { STANDARD_PRICING } from '../../support/budget-pricing';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { newTemplateRulesConfigurationId, testRules } from '../../support/rules-configuration';
/** A root admin's hand value as its save records it (#3287). */
const HAND_ENTRY = { kind: AdminOverrideKind.CORRECTION, enteredAt: new Date('2026-12-01T12:00:00.000Z'), note: 'The league published its seeding.' };

import { holdSportEventLock, holdTransaction, waitsBehind, waitUntilBlockedBy, waitUntilBlockedThrough } from '../contest-lock';
import { syncFindingActionDefinitions, syncFindingKindDefinitions } from '../../support/sync-finding-definitions';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

// Tiers and prices made from the feed after each field sync (#1822), in the VALUE_SYNCED_FIELD job
// (#3061), against real Postgres: the
// valuations and the event's salary cap written through the adapters, a hand edit kept, a
// released event left alone, and a cost in statements that does not grow with the field.

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

function valuationService(findings: ConstructorParameters<typeof SyncedFieldValuationService>[0]['findings'] = integrationSyncFindings(getAppPrisma())) {
  return calledVia(new SyncedFieldValuationService({
    sportEvents: integrationOwners().events.sportEvents,
    tiers: integrationTiers(),
    findings,
  }), viaFieldSyncUnit);
}

/** A golf event of `golfers` golfers on two empty tiers, each with the feed's odds unless `withOdds` is false. */
async function syncedEvent(golfers: number, status: SportEventStatus = SportEventStatus.DRAFT, withOdds = true, startsInDays = 30) {
  const { event, field } = await seedEventWithField(golfers, { status, startsInDays });
  if (withOdds) {
    for (const [index, row] of field.entries()) {
      await getPrisma().sportEventParticipant.update({ where: { id: row.id }, data: { oddsToWin: 5 + index } });
    }
  }
  const tierSet = await tierSetSlot(getPrisma(), event.id);
  await getPrisma().sportEventSlotTier.createMany({
    data: [1, 2].map((tierNumber) => ({ sportEventSlotId: tierSet.id, tierKey: `tier-${tierNumber}`, tierNumber })),
  });
  // The provider's id for the event (#2004), which a field sync names it by.
  const ref = { sportEventId: event.id, providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, externalId: `valuation-${event.id}` };
  await mapEventToProvider(getPrisma(), event.id, { providerCode: ref.providerCode, externalId: ref.externalId });
  return { event, field, ref };
}

/** The valuation job with the real findings service, which raises and resolves FIELD_HAS_NO_ORDER. */
async function withFindings() {
  const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
  const followUps = valuationService(new ProviderSyncFindingService({
    kindDefinitions: syncFindingKindDefinitions,
    actionDefinitions: syncFindingActionDefinitions,
    jobs: testJobQueue(),
    ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
    domainEvents: testDomainEvents(),
    repository: integrationOwners().ingestion.providerSyncFindings,
    offers: integrationOverrideOffers(getAppPrisma()),
    queuedJobs: integrationAdapters(getAppPrisma()).backgroundJobs,
    providers: providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]),
    participants: integrationParticipantService(getAppPrisma(), testDomainEvents()),
    slotDefinitions: integrationAdapters().slotDefinitions,
    slotNamePatterns: integrationAdapters().providerDefinitionMappings,
    slotRevisions: integrationAdapters().slotStatuses,
    now: () => new Date(),
  }));
  return { provider, followUps };
}

function valuationsOf(sportEventId: string) {
  return getPrisma().sportEventSlotParticipantValuation.findMany({ where: { sportEventParticipant: { sportEventId } } });
}

describe('Synced field valuation (#1822)', () => {
  it('tiers and prices a synced draft field by its odds and stores the league\'s pricing profile\'s budget on the event\'s slot', async () => {
    const { event, ref } = await syncedEvent(4);
    const service = valuationService();

    expect(await service.value(ref.sportEventId)).toMatchObject({
      outcome: 'VALUED',
      tiers: { result: 'MADE', basis: 'ODDS', tierCount: 2 },
      prices: { result: 'MADE', basis: 'ODDS', pricedCount: 4, pricingProfile: 'STANDARD' },
    });
    const made = await valuationsOf(event.id);
    expect(made).toHaveLength(4);
    expect(made.every((row) => row.sportEventSlotTierId !== null && row.tierAssignedSource === 'AUTO_ODDS' && row.priceAssignedSource === 'AUTO_ODDS')).toBe(true);
    expect(await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { salaryCap: true } })).toEqual({ salaryCap: STANDARD_PRICING.budget });
    // Priced for every number of picks a budget contest may ask for (#4428).
    const prices = await getPrisma().sportEventSlotParticipantPrice.findMany({ where: { valuation: { sportEventId: event.id } } });
    expect(new Set(prices.map((price) => price.rosterSize))).toEqual(new Set(budgetRosterSizes()));
    expect(prices).toHaveLength(4 * budgetRosterSizes().length);
  });

  it('keeps no tier when the prices, the valuation\'s second write, are refused, so a failed valuation never leaves a field tiered and unpriced (#3005)', async () => {
    const { event, ref } = await syncedEvent(4);
    const slotBefore = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id } });

    // The valuation writes the slot's tiers, then its prices: the database refuses the salary cap.
    await expect(whileTableRefuses(getPrisma(), 'sport_event_slots', 'UPDATE', () => valuationService().value(ref.sportEventId), 'NEW.salary_cap IS DISTINCT FROM OLD.salary_cap'))
      .rejects.toThrow(/test refuses UPDATE on sport_event_slots/);

    expect(await valuationsOf(event.id)).toEqual([]);
    expect(await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id } })).toEqual(slotBefore);
  });

  it('writes nothing when a re-sync finds the same field, and closes a hand placement the calculation agrees with', async () => {
    const { event, ref } = await syncedEvent(4);
    const service = valuationService();
    await service.value(ref.sportEventId);
    const made = await valuationsOf(event.id);

    const repeat = await recordStatements(() => service.value(ref.sportEventId));
    expect(repeat.result).toMatchObject({ tiers: { result: 'UNCHANGED' }, prices: { result: 'UNCHANGED' } });
    expect(repeat.statements.filter(({ sql }) => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql))).toEqual([]);

    // A tier held by hand where the calculation places it anyway: the calculation agrees, so the
    // hand placement has done its work and closes, as a correction the feed agrees with does (#3287).
    const held = await getPrisma().adminOverride.create({ data: { ...HAND_ENTRY, fact: AdminOverrideFact.SLOT_VALUATION_TIER, sportEventSlotParticipantValuationId: expectDefined(made[0]).id }, select: { id: true } });
    expect(await service.value(ref.sportEventId)).toMatchObject({ tiers: { heldByHand: 0 }, prices: { result: 'UNCHANGED' } });
    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: held.id }, select: { status: true, closeReason: true } }))
      .resolves.toEqual({ status: 'CLOSED', closeReason: 'FEED_AGREED' });
    const tierOfRow = (rows: readonly { sportEventParticipantId: string; sportEventSlotTierId: string | null }[]) => new Map(rows.map((row) => [row.sportEventParticipantId, row.sportEventSlotTierId]));
    expect(tierOfRow(await valuationsOf(event.id))).toEqual(tierOfRow(made));
  });

  it('moves the event\'s field version once when only its prices are made again, so a kept leaderboard shows the new ones, and not when they are unchanged (#4428)', async () => {
    const { event, ref } = await syncedEvent(4);
    const service = valuationService();
    await service.value(ref.sportEventId);
    const fieldVersion = async () => (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { fieldVersion: true } })).fieldVersion;
    const before = await fieldVersion();

    expect(await service.value(ref.sportEventId)).toMatchObject({ prices: { result: 'UNCHANGED' } });
    expect(await fieldVersion()).toBe(before);

    // Prices stored as another release worked them out: the tiers still match, the prices do not.
    await getPrisma().sportEventSlotParticipantPrice.updateMany({ where: { valuation: { sportEventId: event.id } }, data: { price: 1 } });
    expect(await service.value(ref.sportEventId)).toMatchObject({ tiers: { result: 'UNCHANGED' }, prices: { result: 'MADE' } });
    expect(await fieldVersion()).toBe(before + 1);
  });

  it('shows the hand placement gone once a re-sync agrees with it and closes it (#3688)', async () => {
    const { event, ref } = await syncedEvent(4);
    const service = valuationService();
    await service.value(ref.sportEventId);
    const row = expectDefined((await valuationsOf(event.id))[0]);
    // A tier held by hand where the calculation places it anyway.
    const held = await getPrisma().adminOverride.create({ data: { ...HAND_ENTRY, fact: AdminOverrideFact.SLOT_VALUATION_TIER, sportEventSlotParticipantValuationId: row.id }, select: { id: true } });
    const fieldService = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationSyncFindings(), testDomainEvents());
    const handTier = async () => (await fieldService.adminField(event.id)).find((each) => each.entry.id === row.sportEventParticipantId)?.handValues.tierOverrideId;

    expect(await handTier()).toBe(held.id);
    await service.value(ref.sportEventId);

    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: held.id }, select: { closeReason: true } })).resolves.toEqual({ closeReason: 'FEED_AGREED' });
    expect(await handTier()).toBeNull();
  });

  it('writes no tier or price on a field with no odds, seeds or ranks, since a name orders nothing', async () => {
    const { event, ref } = await syncedEvent(4, SportEventStatus.DRAFT, false);

    expect(await valuationService().value(ref.sportEventId)).toEqual({ outcome: 'SKIPPED', reason: 'NO_ORDER' });
    expect(await valuationsOf(event.id)).toEqual([]);
  });

  it('writes no tier or price on a released event', async () => {
    const { event, ref } = await syncedEvent(4, SportEventStatus.SCHEDULED);

    expect(await valuationService().value(ref.sportEventId)).toEqual({ outcome: 'SKIPPED', reason: 'LOCKED' });
    expect(await valuationsOf(event.id)).toEqual([]);
  });

  it('keeps a released event\'s prices and salary cap when the feed then orders its field the other way round (#4428)', async () => {
    const { event, field, ref } = await syncedEvent(4);
    await valuationService().value(ref.sportEventId);
    const stored = async () => ({
      slot: await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { salaryCap: true } }),
      prices: await getPrisma().sportEventSlotParticipantPrice.findMany({ where: { valuation: { sportEventId: event.id } }, orderBy: [{ sportEventParticipantId: 'asc' }, { rosterSize: 'asc' }] }),
    });
    const released = await stored();
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    for (const [index, row] of field.entries()) await getPrisma().sportEventParticipant.update({ where: { id: row.id }, data: { oddsToWin: 50 - index } });

    expect(await valuationService().value(ref.sportEventId)).toEqual({ outcome: 'SKIPPED', reason: 'LOCKED' });

    expect(released.prices).toHaveLength(4 * budgetRosterSizes().length);
    await expect(stored()).resolves.toEqual(released);
  });

  it('tiers and prices a field of 20 in the same statements as a field of 2', async () => {
    const service = valuationService();
    await expectSameStatementCount({
      seed: async (golfers) => (await syncedEvent(golfers)).ref,
      call: (ref) => service.value(ref.sportEventId),
      rowsShown: (outcome) => (outcome.outcome === 'VALUED' && outcome.prices.result === 'MADE' ? outcome.prices.pricedCount : 0),
    });
  });

  it('raises a FIELD_HAS_NO_ORDER finding on a synced field with no odds, seeds or ranks, and resolves it once the feed brings odds', async () => {
    const { event, field, ref } = await syncedEvent(3, SportEventStatus.DRAFT, false);
    const { provider, followUps } = await withFindings();
    const findings = () => getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.FIELD_HAS_NO_ORDER } });

    await followUps.run({ sportEventId: ref.sportEventId, provider: providerRowOf(ref) });
    expect(await findings()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, sportLeagueId: event.sportLeagueId, providerId: provider.id })]);

    for (const [index, row] of field.entries()) {
      await getPrisma().sportEventParticipant.update({ where: { id: row.id }, data: { oddsToWin: 5 + index } });
    }
    await followUps.run({ sportEventId: ref.sportEventId, provider: providerRowOf(ref) });
    expect((await findings()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });
  it('values no draft whose every slot has started and raises no FIELD_HAS_NO_ORDER on it, resolving one raised before the start (#3278), since no contest can be made on it any more', async () => {
    const { event, ref } = await syncedEvent(3, SportEventStatus.DRAFT, false);
    const { followUps } = await withFindings();
    const findings = () => getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.FIELD_HAS_NO_ORDER } });
    await followUps.run({ sportEventId: ref.sportEventId, provider: providerRowOf(ref) });
    expect((await findings()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.OPEN]);

    // The event's one slot starts: the feed dates it yesterday.
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { startDate: yesterday } });
    await getPrisma().sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: event.id } }, data: { startsAt: yesterday } });

    expect(await valuationService().value(ref.sportEventId)).toEqual({ outcome: 'SKIPPED', reason: 'NOTHING_LEFT_TO_START' });
    await followUps.run({ sportEventId: ref.sportEventId, provider: providerRowOf(ref) });
    expect((await findings()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
    expect(await valuationsOf(event.id)).toEqual([]);
  });

  it('raises no FIELD_HAS_NO_ORDER on a draft first field-synced after its every slot started (#3278)', async () => {
    const { event, ref } = await syncedEvent(3, SportEventStatus.DRAFT, false, -1);
    const { followUps } = await withFindings();

    await followUps.run({ sportEventId: ref.sportEventId, provider: providerRowOf(ref) });

    expect(await getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.FIELD_HAS_NO_ORDER } })).toEqual([]);
  });
});

/**
 * The valuation job and every other writer of an event's tiers and prices take the event's lock
 * first (#3506, the lock #3501 adds), and the job reads the event, its editable check and the
 * valuations under it. Each test holds the event's row from a connection of its own, as the other
 * writer would, with its write made and not yet committed.
 */
describe('a synced field valuation and another writer of the event at once (#3506)', () => {
  /** Holds the event's row as an admin's tier or price save, or a release, would; `work` is that write. */
  const holdEvent = (sportEventId: string, work: Parameters<typeof holdTransaction>[1] = async () => undefined) =>
    holdTransaction(getPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "sport_events" WHERE id = ${sportEventId}::uuid FOR NO KEY UPDATE`;
      await work(tx);
    });

  /** True when `write` waited for the holder; false when it finished without waiting. */
  const waitedFor = (holderPid: number, write: Promise<unknown>): Promise<boolean> =>
    Promise.race([waitUntilBlockedBy(getPrisma(), holderPid).then(() => true), write.then(() => false, () => false)]);

  /**
   * What a release needs beyond its tiered and priced field: a scheduled round and a tiered setup
   * over the event's slot. Answers the setup's id: the test deletes it, as clean-up keeps the
   * setups of a league that has them.
   */
  async function readyToRelease(event: { id: string; sportLeagueId: string; startDate: Date }): Promise<string> {
    const slot = await tierSetSlot(getPrisma(), event.id);
    await getPrisma().sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: slot.id, roundNumber: 1, scheduledDate: event.startDate } });
    const { seasonSlot } = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: slot.id }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
    const setup = await getPrisma().contestConfigTemplate.create({
      select: { id: true },
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(getPrisma()),
        rulesConfigurationId: await newTemplateRulesConfigurationId(getPrisma(), testRules('TIERED')),
        sportLeagueId: event.sportLeagueId, coverageMode: 'ONE_SLOT', contestType: 'TIERED', name: 'Tiered', description: 'Tiered', sortOrder: 1, active: true,
        templateKey: `valuation-release-${event.id}`,
        slots: { create: { sportLeagueCompetitionSlotId: seasonSlot.sportLeagueCompetitionSlotId } },
      },
    });
    return setup.id;
  }

  /** A valued field whose feed has since turned its odds round, so a valuation now would re-tier and re-price every row. */
  async function valuedThenReordered() {
    const synced = await syncedEvent(4);
    await valuationService().value(synced.ref.sportEventId);
    for (const [index, row] of synced.field.entries()) {
      await getPrisma().sportEventParticipant.update({ where: { id: row.id }, data: { oddsToWin: 50 - index } });
    }
    const [row] = await getPrisma().sportEventSlotParticipantValuation.findMany({ where: { sportEventParticipantId: expectDefined(synced.field[0]).id } });
    return { ...synced, row: expectDefined(row, 'the first golfer\'s valuation') };
  }

  it('makes the valuation job and an admin\'s tier save each wait while the other holds the event, then both finish', async () => {
    const { event, field, ref } = await valuedThenReordered();
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const holder = holdEvent(event.id);
    const pid = await holder.ready;

    const valued = valuationService().value(ref.sportEventId);
    const jobWaited = await waitedFor(pid, valued);
    const saved = asWriteRoute(() => integrationTiers().replaceTierAssignments({
      sportEventId: event.id,
      admin: { userId: admin.id, note: HAND_ENTRY.note },
      // The job runs first and turns the field round, so this golfer is not in the top tier it left: a move.
      assignments: [{ sportEventParticipantId: expectDefined(field[0]).id, tierKey: 'tier-1', tierOrderIndex: 0 }],
    }));
    // The save is the second writer waiting behind the holder, directly or behind the job.
    const saveWaited = await waitUntilBlockedThrough(getPrisma(), pid, 2).then(() => true, () => false);
    await holder.release();

    expect(jobWaited).toBe(true);
    expect(saveWaited).toBe(true);
    await expect(valued).resolves.toMatchObject({ outcome: 'VALUED' });
    await expect(saved).resolves.toBeUndefined();
  });

  it('keeps a tier place an admin set by hand while the valuation job was under way, held by its override (#3287)', async () => {
    const { event, ref, row } = await valuedThenReordered();
    // The admin's save has written its row and opened its override, not yet committed, holding the event as its unit of work does.
    const save = holdEvent(event.id, async (tx) => {
      await tx.sportEventSlotParticipantValuation.update({ where: { id: row.id }, data: { tierOrderIndex: 99 } });
      await tx.adminOverride.create({ data: { ...HAND_ENTRY, fact: AdminOverrideFact.SLOT_VALUATION_TIER, sportEventSlotParticipantValuationId: row.id } });
    });
    const pid = await save.ready;

    const valued = valuationService().value(ref.sportEventId);
    const jobWaited = await waitedFor(pid, valued);
    await save.release();
    expect(jobWaited).toBe(true);
    await valued;

    const after = await getPrisma().sportEventSlotParticipantValuation.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.tierOrderIndex).toBe(99);
  });

  it('leaves the tiers and prices of an event released while the valuation job was under way, answering LOCKED', async () => {
    const { event, ref } = await syncedEvent(4);
    const release = holdEvent(event.id, (tx) => tx.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } }));
    const pid = await release.ready;

    const valued = valuationService().value(ref.sportEventId);
    const jobWaited = await waitedFor(pid, valued);
    await release.release();

    expect(jobWaited).toBe(true);
    await expect(valued).resolves.toEqual({ outcome: 'SKIPPED', reason: 'LOCKED' });
    expect(await valuationsOf(event.id)).toEqual([]);
  });

  it('makes the root admin\'s real release wait while the valuation job holds the event, and a valuation after it answers LOCKED with the released tiers kept', async () => {
    const { event, ref } = await syncedEvent(4);
    await valuationService().value(ref.sportEventId);
    const setupId = await readyToRelease(event);
    try {
      const services = integrationSportEventServices();
      expect((await services.sportEvents.releaseBlockersOf(event.id)).failed).toEqual([]);
      const releasedSet = await valuationsOf(event.id);

      // The job holds the event as `valueSyncedField` takes it first; the release is the status owner's real move.
      const job = holdSportEventLock(getPrisma(), event.id);
      const released = await waitsBehind(getPrisma(), job, () => asRootAdminRequest(() => asWriteRoute(() => services.sportEvents.releaseEvent(event.id))));

      expect(released).toMatchObject({ sportEventId: event.id });
      expect(await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ status: SportEventStatus.SCHEDULED });
      await expect(valuationService().value(ref.sportEventId)).resolves.toEqual({ outcome: 'SKIPPED', reason: 'LOCKED' });
      expect(await valuationsOf(event.id)).toEqual(releasedSet);
    } finally {
      await getPrisma().contestConfigTemplate.delete({ where: { id: setupId } });
    }
  });
});
