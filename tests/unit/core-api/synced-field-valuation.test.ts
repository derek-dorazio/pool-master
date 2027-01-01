import type { SportEventRow } from '@poolmaster/shared/db';
import { overrideDepsOf } from '../../support/tier-overrides';
import { AdminOverrideFact, AdminOverrideKind, SportEventStatus, TierSpread, PricingProfile, ProviderCode } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { calledVia, viaAdmin, viaJobHandler } from '../../support/in-memory-background-jobs';

import { SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { SyncedFieldValuationService, type FieldValuationOutcome } from '../../../packages/core-api/src/modules/events/synced-field-valuation';
import { IN_MEMORY_PLATFORM_TIER_PROFILE_ID, InMemorySportEvents, UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import { pricingProfileDefinitions, STANDARD_PRICING } from '../../support/budget-pricing';
import { expectDefined } from '../../support/expect-defined';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// Tiers and prices made from the feed after each field sync (#1822), in the VALUE_SYNCED_FIELD job
// (#3061), against an in-memory store:
// what a draft gets, what a released event and an admin's hand edits keep, and what the run reports.

const SYNCED = { providerCode: ProviderCode.BALLDONTLIE, externalId: 'game-week-12' };
/** The Provider row (`providers.id`) the sync read, as the job's finding is raised under it (#3406). */
const PROVIDER_ROW_ID = '0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40';
/** A root admin's hand edit on this synced event, with the note it asks for (#3287). */
const ADMIN = { userId: 'admin-1', note: 'The league published its seeding.' };

const PROVIDER_ROW = { id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE };

function tierDefinitions(count: number) {
  return Array.from({ length: count }, (_, index) => ({ tierKey: `tier-${index + 1}`, tierNumber: index + 1 }));
}

/** A synced draft of `fieldSize` with `tierCount` tiers, in a league naming the default pricing profile or `pricingProfile`. */
async function setup(options: { status?: SportEventStatus; fieldSize?: number; tierCount?: number; pricingProfile?: PricingProfile } = {}) {
  const store = new InMemorySportEvents();
  const league = options.pricingProfile && Object.assign(store.addSportLeague('sport-1', 'Own Pricing League'), { pricingProfile: options.pricingProfile });
  // Its one slot starts in a month: a draft with a slot left to start is valued (#3278).
  const event = store.addSlottedEvent({ status: options.status ?? SportEventStatus.DRAFT, startDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), providerRef: SYNCED, ...(league && { sportLeagueId: league.id }) });
  await store.addTiers(event.id, tierDefinitions(options.tierCount ?? 2));
  for (let index = 1; index <= (options.fieldSize ?? 4); index++) {
    // p-01 has the shortest odds.
    store.addToField(event.id, `p-${String(index).padStart(2, '0')}`, { oddsToWin: index * 5 });
  }
  const deps = overrideDepsOf(store);
  const tiers = new SportEventTierService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    ...deps.wiring,
    now: () => new Date(),
    sportEvents: store.sportEventRepo(),
    tiers: store.tierRepo(), setSlots: store.setSlots(),
    valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS,
    field: store.fieldRepo(), eventGames: store.eventGames(),
    participants: store.participantRepo(),
    platformTierProfiles: store.platformTierProfileRepo(),
    sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions,
    ratings: store.ratingRepo(),
  });
  const findings = { checkEvent: jest.fn(async (_check: unknown) => undefined) };
  const valuation = calledVia(new SyncedFieldValuationService({ sportEvents: store.sportEventRepo(), tiers, findings }), viaJobHandler);
  return { store, event, tiers, valuation, league, findings, overrides: deps.wiring.overrides };
}

function tierOf(store: InMemorySportEvents, participantId: string) {
  const entry = store.field.find((row) => row.participantId === participantId);
  const row = store.valuationRows.find((candidate) => candidate.sportEventParticipantId === entry?.id);
  return store.tierRows.find((tier) => tier.id === row?.sportEventSlotTierId)?.tierKey ?? null;
}

describe('SyncedFieldValuationService — a field sync makes tiers and prices on a draft', () => {
  it('tiers a synced draft field by odds over the event\'s own tiers and prices it with its sport league\'s pricing profile (Standard)', async () => {
    const { store, event, valuation } = await setup();

    const outcome = await valuation.value(event.id);

    expect(outcome).toEqual({
      outcome: 'VALUED',
      sportEventId: event.id,
      tiers: { result: 'MADE', basis: 'ODDS', tierCount: 2, heldByHand: 0 },
      prices: { result: 'MADE', basis: 'ODDS', pricedCount: 4, pricingProfile: PricingProfile.STANDARD, heldByHand: 0 },
    });
    expect(['p-01', 'p-02', 'p-03', 'p-04'].map((id) => tierOf(store, id))).toEqual(['tier-1', 'tier-1', 'tier-2', 'tier-2']);
    expect(store.valuationRows.every((row) => row.tierAssignedSource === 'AUTO_ODDS' && row.priceAssignedSource === 'AUTO_ODDS')).toBe(true);
    const prices = store.valuationRows.map((row) => row.price as number);
    expect(prices).toEqual([...prices].sort((left, right) => right - left));
    expect(store.tierSetSlotOf(event.id).salaryCap).toBe(STANDARD_PRICING.budget);
  });

  it('re-makes the tiers when a later sync moves the odds, so the new favourite leads tier 1', async () => {
    const { store, event, valuation } = await setup();
    await valuation.value(event.id);

    const longest = store.field.find((row) => row.participantId === 'p-04');
    Object.assign(longest as object, { oddsToWin: 1 });
    await valuation.value(event.id);

    expect(tierOf(store, 'p-04')).toBe('tier-1');
    expect(tierOf(store, 'p-02')).toBe('tier-2');
  });

  it('writes nothing on a sync of an unchanged field, and reports the tiers and prices as unchanged', async () => {
    const { store, event, valuation } = await setup();
    await valuation.value(event.id);
    const valuations = store.valuationRepo();
    const assignTiers = jest.spyOn(valuations, 'assignSlotTiers');
    const assignEventPrices = jest.spyOn(valuations, 'assignSlotPrices');
    const watched = new SportEventTierService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    ...overrideDepsOf(store).wiring,
      now: () => new Date(),
      sportEvents: store.sportEventRepo(),
      tiers: store.tierRepo(), setSlots: store.setSlots(),
      valuations, seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS,
      field: store.fieldRepo(), eventGames: store.eventGames(),
      participants: store.participantRepo(),
      platformTierProfiles: store.platformTierProfileRepo(),
      sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions,
      ratings: store.ratingRepo(),
    });

    const outcome = await watched.valueSyncedField(event.id);

    expect(outcome).toMatchObject({ tiers: { result: 'UNCHANGED', tierCount: 2 }, prices: { result: 'UNCHANGED', pricedCount: 4 } });
    expect(assignTiers).not.toHaveBeenCalled();
    expect(assignEventPrices).not.toHaveBeenCalled();
  });

  it('prices a field by the pricing profile its own sport league names: by seed, though every participant has odds, in a league that names the profile reading seeds first', async () => {
    const { store, event, valuation } = await setup({ pricingProfile: PricingProfile.STANDARD_BY_SEED });
    // The longest odds hold the best seed.
    store.field.forEach((row, index) => Object.assign(row, { seedNumber: store.field.length - index }));

    const outcome = await valuation.value(event.id);

    expect(outcome).toMatchObject({ prices: { result: 'MADE', basis: 'SEED', pricingProfile: PricingProfile.STANDARD_BY_SEED } });
    expect(store.tierSetSlotOf(event.id).salaryCap).toBe(STANDARD_PRICING.budget);
    const priceOf = (participantId: string) => store.valuationRows.find((row) => row.sportEventParticipantId === store.field.find((each) => each.participantId === participantId)?.id)?.price;
    expect([priceOf('p-04'), priceOf('p-01')]).toEqual([12_000, 6_000]);
  });

  it('re-tiers a field whose recorded spread is not the one placement uses, so the layout records how the field was really filled', async () => {
    const { store, event, valuation } = await setup();
    await valuation.value(event.id);
    const slotId = store.tierSetSlotOf(event.id).id;
    const recorded = expectDefined(store.slotTierSettings.get(slotId), 'the first sync recorded the layout');
    store.slotTierSettings.set(slotId, { ...recorded, spread: TierSpread.FIXED_SIZE });

    const outcome = await valuation.value(event.id);

    expect(outcome).toMatchObject({ tiers: { result: 'MADE' } });
    expect(store.tierSetSlotOf(event.id).tierLayout).toMatchObject({ tierSize: null, spread: TierSpread.EVEN });
  });

  it('records on the event the tier layout it was tiered with, naming the league\'s tier profile by id', async () => {
    const { store, event, valuation } = await setup();

    await valuation.value(event.id);

    expect(store.tierSetSlotOf(event.id).tierLayout).toEqual({
      platformTierProfileId: IN_MEMORY_PLATFORM_TIER_PROFILE_ID, type: 'EQUAL_GROUPS', tierCount: 6, tierSize: null, spread: 'EVEN', lastTier: 'ALL_REMAINING', lastTierMax: null,
    });
  });

  it('prices a draft again on its next sync once its sport league names another pricing profile, and leaves the prices alone on the sync after that', async () => {
    const { store, event, valuation, league } = await setup({ pricingProfile: PricingProfile.STANDARD });
    store.field.forEach((row, index) => Object.assign(row, { seedNumber: store.field.length - index }));
    await valuation.value(event.id);
    const byOdds = store.valuationRows.map((row) => row.price);
    Object.assign(expectDefined(league || undefined), { pricingProfile: PricingProfile.STANDARD_BY_SEED });

    const outcome = await valuation.value(event.id);

    expect(outcome).toMatchObject({ prices: { result: 'MADE', basis: 'SEED', pricedCount: 4 } });
    expect(store.valuationRows.map((row) => row.price)).toEqual([...byOdds].reverse());
    await expect(valuation.value(event.id)).resolves.toMatchObject({ prices: { result: 'UNCHANGED' } });
  });
});

describe('SyncedFieldValuationService — what a field sync leaves alone', () => {
  it('leaves a released event\'s tiers and prices untouched, since release locks them (#431)', async () => {
    const { store, event, valuation } = await setup({ status: SportEventStatus.SCHEDULED });

    const outcome = await valuation.value(event.id);

    expect(outcome).toEqual({ outcome: 'SKIPPED', reason: 'LOCKED' });
    expect(store.valuationRows).toEqual([]);
  });

  it('keeps a tier an admin placed by hand while tiering the rest of the field around it, and counts it held, never as a warning (#3287)', async () => {
    const { store, event, tiers, valuation } = await setup();
    await valuation.value(event.id);
    const longest = expectDefined(store.field.find((row) => row.participantId === 'p-04'));
    await calledVia(tiers, viaAdmin()).replaceTierAssignments({ sportEventId: event.id, admin: ADMIN, assignments: [{ sportEventParticipantId: longest.id, tierKey: 'tier-1', tierOrderIndex: 1 }] });
    Object.assign(store.field.find((row) => row.participantId === 'p-03') as object, { oddsToWin: 1 });

    const outcome = await valuation.value(event.id);

    expect(outcome).toMatchObject({ tiers: { result: 'MADE', heldByHand: 1 }, prices: { result: 'MADE', heldByHand: 0 } });
    expect(tierOf(store, 'p-04')).toBe('tier-1');
    expect(tierOf(store, 'p-03')).toBe('tier-1');
  });

  it('keeps a price an admin set by hand while pricing the rest of the field, and counts it held (#3287)', async () => {
    const { store, event, valuation, overrides } = await setup();
    await valuation.value(event.id);
    const favourite = expectDefined(store.field.find((row) => row.participantId === 'p-01'));
    const row = expectDefined(store.valuationRows.find((each) => each.sportEventParticipantId === favourite.id));
    // The grid save's hand price: the value on the row and the override holding it.
    row.price = 777;
    await overrides.open({ subject: { fact: AdminOverrideFact.SLOT_VALUATION_PRICE, subjectId: row.id }, kind: AdminOverrideKind.CORRECTION, enteredByUserId: ADMIN.userId, enteredAt: new Date(), note: ADMIN.note });

    const outcome = await valuation.value(event.id);

    expect(outcome).toMatchObject({ prices: { heldByHand: 1 } });
    expect(store.valuationRows.find((each) => each.sportEventParticipantId === favourite.id)?.price).toBe(777);
  });

  it('counts the rows held by hand on the run, and places and prices a participant the field gains after a hand edit with the rest', async () => {
    const { store, event, tiers, valuation } = await setup();
    await valuation.value(event.id);
    const favourite = expectDefined(store.field.find((row) => row.participantId === 'p-01'));
    await calledVia(tiers, viaAdmin()).replaceTierAssignments({ sportEventId: event.id, admin: ADMIN, assignments: [{ sportEventParticipantId: favourite.id, tierKey: 'tier-2', tierOrderIndex: 1 }] });
    store.addToField(event.id, 'p-late', { oddsToWin: 2 });

    const answer = await valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW });

    expect(answer).toMatchObject({ result: { stats: { tiersHeldByHand: 1 }, warnings: [] } });
    expect(tierOf(store, 'p-late')).not.toBeNull();
    expect(tierOf(store, 'p-01')).toBe('tier-2');
  });

  it('re-makes tiers an admin made with the auto-assign button, since a button press is not a hand edit', async () => {
    const { store, event, tiers, valuation } = await setup();
    await tiers.autoAssignTiers({ sportEventId: event.id, tierSize: 3 });

    const outcome = await valuation.value(event.id);

    expect(outcome).toMatchObject({ tiers: { result: 'MADE' } });
    expect(tierOf(store, 'p-03')).toBe('tier-2');
  });

  it('skips an event with no active field and an event that no longer exists', async () => {
    const { store, event, valuation } = await setup({ fieldSize: 0 });

    expect(await valuation.value(event.id)).toEqual({ outcome: 'SKIPPED', reason: 'NO_FIELD' });
    expect(await valuation.value('an-event-not-in-the-store')).toEqual({ outcome: 'SKIPPED', reason: 'NO_EVENT' });
    expect(store.valuationRows).toEqual([]);
  });

  it('skips a field with no odds, seeds or ranks, making no tiers or prices, since a name orders nothing', async () => {
    const { store, event, valuation } = await setup({ fieldSize: 0 });
    for (const id of ['p-01', 'p-02']) store.addToField(event.id, id);

    expect(await valuation.value(event.id)).toEqual({ outcome: 'SKIPPED', reason: 'NO_ORDER' });
    expect(store.valuationRows).toEqual([]);
  });

  it('prices but does not tier an event that has no tiers', async () => {
    const { event, valuation } = await setup({ tierCount: 0 });

    expect(await valuation.value(event.id)).toMatchObject({ tiers: { result: 'NO_TIERS' }, prices: { result: 'MADE' } });
  });

  it('throws when the event\'s league names no profiles, a broken reference, writing no tier or price, so the job runner tries the job again rather than reporting it done', async () => {
    const { store, event, valuation } = await setup();
    Object.assign(event, { sportLeagueId: 'no-such-league' });

    await expect(valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW })).rejects.toThrow('no-such-league');
    expect(store.valuationRows).toEqual([]);
  });
});

describe('SyncedFieldValuationService.run — the VALUE_SYNCED_FIELD job', () => {
  it('reports the tiers and prices it made, with the run\'s stats, as the job\'s result', async () => {
    const { event, valuation } = await setup();

    await expect(valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW })).resolves.toEqual({
      changedCount: 2 + 4,
      result: { stats: { tiersMadeFromODDS: 2, pricesMadeFromODDS: 4 }, warnings: [] },
    });
  });

  it('leaves no Activity row for a run that changed nothing and has nothing to report, as most repeat syncs are', async () => {
    const { event, valuation } = await setup();
    await valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW });

    await expect(valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW })).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });

  it('raises a FIELD_HAS_NO_ORDER finding on the event when no source its league\'s profiles list orders the field, and keeps the run with its warning', async () => {
    const { store, event, valuation, findings } = await setup();
    for (const row of store.field) Object.assign(row, { oddsToWin: null });

    await expect(valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW })).resolves.toMatchObject({ changedCount: 0, result: { warnings: [expect.objectContaining({ code: 'TIERS_AND_PRICES_NOT_MADE' })] } });
    expect(findings.checkEvent).toHaveBeenCalledWith({
      kind: 'FIELD_HAS_NO_ORDER', sportLeagueId: event.sportLeagueId, sportEventId: event.id, provider: PROVIDER_ROW, found: true,
    });
  });

  it('resolves the event\'s FIELD_HAS_NO_ORDER finding once a valuation orders the field', async () => {
    const { event, valuation, findings } = await setup();

    await valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW });

    expect(findings.checkEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: 'FIELD_HAS_NO_ORDER', found: false }));
  });

  it('values no draft whose every slot has started, before any later slot, and resolves its FIELD_HAS_NO_ORDER finding, since no contest can be made on it (#3278)', async () => {
    const { store, event, valuation, findings } = await setup();
    for (const row of store.field) Object.assign(row, { oddsToWin: null });
    Object.assign(store.eventSlotOf(event.id), { startsAt: new Date(Date.now() - 60_000) });

    expect(await valuation.value(event.id)).toEqual({ outcome: 'SKIPPED', reason: 'NOTHING_LEFT_TO_START' });
    await expect(valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW })).resolves.toBe(DISCARD_BACKGROUND_JOB);
    expect(findings.checkEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: 'FIELD_HAS_NO_ORDER', found: false }));
    expect(store.valuationRows).toEqual([]);
  });

  it('leaves the FIELD_HAS_NO_ORDER finding alone when the event is locked or gone, since neither says whether the field has an order', async () => {
    const { event, valuation, findings } = await setup({ status: SportEventStatus.SCHEDULED });

    await valuation.run({ sportEventId: event.id, provider: PROVIDER_ROW });
    await valuation.run({ sportEventId: 'an-event-not-in-the-store', provider: PROVIDER_ROW });

    expect(findings.checkEvent).not.toHaveBeenCalled();
  });
});

describe('SyncedFieldValuationService.run — what the job\'s result shows of each valuation', () => {
  /** The job over a valuation that answers `outcome` for event `e`. */
  function runOf(outcome: FieldValuationOutcome) {
    const service = calledVia(new SyncedFieldValuationService({
      sportEvents: { findRowById: async (id: string) => (id === 'e' ? { id, sportLeagueId: 'league' } as SportEventRow : null) },
      tiers: { valueSyncedField: async () => outcome },
      findings: { checkEvent: async () => undefined },
    }), viaJobHandler);
    return service.run({ sportEventId: 'e', provider: PROVIDER_ROW });
  }

  it('reports tiers made from odds as the tier count and prices made as the count priced, each keyed by its basis code and never by its display label', async () => {
    await expect(runOf({
      outcome: 'VALUED',
      sportEventId: 'e',
      tiers: { result: 'MADE', basis: 'ODDS', tierCount: 6, heldByHand: 0 },
      prices: { result: 'MADE', basis: 'RANKING', pricedCount: 64, pricingProfile: PricingProfile.STANDARD, heldByHand: 0 },
    })).resolves.toEqual({ changedCount: 70, result: { stats: { tiersMadeFromODDS: 6, pricesMadeFromRANKING: 64 }, warnings: [] } });
  });

  it('reports the unchanged side beside the side it made, and the rows held by hand on each', async () => {
    await expect(runOf({ outcome: 'VALUED', sportEventId: 'e', tiers: { result: 'UNCHANGED', basis: 'SEED', tierCount: 4, heldByHand: 0 }, prices: { result: 'MADE', basis: 'SEED', pricedCount: 9, pricingProfile: PricingProfile.STANDARD, heldByHand: 0 } }))
      .resolves.toEqual({ changedCount: 9, result: { stats: { tiersUnchanged: 4, pricesMadeFromSEED: 9 }, warnings: [] } });
    await expect(runOf({ outcome: 'VALUED', sportEventId: 'e', tiers: { result: 'MADE', basis: 'RANKING', tierCount: 3, heldByHand: 2 }, prices: { result: 'UNCHANGED', basis: 'RANKING', pricedCount: 9, pricingProfile: PricingProfile.STANDARD, heldByHand: 1 } }))
      .resolves.toEqual({ changedCount: 3, result: { stats: { tiersMadeFromRANKING: 3, tiersHeldByHand: 2, pricesUnchanged: 9, pricesHeldByHand: 1 }, warnings: [] } });
  });

  it.each([
    [{ outcome: 'VALUED' as const, sportEventId: 'e', tiers: { result: 'UNCHANGED' as const, basis: 'SEED' as const, tierCount: 4, heldByHand: 0 }, prices: { result: 'UNCHANGED' as const, basis: 'RANKING' as const, pricedCount: 9, pricingProfile: PricingProfile.STANDARD, heldByHand: 0 } }],
    [{ outcome: 'SKIPPED' as const, reason: 'LOCKED' as const }],
    [{ outcome: 'SKIPPED' as const, reason: 'NO_EVENT' as const }],
  ])('leaves no Activity row for %j, which changed nothing and warns of nothing', async (outcome) => {
    await expect(runOf(outcome)).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });

  it('reports a field with no order as a warning that no tiers or prices were made', async () => {
    await expect(runOf({ outcome: 'SKIPPED', reason: 'NO_ORDER' })).resolves.toEqual({
      changedCount: 0,
      result: { stats: {}, warnings: [{ code: 'TIERS_AND_PRICES_NOT_MADE', message: 'Tiers and prices were not made from the field: no participant has a value for any source its league\'s profiles list to put it in order.' }] },
    });
  });

  it('reports an event with no tiers as a warning on the run', async () => {
    await expect(runOf({
      outcome: 'VALUED', sportEventId: 'e', tiers: { result: 'NO_TIERS' }, prices: { result: 'MADE', basis: 'SEED', pricedCount: 3, pricingProfile: PricingProfile.STANDARD, heldByHand: 0 },
    })).resolves.toMatchObject({ result: { warnings: [expect.objectContaining({ code: 'EVENT_HAS_NO_TIERS' })] } });
  });
});
