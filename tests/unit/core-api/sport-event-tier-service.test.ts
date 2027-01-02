import { budgetRosterSizes, ContestType, FieldOrderBasis, MatchStatus, PlatformTierProfileLastTier, PricingProfile, SlotKind, Sport, SportEventStatus, SportEventParticipantStatus, TemplateCoverageMode, TierSetKind, type SlotOwnGroups, type SlotTiers, type SportEventParticipant } from '@poolmaster/shared/domain';
import type { ContestSetAsk } from '../../../packages/core-api/src/modules/events/event-set-slot-reader';
import { pickSheetTierGroups, seasonPoolValues, SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { IN_MEMORY_PLATFORM_TIER_PROFILE_ID, InMemorySportEvents, UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import { pricingProfileDefinitions, samePriceForEverySize, STANDARD_PRICING } from '../../support/budget-pricing';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';
import { overrideDepsOf } from '../../support/tier-overrides';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import type { SportEventParticipantRepository } from '@poolmaster/shared/db';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

// Tier and valuation rules against an in-memory store: defaults, the fill order of
// auto-assignment, hand placements held as admin overrides (#3287), the drag-and-drop save's
// checks, and pricing. The replacement's transactional mechanics are the adapter's, tested in
// sport-event-repositories.integration.

const TWO_TIERS = [
  { tierKey: 'tier-1', tierNumber: 1 },
  { tierKey: 'tier-2', tierNumber: 2 },
];

function tierDefinitions(count: number) {
  return Array.from({ length: count }, (_, index) => ({ tierKey: `tier-${index + 1}`, tierNumber: index + 1 }));
}

/** A slot's own groups of `tierSize`, the last tier taking everyone left. */
function groupsOf(tierSize: number): SlotOwnGroups {
  return { tierSize, lastTier: PlatformTierProfileLastTier.ALL_REMAINING };
}

/** The three values a root admin gives a slot's tiers, the last taking everyone left. */
function slotTiers(tierCount: number, tierSize: number): SlotTiers {
  return { tierCount, ...groupsOf(tierSize) };
}

/** `count` active participants, p-01 the shortest odds. */
function addFieldByOdds(store: InMemorySportEvents, sportEventId: string, count: number) {
  for (let index = 1; index <= count; index++) {
    store.addToField(sportEventId, `p-${String(index).padStart(2, '0')}`, { oddsToWin: index });
  }
}

/** The admin whose hand placements a test records, with the note a non-test event asks for (#3287). */
const ADMIN = { userId: 'admin-1', note: 'The league published its seeding.' };

/** The team set a contest covering these events' own tier-set slots picks from. */
function contestSetOf(store: InMemorySportEvents, ...sportEventIds: string[]) {
  return { coveredSlotDefinitionIds: sportEventIds.map((sportEventId) => store.tierSetSlotOf(sportEventId).slotDefinitionId), setKind: TierSetKind.FIELD };
}

/** The tiers a write left on the event's own tier-set slot, or on the slot named, with who is placed in each. */
async function tiersNow(service: SportEventTierService, store: InMemorySportEvents, sportEventId: string, seasonSlotId = store.tierSetSlotOf(sportEventId).seasonSlotId) {
  const slot = expectDefined(store.tierSlotsOf(sportEventId).find((each) => each.seasonSlotId === seasonSlotId), seasonSlotId);
  const byEvent = await service.getEffectiveTiersForSportEvents([sportEventId], { coveredSlotDefinitionIds: [slot.slotDefinitionId], setKind: TierSetKind.FIELD });
  return expectDefined(byEvent.get(sportEventId), sportEventId);
}

/** Every valued row's tier and its price for contests of `rosterSize` picks, on the event's own tier-set slot. */
async function valuationsNow(service: SportEventTierService, store: InMemorySportEvents, sportEventId: string, rosterSize = 3) {
  return (await service.previewPickSet(sportEventId, await store.fieldRepo().findBySportEvent(sportEventId), rosterSize)).valuations;
}

function setup(status: SportEventStatus = SportEventStatus.DRAFT) {
  const store = new InMemorySportEvents();
  // Tiers and prices are set while the event is a draft; release locks them (#431).
  const event = store.addSlottedEvent({ status });
  const deps = overrideDepsOf(store);
  const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
    now: () => new Date(),
    sportEvents: store.sportEventRepo(),
    tiers: store.tierRepo(), setSlots: store.setSlots(),
    valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS,
    field: store.fieldRepo(), eventGames: store.eventGames(),
    participants: store.participantRepo(),
    platformTierProfiles: store.platformTierProfileRepo(),
    sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions,
    ratings: store.ratingRepo(),
    ...deps.wiring,
  });
  return { store, event, service, overrides: deps.wiring.overrides, resolvedOfClosed: deps.resolvedOfClosed, raisedFlags: deps.raisedFlags };
}

describe('SportEventTierService — tiers', () => {
  it('creates each new event\'s default tiers, as many as its sport league\'s tier profile names, and answers them as written', async () => {
    const { store, event, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount: 4, tierSize: 3 });
    const playoff = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.FOOTBALL, sportLeagueId: league.id });

    const golf = await service.createDefaultTiers({ id: event.sportLeagueId, platformTierProfileId: IN_MEMORY_PLATFORM_TIER_PROFILE_ID }, [event.id]);
    const written = await service.createDefaultTiers(league, [playoff.id]);

    expect(golf.get(event.id)?.tiers.map((tier) => tier.tierKey)).toEqual(['tier-1', 'tier-2', 'tier-3', 'tier-4', 'tier-5', 'tier-6']);
    expect(written.get(playoff.id)?.tiers.map((tier) => tier.tierNumber)).toEqual([1, 2, 3, 4]);
    expect((await service.listTiers(playoff.id, { seasonSlotId: store.tierSetSlotOf(playoff.id).seasonSlotId })).map((tier) => tier.tierNumber)).toEqual([1, 2, 3, 4]);
    expect(store.tierRows).toHaveLength(10);
  });

  it('refuses default tiers on a tier profile that is gone with 404 PLATFORM_TIER_PROFILE_NOT_FOUND, writing none', async () => {
    const { store, service } = setup();

    await expect(service.createDefaultTiers({ id: 'sport-league-x', platformTierProfileId: 'tier-profile-gone' }, ['event-x'])).rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_NOT_FOUND' });
    expect(store.tierRows).toEqual([]);
  });

  it('starts an event with its league\'s equal-groups profile of six tiers of two and places a 12-team field two to a tier', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount: 6, tierSize: 2 });
    const playoff = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.FOOTBALL, sportLeagueId: league.id });

    await service.createDefaultTiers(league, [playoff.id]);
    addFieldByOdds(store, playoff.id, 12);
    await service.autoAssignTiers({ sportEventId: playoff.id });
    const groups = await tiersNow(service, store, playoff.id);

    expect(groups.map((group) => group.participants.length)).toEqual([2, 2, 2, 2, 2, 2]);
  });

  it('places a 14-team, two-conference playoff field by seed range on a ranges profile: seeds 1 and 2 in tier 1, seeds 3 and 4 in tier 2, the rest in tier 3, whatever their odds, recording no spread', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithRangesTierProfile(
      [{ tierNumber: 1, fromValue: 1, toValue: 2 }, { tierNumber: 2, fromValue: 3, toValue: 4 }, { tierNumber: 3, fromValue: 5, toValue: null }],
      [FieldOrderBasis.SEED, FieldOrderBasis.ODDS, FieldOrderBasis.RANKING],
    );
    const playoff = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.FOOTBALL, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [playoff.id]);
    for (const conference of ['afc', 'nfc']) {
      for (let seed = 1; seed <= 7; seed++) {
        // The odds run against the seeds, so an order by odds would put the 7 seeds first.
        store.addToField(playoff.id, `${conference}-${seed}`, { seedNumber: seed, oddsToWin: 100 - seed });
      }
    }

    await service.autoAssignTiers({ sportEventId: playoff.id });
    const groups = await tiersNow(service, store, playoff.id);

    expect(groups.map((group) => group.participants.map((placement) => placement.participantId).sort())).toEqual([
      ['afc-1', 'afc-2', 'nfc-1', 'nfc-2'],
      ['afc-3', 'afc-4', 'nfc-3', 'nfc-4'],
      ['afc-5', 'afc-6', 'afc-7', 'nfc-5', 'nfc-6', 'nfc-7'],
    ]);
    expect(store.valuationRows.every((valuation) => valuation.tierAssignedSource === 'AUTO_SEED')).toBe(true);
    expect(store.tierSetSlotOf(playoff.id).tierLayout).toMatchObject({ type: 'RANGES' });
    // Each tier holds its range, so no spread applies and none is recorded (#1867).
    expect(store.slotTierSettings.get(store.tierSetSlotOf(playoff.id).id)?.spread).toBeNull();
  });

  it('refuses with 409 SPORT_EVENT_TIERS_BY_RANGES to give a slot tiers of its own in a league whose tier profile is ranges, changing no tier and placing no one', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithRangesTierProfile([{ tierNumber: 1, fromValue: 1, toValue: 2 }, { tierNumber: 2, fromValue: 3, toValue: null }], [FieldOrderBasis.SEED]);
    const playoff = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.FOOTBALL, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [playoff.id]);
    store.addToField(playoff.id, 'p-1', { seedNumber: 1 });

    await expect(service.replaceTiers({ sportEventId: playoff.id, admin: ADMIN, tiers: slotTiers(3, 3) })).rejects.toMatchObject({ code: 'SPORT_EVENT_TIERS_BY_RANGES' });
    expect(store.tierRows.map((tier) => tier.tierKey)).toEqual(['tier-1', 'tier-2']);
    expect(store.valuationRows.filter((valuation) => valuation.tierAssignedSource !== null)).toEqual([]);
  });

  it('keeps golf\'s six tiers of ten as they were: 72 golfers by odds are 10 in each of the first five tiers and 22 in the last', async () => {
    const { store, event, service } = setup();
    await service.createDefaultTiers({ id: event.sportLeagueId, platformTierProfileId: IN_MEMORY_PLATFORM_TIER_PROFILE_ID }, [event.id]);
    addFieldByOdds(store, event.id, 72);

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => group.participants.length)).toEqual([10, 10, 10, 10, 10, 22]);
    expect(groups[0]?.participants.map((placement) => placement.participantId)).toEqual(['p-01', 'p-02', 'p-03', 'p-04', 'p-05', 'p-06', 'p-07', 'p-08', 'p-09', 'p-10']);
  });

  it('places the field in the new tiers at once when no tier was placed by hand, keeping the tiers it has and adding one at the end', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    addFieldByOdds(store, event.id, 6);
    await service.autoAssignTiers({ sportEventId: event.id });

    await service.replaceTiers({ sportEventId: event.id, admin: ADMIN, tiers: slotTiers(3, 2) });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => [group.tierKey, group.participants.map((placement) => placement.participantId)])).toEqual([
      ['tier-1', ['p-01', 'p-02']],
      ['tier-2', ['p-03', 'p-04']],
      ['tier-3', ['p-05', 'p-06']],
    ]);
    expect(store.valuationRows.every((valuation) => valuation.tierAssignedSource === 'AUTO_ODDS')).toBe(true);
  });

  it('keeps a hand placement in a tier the new list keeps, placing the rest of the field around it (#3287)', async () => {
    const { store, event, service, overrides } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    addFieldByOdds(store, event.id, 4);
    await service.autoAssignTiers({ sportEventId: event.id });
    const shortest = expectDefined(store.field.find((row) => row.participantId === 'p-01'), 'p-01');
    await service.replaceTierAssignments({ sportEventId: event.id, admin: ADMIN, assignments: [{ sportEventParticipantId: shortest.id, tierKey: 'tier-2', tierOrderIndex: 9 }] });

    await service.replaceTiers({ sportEventId: event.id, admin: ADMIN, tiers: slotTiers(2, 2) });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.find((group) => group.tierKey === 'tier-2')?.participants.map((placement) => placement.participantId)).toContain('p-01');
    expect(groups.find((group) => group.tierKey === 'tier-1')?.participants.map((placement) => placement.participantId)).not.toContain('p-01');
    expect(overrides.rows.map((row) => row.fact)).toEqual(['SLOT_VALUATION_TIER']);
  });

  it('keeps a hand-placed tier through Tier the field, which places every other row again, and prices the row from the new order like the rest (#3287, #4428)', async () => {
    const { store, event, service, overrides } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    addFieldByOdds(store, event.id, 4);
    await service.autoAssignTiers({ sportEventId: event.id });
    await service.autoAssignPrices({ sportEventId: event.id });
    const favourite = expectDefined(store.field.find((row) => row.participantId === 'p-01'), 'p-01');
    await service.replaceTierAssignments({ sportEventId: event.id, admin: ADMIN, assignments: [{ sportEventParticipantId: favourite.id, tierKey: 'tier-2', tierOrderIndex: 9 }] });
    for (const row of store.field) Object.assign(row, { oddsToWin: 10 - Number(row.participantId.slice(2)) });

    await service.autoAssignTiers({ sportEventId: event.id });
    await service.autoAssignPrices({ sportEventId: event.id });

    const rowIdOf = (participantId: string) => expectDefined(store.field.find((each) => each.participantId === participantId)).id;
    const tierKeyOf = (participantId: string) => store.tierRows.find((tier) => tier.id === store.valuationRows.find((row) => row.sportEventParticipantId === rowIdOf(participantId))?.sportEventSlotTierId)?.tierKey;
    expect(tierKeyOf('p-01')).toBe('tier-2');
    // The odds turned round: every other row is valued again by them.
    expect(tierKeyOf('p-03')).toBe('tier-1');
    expect(['p-04', 'p-03', 'p-02', 'p-01'].map((id) => store.priceOf(rowIdOf(id)))).toEqual([24_100, 15_700, 11_400, 9_200]);
    expect(overrides.rows.map((row) => row.fact)).toEqual(['SLOT_VALUATION_TIER']);
  });

  it('calculates one row\'s tier again when its hand tier\'s override is removed, leaving every other row and every price as it is (#3287)', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    addFieldByOdds(store, event.id, 4);
    await service.autoAssignTiers({ sportEventId: event.id });
    await service.autoAssignPrices({ sportEventId: event.id });
    const calculated = store.valuationRows.map((row) => ({ ...row }));
    const prices = [...store.priceRows];
    const favourite = expectDefined(store.field.find((row) => row.participantId === 'p-01'), 'p-01');
    const row = expectDefined(store.valuationRows.find((each) => each.sportEventParticipantId === favourite.id));
    const tier2 = expectDefined(store.tierRows.find((tier) => tier.tierKey === 'tier-2'));
    Object.assign(row, { sportEventSlotTierId: tier2.id, tierOrderIndex: 9 });
    const where = { sportEventId: event.id, sportEventParticipantId: favourite.id, seasonSlotId: row.sportEventSlotId, valuationId: row.id };

    await service.recalculateTier(where, new Date());

    expect(store.valuationRows.map(({ sportEventParticipantId, sportEventSlotTierId }) => [sportEventParticipantId, sportEventSlotTierId]))
      .toEqual(calculated.map(({ sportEventParticipantId, sportEventSlotTierId }) => [sportEventParticipantId, sportEventSlotTierId]));
    expect(store.priceRows).toEqual(prices);
  });

  it('writes a held tier back by hand with the row last in it, refusing a tier key the slot lacks with 422 UNKNOWN_TIER_KEY (#3287)', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS, groupsOf(1));
    addFieldByOdds(store, event.id, 3);
    await service.autoAssignTiers({ sportEventId: event.id });
    const favourite = expectDefined(store.field.find((row) => row.participantId === 'p-01'), 'p-01');
    const row = expectDefined(store.valuationRows.find((each) => each.sportEventParticipantId === favourite.id));
    const where = { sportEventId: event.id, sportEventParticipantId: favourite.id, seasonSlotId: row.sportEventSlotId, valuationId: row.id };
    const tier2 = expectDefined(store.tierRows.find((tier) => tier.tierKey === 'tier-2'));
    const lastInTier2 = Math.max(...store.valuationRows.filter((each) => each.sportEventSlotTierId === tier2.id).map((each) => each.tierOrderIndex ?? 0));

    await service.writeTierByHand(where, 'tier-2');

    expect(expectDefined(store.valuationRows.find((each) => each.id === row.id))).toMatchObject({ sportEventSlotTierId: tier2.id, tierOrderIndex: lastInTier2 + 1 });
    await expect(service.writeTierByHand(where, 'tier-9')).rejects.toMatchObject({ code: 'UNKNOWN_TIER_KEY' });
  });

  it('opens no override and asks no note for a drag-and-drop save that leaves every row in its tier, only reordering it (#3287)', async () => {
    const { store, event, service, overrides } = setup();
    await store.addTiers(event.id, TWO_TIERS, groupsOf(1));
    addFieldByOdds(store, event.id, 2);
    await service.autoAssignTiers({ sportEventId: event.id });
    const [first, second] = store.field;
    const keyOf = (rowId: string) => store.tierRows.find((tier) => tier.id === store.valuationRows.find((each) => each.sportEventParticipantId === rowId)?.sportEventSlotTierId)?.tierKey ?? '';

    await service.replaceTierAssignments({ sportEventId: event.id, admin: { userId: ADMIN.userId, note: null }, assignments: [
      { sportEventParticipantId: first.id, tierKey: keyOf(first.id), tierOrderIndex: 5 },
      { sportEventParticipantId: second.id, tierKey: keyOf(second.id), tierOrderIndex: 6 },
    ] });

    expect(overrides.rows).toEqual([]);
    expect(store.valuationRows.map((row) => row.tierOrderIndex).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([5, 6]);
  });

  it('calculates nothing again for a removed override on a field with none of its profile\'s order values, leaving the row as it is (#3287)', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    const entry = store.addToField(event.id, 'p-named');
    const tier2 = expectDefined(store.tierRows.find((tier) => tier.tierKey === 'tier-2'));
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier2.id, tierOrderIndex: 1 }]);
    const row = expectDefined(store.valuationRows.find((each) => each.sportEventParticipantId === entry.id));
    const where = { sportEventId: event.id, sportEventParticipantId: entry.id, seasonSlotId: row.sportEventSlotId, valuationId: row.id };

    await service.recalculateTier(where, new Date());

    expect(expectDefined(store.valuationRows.find((each) => each.id === row.id))).toMatchObject({ sportEventSlotTierId: tier2.id, tierOrderIndex: 1 });
  });

  it('saves a list that drops a hand-placed tier without asking where it goes: the override closes as released by the admin, with the tier it held, and the row is placed with the field (#3287)', async () => {
    const { store, event, service, overrides, resolvedOfClosed } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    addFieldByOdds(store, event.id, 2);
    await service.autoAssignTiers({ sportEventId: event.id });
    const shortest = expectDefined(store.field.find((row) => row.participantId === 'p-01'), 'p-01');
    await service.replaceTierAssignments({ sportEventId: event.id, admin: ADMIN, assignments: [{ sportEventParticipantId: shortest.id, tierKey: 'tier-2', tierOrderIndex: 0 }] });
    const [placed] = overrides.rows;

    expect(await service.replaceTiersConsequence({ sportEventId: event.id, tierCount: 1 })).toEqual([{ sportEventParticipantId: shortest.id, tierKey: 'tier-2' }]);

    await service.replaceTiers({ sportEventId: event.id, admin: ADMIN, tiers: slotTiers(1, 10) });
    const groups = await tiersNow(service, store, event.id);

    expect(groups).toEqual([expect.objectContaining({ tierKey: 'tier-1', participants: [expect.objectContaining({ participantId: 'p-01' }), expect.objectContaining({ participantId: 'p-02' })] })]);
    expect(overrides.rows).toEqual([]);
    expect(overrides.closed).toEqual([{ id: placed.id, reason: 'RELEASED_BY_ADMIN', closedValue: 'tier-2' }]);
    expect(resolvedOfClosed).toEqual([[placed.id]]);
  });
});

describe('SportEventTierService — a slot\'s own tiers (#3289)', () => {
  /** A slot of a league of three tiers of two, its field of nine placed by the profile. */
  async function threeOfTwo(layout: Parameters<InMemorySportEvents['addLeagueWithPlatformTierProfile']>[0] = { tierCount: 3, tierSize: 2 }) {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile(layout);
    const event = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [event.id]);
    addFieldByOdds(store, event.id, 9);
    await service.autoAssignTiers({ sportEventId: event.id });
    const { seasonSlotId } = store.tierSetSlotOf(event.id);
    return {
      store, service, event, seasonSlotId,
      replace: (tiers: SlotTiers) => service.replaceTiers({ sportEventId: event.id, admin: ADMIN, tiers }),
      sizes: async () => (await tiersNow(service, store, event.id)).map((group) => group.participants.length),
      settings: () => service.getTierSettings(event.id, seasonSlotId),
    };
  }

  it('opens with the league\'s profile\'s own size and last tier until a root admin gives the slot its own, then with those, taking a change either time', async () => {
    const { replace, settings } = await threeOfTwo({ tierCount: 3, tierSize: 2, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 4 });

    expect(await settings()).toEqual({ tierCount: 3, tierSize: 2, lastTier: 'CAPPED', lastTierMax: 4, changeRefusal: null });
    await replace(slotTiers(2, 5));

    // The last tier's cap was the profile's, so it goes with the profile's size.
    expect(await settings()).toEqual({ tierCount: 2, tierSize: 5, lastTier: 'ALL_REMAINING', lastTierMax: null, changeRefusal: null });
  });

  it.each([
    { what: 'more tiers', tiers: slotTiers(4, 2), expected: [2, 2, 2, 3] },
    { what: 'fewer tiers', tiers: slotTiers(2, 2), expected: [2, 7] },
    { what: 'a new size', tiers: slotTiers(3, 3), expected: [3, 3, 3] },
    { what: 'a size that leaves the last tier empty', tiers: slotTiers(3, 5), expected: [5, 4, 0] },
    { what: 'a capped last tier, those beyond it in no tier', tiers: { tierCount: 3, tierSize: 2, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 3 }, expected: [2, 2, 3] },
  ])('places the field by the slot\'s own values at once, and the same again on auto-assign: $what', async ({ tiers, expected }) => {
    const { service, event, replace, sizes } = await threeOfTwo();

    await replace(tiers);
    expect(await sizes()).toEqual(expected);

    await service.autoAssignTiers({ sportEventId: event.id });
    expect(await sizes()).toEqual(expected);
  });

  it('follows its league\'s profile again once the three values are set back to the profile\'s own, so a field too small for it is spread evenly', async () => {
    const { store, event, replace, sizes } = await threeOfTwo({ tierCount: 3, tierSize: 5 });
    await replace(slotTiers(3, 4));
    expect(await sizes()).toEqual([4, 4, 1]);

    await replace(slotTiers(3, 5));

    expect(await sizes()).toEqual([3, 3, 3]);
    expect(store.tierSetSlotOf(event.id).tierLayout).toMatchObject({ tierSize: null, spread: 'EVEN' });
  });

  it('takes its own tiers before its field is first placed, and the first placing follows them', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount: 3, tierSize: 2 });
    const event = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [event.id]);
    await service.replaceTiers({ sportEventId: event.id, admin: ADMIN, tiers: slotTiers(2, 4) });
    addFieldByOdds(store, event.id, 5);

    await service.autoAssignTiers({ sportEventId: event.id });

    expect((await tiersNow(service, store, event.id)).map((group) => group.participants.length)).toEqual([4, 1]);
  });

  it('ends exactly the hand placements the preview names for that many tiers, and none when every tier stays', async () => {
    const { store, service, event, replace } = await threeOfTwo();
    const rowOf = (participantId: string) => expectDefined(store.field.find((row) => row.participantId === participantId)).id;
    await service.replaceTierAssignments({ sportEventId: event.id, admin: ADMIN, assignments: [
      { sportEventParticipantId: rowOf('p-01'), tierKey: 'tier-2', tierOrderIndex: 1 },
      { sportEventParticipantId: rowOf('p-02'), tierKey: 'tier-3', tierOrderIndex: 1 },
    ] });
    const previewed = (tierCount: number) => service.replaceTiersConsequence({ sportEventId: event.id, tierCount });

    expect([await previewed(3), await previewed(4)]).toEqual([[], []]);
    expect(await previewed(2)).toEqual([{ sportEventParticipantId: rowOf('p-02'), tierKey: 'tier-3' }]);

    await replace(slotTiers(3, 4));
    expect(await previewed(1)).toHaveLength(2);
    await replace(slotTiers(2, 4));
    expect(await previewed(1)).toEqual([{ sportEventParticipantId: rowOf('p-01'), tierKey: 'tier-2' }]);
  });

  it('refuses a change with the very reason the settings read gives: its championship year closed, then locked once released, then a league whose ranges place the field, which has no size to show', async () => {
    const released = setup(SportEventStatus.SCHEDULED);
    const closed = setup(SportEventStatus.SCHEDULED);
    const { store, service } = setup();
    const league = store.addLeagueWithRangesTierProfile([{ tierNumber: 1, fromValue: 1, toValue: 2 }, { tierNumber: 2, fromValue: 3, toValue: null }], [FieldOrderBasis.SEED]);
    const playoff = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.FOOTBALL, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [playoff.id]);
    const settingsOf = async (from: SportEventTierService, inStore: InMemorySportEvents, sportEventId: string) => {
      const settings = await from.getTierSettings(sportEventId, inStore.tierSetSlotOf(sportEventId).seasonSlotId);
      await expect(from.replaceTiers({ sportEventId, admin: ADMIN, tiers: slotTiers(3, 3) })).rejects.toMatchObject({ code: settings.changeRefusal });
      return settings;
    };
    // Released as well as in a closed year: the year is the reason given.
    const closedYear = new SportEventTierService({ years: FROZEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(closed.store).wiring,
      now: () => new Date(), sportEvents: closed.store.sportEventRepo(), tiers: closed.store.tierRepo(), setSlots: closed.store.setSlots(), valuations: closed.store.valuationRepo(), seasonTeams: closed.store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field: closed.store.fieldRepo(), eventGames: closed.store.eventGames(), participants: closed.store.participantRepo(), platformTierProfiles: closed.store.platformTierProfileRepo(), sportLeagues: closed.store.sportLeagueRepo(), pricingProfileDefinitions, ratings: closed.store.ratingRepo() });

    expect(await settingsOf(released.service, released.store, released.event.id)).toMatchObject({ tierSize: 10, changeRefusal: 'SPORT_EVENT_TIERS_LOCKED' });
    expect(await settingsOf(closedYear, closed.store, closed.event.id)).toMatchObject({ tierSize: 10, changeRefusal: 'CHAMPIONSHIP_YEAR_CLOSED' });
    expect(await settingsOf(service, store, playoff.id)).toEqual({ tierCount: 2, tierSize: null, lastTier: null, lastTierMax: null, changeRefusal: 'SPORT_EVENT_TIERS_BY_RANGES' });
  });
});

describe('SportEventTierService — assignment', () => {
  it('fills tiers in order by odds, tierSize each, the last tier taking the rest, and skips inactive participants', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS, groupsOf(1));
    store.addToField(event.id, 'p-long', { oddsToWin: 50 });
    store.addToField(event.id, 'p-fav', { oddsToWin: 5 });
    store.addToField(event.id, 'p-mid', { oddsToWin: 20 });
    store.addToField(event.id, 'p-out', { oddsToWin: 1, status: SportEventParticipantStatus.WITHDRAWN });

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => group.participants.map((placement) => placement.participantId))).toEqual([
      ['p-fav'],
      ['p-mid', 'p-long'],
    ]);
    expect(store.valuationRows.every((valuation) => valuation.tierAssignedSource === 'AUTO_ODDS')).toBe(true);
  });

  it('orders a field with ranks and no odds or seeds by rank, a tie in its given order, and records rank as the source', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, [TWO_TIERS[0]]);
    store.addToField(event.id, 'p-b', { ranking: 3 });
    store.addToField(event.id, 'p-a', { ranking: 3 });
    store.addToField(event.id, 'p-c', { ranking: 1 });

    await service.autoAssignTiers({ sportEventId: event.id });
    const [group] = await tiersNow(service, store, event.id);

    expect(group.participants.map((placement) => placement.participantId)).toEqual(['p-c', 'p-a', 'p-b']);
    expect(store.valuationRows[0].tierAssignedSource).toBe('AUTO_RANKING');
  });

  it('places the league\'s tier profile size (ten for golf) in each tier when no size is sent and the event keeps the profile\'s six tiers, the last tier taking the rest', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, tierDefinitions(6));
    addFieldByOdds(store, event.id, 62);

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => group.participants.length)).toEqual([10, 10, 10, 10, 10, 12]);
  });

  it('keeps a three-tiers-of-three profile\'s three-three-rest layout when no size is sent and the race keeps its three default tiers', async () => {
    const { store, service } = setup();
    const race = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.HORSE_RACING, sportLeagueId: store.addLeagueWithPlatformTierProfile({ tierCount: 3, tierSize: 3 }).id });
    await store.addTiers(race.id, tierDefinitions(3));
    addFieldByOdds(store, race.id, 14);

    await service.autoAssignTiers({ sportEventId: race.id });
    const groups = await tiersNow(service, store, race.id);

    expect(groups.map((group) => group.participants.length)).toEqual([3, 3, 8]);
  });

  // The layouts the migration made from each sport's former default (#1844), created as a new
  // event gets them, on the field sizes they were designed around: the layout where it reaches
  // every tier, else an even spread.
  it.each([
    { tierCount: 5, tierSize: 8, fieldSize: 40, expected: [8, 8, 8, 8, 8], what: 'a full 40-car NASCAR field fills five tiers of eight exactly' },
    { tierCount: 5, tierSize: 8, fieldSize: 33, expected: [8, 8, 8, 8, 1], what: 'the 33-car Indy 500 field leaves the fifth tier the short one' },
    { tierCount: 5, tierSize: 8, fieldSize: 24, expected: [5, 5, 5, 5, 4], what: 'a 24-car field, too small for five tiers of eight, is spread evenly' },
    { tierCount: 5, tierSize: 10, fieldSize: 176, expected: [10, 10, 10, 10, 136], what: 'a Grand Tour field of 176 puts ten contenders in each of four tiers and the rest in the fifth' },
    { tierCount: 5, tierSize: 10, fieldSize: 35, expected: [7, 7, 7, 7, 7], what: 'a 35-rider field, too small for four tiers of ten, is spread evenly' },
    { tierCount: 4, tierSize: 6, fieldSize: 30, expected: [6, 6, 6, 12], what: 'an elite marathon field of 30 puts six favourites in each of three tiers and the rest in the fourth' },
    { tierCount: 4, tierSize: 6, fieldSize: 15, expected: [4, 4, 4, 3], what: 'a 15-runner field, too small for three tiers of six, is spread evenly' },
  ])('auto-assigns the default tiers of a league profiled $tierCount tiers of $tierSize when no size is sent: $what', async ({ tierCount, tierSize, fieldSize, expected }) => {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount, tierSize });
    const event = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [event.id]);
    addFieldByOdds(store, event.id, fieldSize);

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => group.participants.length)).toEqual(expected);
  });

  it('records a field too small for the profile\'s size as spread evenly, with no tier size', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount: 5, tierSize: 8 });
    const event = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [event.id]);
    addFieldByOdds(store, event.id, 24);

    await service.autoAssignTiers({ sportEventId: event.id });

    expect(store.tierSetSlotOf(event.id).tierLayout).toMatchObject({ type: 'EQUAL_GROUPS', tierSize: null, spread: 'EVEN' });
  });

  it('records a field that fills the profile\'s tiers at its size as fixed size, with the profile\'s tier size', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount: 5, tierSize: 8 });
    const event = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [event.id]);
    addFieldByOdds(store, event.id, 40);

    await service.autoAssignTiers({ sportEventId: event.id });

    expect(store.tierSetSlotOf(event.id).tierLayout).toMatchObject({ type: 'EQUAL_GROUPS', tierSize: 8, spread: 'FIXED_SIZE' });
  });

  it('orders by odds first when asked to, falling back to ranking on equal odds and to participant id when both tie', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, [TWO_TIERS[0]]);
    store.addToField(event.id, 'p-d', { ranking: 2, oddsToWin: 10 });
    store.addToField(event.id, 'p-c', { ranking: 2, oddsToWin: 10 });
    store.addToField(event.id, 'p-z', { ranking: 1, oddsToWin: 10 });
    store.addToField(event.id, 'p-a', { ranking: 9, oddsToWin: 5 });

    await service.autoAssignTiers({ sportEventId: event.id });
    const [group] = await tiersNow(service, store, event.id);

    expect(group.participants.map((placement) => placement.participantId)).toEqual(['p-a', 'p-z', 'p-c', 'p-d']);
    expect(store.valuationRows[0].tierAssignedSource).toBe('AUTO_ODDS');
  });

  it('spreads a field too small for the league\'s tier profile evenly on the default tiers so release finds no empty tier: 6 horses on three tiers is 2/2/2, 30 golfers on six is 5 each', async () => {
    const { store, event, service } = setup();
    const race = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.HORSE_RACING, sportLeagueId: store.addLeagueWithPlatformTierProfile({ tierCount: 3, tierSize: 3 }).id });
    await store.addTiers(race.id, tierDefinitions(3));
    addFieldByOdds(store, race.id, 6);

    await service.autoAssignTiers({ sportEventId: race.id });
    const raceGroups = await tiersNow(service, store, race.id);

    expect(raceGroups.map((group) => group.participants.length)).toEqual([2, 2, 2]);

    await store.addTiers(event.id, tierDefinitions(6));
    addFieldByOdds(store, event.id, 30);

    await service.autoAssignTiers({ sportEventId: event.id });
    const golfGroups = await tiersNow(service, store, event.id);

    expect(golfGroups.map((group) => group.participants.length)).toEqual([5, 5, 5, 5, 5, 5]);
  });

  it('keeps the profile\'s layout when it just fills every default tier: 7 horses on three tiers is 3/3/1', async () => {
    const { store, service } = setup();
    const race = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.HORSE_RACING, sportLeagueId: store.addLeagueWithPlatformTierProfile({ tierCount: 3, tierSize: 3 }).id });
    await store.addTiers(race.id, tierDefinitions(3));
    addFieldByOdds(store, race.id, 7);

    await service.autoAssignTiers({ sportEventId: race.id });
    const groups = await tiersNow(service, store, race.id);

    expect(groups.map((group) => group.participants.length)).toEqual([3, 3, 1]);
  });

  it('answers each event\'s tier sizes in tier order, an empty tier as 0 and an event with no tiers as none, so a contest can cap picks per tier at the smallest tier', async () => {
    const { store, service } = setup();
    const race = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.HORSE_RACING, sportLeagueId: store.addLeagueWithPlatformTierProfile({ tierCount: 3, tierSize: 3 }).id });
    await store.addTiers(race.id, tierDefinitions(4), groupsOf(3));
    addFieldByOdds(store, race.id, 7);
    await service.autoAssignTiers({ sportEventId: race.id });
    const untiered = store.addSlottedEvent({ status: SportEventStatus.DRAFT });

    const choice = contestSetOf(store, race.id, untiered.id);

    expect(await service.tierSizes([{ sportEventId: race.id, ...choice }, { sportEventId: untiered.id, ...choice }])).toEqual([[3, 3, 1, 0], []]);
  });

  it('sizes the tiers from tier counts the caller already has, reading no tiers, and answers an unplaced slot\'s tiers as all empty', async () => {
    const { store, service } = setup();
    const race = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.HORSE_RACING, sportLeagueId: store.addLeagueWithPlatformTierProfile({ tierCount: 3, tierSize: 3 }).id });
    await store.addTiers(race.id, tierDefinitions(3), groupsOf(3));
    addFieldByOdds(store, race.id, 5);
    await service.autoAssignTiers({ sportEventId: race.id });
    const unplaced = store.addSlottedEvent({ status: SportEventStatus.DRAFT });
    await store.addTiers(unplaced.id, tierDefinitions(2));
    const [raceSlot, unplacedSlot] = [store.tierSetSlotOf(race.id), store.tierSetSlotOf(unplaced.id)];
    const tiers = store.tierRepo();
    const setSlots = store.setSlots();
    const findBySlots = jest.spyOn(tiers, 'findBySlots');
    const counted = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents: store.sportEventRepo(), tiers, setSlots, valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field: store.fieldRepo(), eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });

    const sizes = await counted.tierSizesOfSets([{ setKind: TierSetKind.FIELD, slotIds: [raceSlot.id, unplacedSlot.id] }], new Map([[TierSetKind.FIELD, new Map([[raceSlot.id, 3], [unplacedSlot.id, 2]])]]));

    expect(Object.fromEntries(sizes.get(TierSetKind.FIELD) ?? [])).toEqual({ [raceSlot.id]: [3, 2, 0], [unplacedSlot.id]: [0, 0] });
    expect(findBySlots).not.toHaveBeenCalled();
  });

  it('spreads a 22-driver field over a race set to four tiers as 6/6/5/5 when no size is sent, leaving no tier empty', async () => {
    const { store, service } = setup();
    const race = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.AUTO_RACING, sportLeagueId: store.addLeagueWithPlatformTierProfile({ tierCount: 5, tierSize: 8 }).id });
    await store.addTiers(race.id, tierDefinitions(4));
    addFieldByOdds(store, race.id, 22);

    await service.autoAssignTiers({ sportEventId: race.id });
    const groups = await tiersNow(service, store, race.id);

    expect(groups.map((group) => group.participants.length)).toEqual([6, 6, 5, 5]);
    expect(groups[0].participants.map((placement) => placement.participantId)).toEqual(['p-01', 'p-02', 'p-03', 'p-04', 'p-05', 'p-06']);
    expect(groups[3].participants.map((placement) => placement.participantId)).toEqual(['p-18', 'p-19', 'p-20', 'p-21', 'p-22']);
  });

  it('spreads 33 golfers over five tiers as 7/7/7/6/6 and 176 as 36/35/35/35/35 when no size is sent, larger tiers first', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, tierDefinitions(5));
    addFieldByOdds(store, event.id, 33);

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => group.participants.length)).toEqual([7, 7, 7, 6, 6]);

    const big = store.addSlottedEvent({ status: SportEventStatus.DRAFT });
    await store.addTiers(big.id, tierDefinitions(5));
    addFieldByOdds(store, big.id, 176);

    await service.autoAssignTiers({ sportEventId: big.id });
    const bigGroups = await tiersNow(service, store, big.id);

    expect(bigGroups.map((group) => group.participants.length)).toEqual([36, 35, 35, 35, 35]);
  });

  it('leaves the trailing tiers empty when the field is smaller than the tier count and no size is sent', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, tierDefinitions(5));
    addFieldByOdds(store, event.id, 3);

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => group.participants.length)).toEqual([1, 1, 1, 0, 0]);
  });

  it('fills the slot\'s own tier size, even when that leaves the last tier empty (22 drivers in fours of 8 is 8/8/6/0)', async () => {
    const { store, service } = setup();
    const race = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sport: Sport.AUTO_RACING, sportLeagueId: store.addLeagueWithPlatformTierProfile({ tierCount: 5, tierSize: 8 }).id });
    await store.addTiers(race.id, tierDefinitions(4), groupsOf(8));
    addFieldByOdds(store, race.id, 22);

    await service.autoAssignTiers({ sportEventId: race.id });
    const groups = await tiersNow(service, store, race.id);

    expect(groups.map((group) => group.participants.length)).toEqual([8, 8, 6, 0]);
  });

  it('leaves the participants beyond a capped last tier in no tier, still in order, and records the capped layout on the event', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount: 3, tierSize: 2, lastTier: 'CAPPED', lastTierMax: 2 });
    const event = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    await service.createDefaultTiers(league, [event.id]);
    addFieldByOdds(store, event.id, 9);

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => group.participants.map((placement) => placement.participantId))).toEqual([
      ['p-01', 'p-02'], ['p-03', 'p-04'], ['p-05', 'p-06'],
    ]);
    const outOfTiers = store.valuationRows.filter((row) => row.sportEventSlotTierId === null);
    expect(outOfTiers).toHaveLength(3);
    expect(outOfTiers.every((row) => row.tierAssignedSource === 'AUTO_ODDS')).toBe(true);
    expect(store.tierSetSlotOf(event.id).tierLayout).toEqual({
      platformTierProfileId: league.platformTierProfileId, type: 'EQUAL_GROUPS', tierSize: 2, spread: 'FIXED_SIZE', lastTier: 'CAPPED', lastTierMax: 2,
    });
    const slot = store.tierSetSlotOf(event.id);
    await expect(store.sportEventRepo().countUntieredActiveParticipants(slot)).resolves.toBe(0);
  });

  it('tiers with the profile its own sport league names, not the first profile there is, and records that profile by id', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount: 2, tierSize: 1 });
    const event = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    await store.addTiers(event.id, TWO_TIERS);
    addFieldByOdds(store, event.id, 5);

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => group.participants.length)).toEqual([1, 4]);
    expect(store.tierSetSlotOf(event.id).tierLayout?.platformTierProfileId).toBe(league.platformTierProfileId);
  });

  it('tiers a player field by stored rating, highest first, when the league\'s profile lists rating first, and records rating as the source', async () => {
    const { store, service } = setup();
    const league = store.addLeagueWithPlatformTierProfile({ tierCount: 2, tierSize: 1 }, [FieldOrderBasis.RATING, FieldOrderBasis.ODDS]);
    const event = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    await store.addTiers(event.id, TWO_TIERS);
    // The odds run against the ratings, so an order by odds would put the backup first.
    store.addToField(event.id, 'backup', { oddsToWin: 2 });
    store.addToField(event.id, 'starter', { oddsToWin: 9 });
    store.addToField(event.id, 'rotation', { oddsToWin: 5 });
    store.playerRatings.set('backup', 4).set('starter', 21.5).set('rotation', 12);

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.flatMap((group) => group.participants.map((placement) => placement.participantId))).toEqual(['starter', 'rotation', 'backup']);
    expect(store.valuationRows[0].tierAssignedSource).toBe('AUTO_RATING');
  });

  it('reads no ratings for a field whose profile does not list rating', async () => {
    const { store, event } = setup();
    const asked: string[] = [];
    const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(),
      sportEvents: store.sportEventRepo(), tiers: store.tierRepo(), setSlots: store.setSlots(), valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field: store.fieldRepo(), eventGames: store.eventGames(),
      participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions,
      ratings: { findFieldRatings: async (sportEventId) => { asked.push(sportEventId); return new Map(); } },
    });
    await store.addTiers(event.id, [TWO_TIERS[0]]);
    addFieldByOdds(store, event.id, 3);

    await service.autoAssignTiers({ sportEventId: event.id });

    expect(asked).toEqual([]);
  });

  it('shows the slot\'s own tier size on the event\'s layout, with the league\'s profile', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS, groupsOf(3));
    addFieldByOdds(store, event.id, 4);

    await service.autoAssignTiers({ sportEventId: event.id });

    expect(store.tierSetSlotOf(event.id).tierLayout).toMatchObject({ platformTierProfileId: IN_MEMORY_PLATFORM_TIER_PROFILE_ID, tierSize: 3 });
  });

  it('refuses to auto-tier an event whose sport league names no tier profile with 404 SPORT_LEAGUE_NOT_FOUND, tiering no one', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    addFieldByOdds(store, event.id, 4);
    store.platformTierProfiles = [];

    await expect(service.autoAssignTiers({ sportEventId: event.id })).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND' });
    expect(store.valuationRows).toEqual([]);
  });

  it('does nothing for an event with no tiers yet', async () => {
    const { store, event, service } = setup();
    store.addToField(event.id, 'p-1');

    await service.autoAssignTiers({ sportEventId: event.id });

    expect(await tiersNow(service, store, event.id)).toEqual([]);
    expect(store.valuationRows).toEqual([]);
  });

  it('checks the whole drag-and-drop save before writing: an unknown tier key is 422, a row off the field is 404', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    const entry = store.addToField(event.id, 'p-1');

    await expect(service.replaceTierAssignments({ admin: ADMIN, sportEventId: event.id, assignments: [{ sportEventParticipantId: entry.id, tierKey: 'nope', tierOrderIndex: 1 }] }))
      .rejects.toMatchObject({ code: 'UNKNOWN_TIER_KEY' });
    await expect(service.replaceTierAssignments({ admin: ADMIN, sportEventId: event.id, assignments: [{ sportEventParticipantId: 'elsewhere', tierKey: 'tier-1', tierOrderIndex: 1 }] }))
      .rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND' });
    expect(store.valuationRows).toEqual([]);

    await service.replaceTierAssignments({ admin: ADMIN, sportEventId: event.id, assignments: [{ sportEventParticipantId: entry.id, tierKey: 'tier-2', tierOrderIndex: 7 }] });

    expect(store.valuationRows).toEqual([expect.objectContaining({ tierOrderIndex: 7, sportEventSlotTierId: expectDefined(store.tierRows.find((tier) => tier.tierKey === 'tier-2')).id })]);
  });
});

describe('SportEventTierService — one order for tiers and prices', () => {
  it('tiers and prices the same field in the same order, odds deciding over seeds, and records odds as the source of both', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, tierDefinitions(3), groupsOf(1));
    store.addToField(event.id, 'p-seed-1', { seedNumber: 1, oddsToWin: 10, ranking: 1 });
    store.addToField(event.id, 'p-seed-2', { seedNumber: 2, oddsToWin: 3, ranking: 5 });
    store.addToField(event.id, 'p-seed-3', { seedNumber: 3, oddsToWin: 25, ranking: 2 });

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);
    await service.autoAssignPrices({ sportEventId: event.id });
    const views = await valuationsNow(service, store, event.id);

    const tierOrder = groups.flatMap((group) => group.participants.map((placement) => placement.participantId));
    const priceOrder = [...views].sort((left, right) => (right.price ?? 0) - (left.price ?? 0)).map((view) => view.participantId);
    expect(tierOrder).toEqual(['p-seed-2', 'p-seed-1', 'p-seed-3']);
    expect(priceOrder).toEqual(tierOrder);
    expect(store.valuationRows.every((row) => row.tierAssignedSource === 'AUTO_ODDS' && row.priceAssignedSource === 'AUTO_ODDS')).toBe(true);
  });

  it('orders a field with seeds and no odds by seed for both, recording seed as the source', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, tierDefinitions(2), groupsOf(1));
    store.addToField(event.id, 'p-b', { seedNumber: 2, ranking: 1 });
    store.addToField(event.id, 'p-a', { seedNumber: 1, ranking: 9 });

    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);
    await service.autoAssignPrices({ sportEventId: event.id });

    expect(groups.map((group) => group.participants.map((placement) => placement.participantId))).toEqual([['p-a'], ['p-b']]);
    expect(store.valuationRows.every((row) => row.tierAssignedSource === 'AUTO_SEED' && row.priceAssignedSource === 'AUTO_SEED')).toBe(true);
  });

  it('refuses to tier or price a field with nothing but names with 409 FIELD_HAS_NO_ORDER, writing nothing, since a name orders nothing', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, tierDefinitions(2), groupsOf(1));
    const sportId = 'sport-golf';
    for (const name of ['Charlie', 'Alpha', 'Bravo']) {
      store.addToField(event.id, store.addParticipant(sportId, name).id);
    }

    await expect(service.autoAssignTiers({ sportEventId: event.id })).rejects.toMatchObject({ code: 'FIELD_HAS_NO_ORDER' });
    await expect(service.autoAssignPrices({ sportEventId: event.id })).rejects.toMatchObject({ code: 'FIELD_HAS_NO_ORDER' });
    expect(store.valuationRows).toEqual([]);
  });
});

describe('SportEventTierService — prices and the contest-side read', () => {
  it('prices the whole active field in bands, best seed dearest and a golfer with no seed cheapest, leaving tiers alone', async () => {
    const { store, event, service } = setup();
    store.addToField(event.id, 'p-unseeded');
    store.addToField(event.id, 'p-2', { seedNumber: 2 });
    store.addToField(event.id, 'p-1', { seedNumber: 1 });
    store.addToField(event.id, 'p-withdrawn', { seedNumber: 3, status: SportEventParticipantStatus.WITHDRAWN });

    await service.autoAssignPrices({ sportEventId: event.id });
    const views = await valuationsNow(service, store, event.id);

    const priceOf = new Map(views.map((view) => [view.participantId, view.price]));
    expect(Object.fromEntries(priceOf)).toEqual({ 'p-1': 24_100, 'p-2': 15_700, 'p-unseeded': 10_200 });
    expect(views.every((view) => view.tierId === null)).toBe(true);
    expect(store.valuationRows.every((row) => row.priceAssignedSource === 'AUTO_SEED')).toBe(true);
  });

  it('prices a field with odds and no seeds from the favourite down, so a race priced from its morning line follows the market', async () => {
    const { store, event, service } = setup();
    store.addToField(event.id, 'p-long', { oddsToWin: 30 });
    store.addToField(event.id, 'p-fav', { oddsToWin: 2.5 });
    store.addToField(event.id, 'p-mid', { oddsToWin: 8 });

    await service.autoAssignPrices({ sportEventId: event.id });
    const views = await valuationsNow(service, store, event.id);

    const priceOf = Object.fromEntries(views.map((view) => [view.participantId, view.price]));
    expect(priceOf['p-fav']).toBeGreaterThan(priceOf['p-mid'] ?? Infinity);
    expect(priceOf['p-mid']).toBeGreaterThan(priceOf['p-long'] ?? Infinity);
  });

  it('prices by odds when every participant has odds, even where the seeds disagree', async () => {
    const { store, event, service } = setup();
    store.addToField(event.id, 'p-guest-long', { oddsToWin: 40 });
    store.addToField(event.id, 'p-seed-2', { seedNumber: 2, oddsToWin: 3 });
    store.addToField(event.id, 'p-guest-short', { oddsToWin: 6 });
    store.addToField(event.id, 'p-seed-1', { seedNumber: 1, oddsToWin: 10 });

    await service.autoAssignPrices({ sportEventId: event.id });
    const views = await valuationsNow(service, store, event.id);

    const byPrice = [...views].sort((left, right) => (right.price ?? 0) - (left.price ?? 0)).map((view) => view.participantId);
    expect(byPrice).toEqual(['p-seed-2', 'p-guest-short', 'p-seed-1', 'p-guest-long']);
  });

  it('records its league\'s pricing profile\'s budget as the slot\'s salary cap, replacing the cap it held on a re-price', async () => {
    const { store, event, service } = setup();
    store.addToField(event.id, 'p-1', { seedNumber: 1 });
    store.slotSalaryCaps.set(store.tierSetSlotOf(event.id).id, 5_000);

    await service.autoAssignPrices({ sportEventId: event.id });

    expect(store.tierSetSlotOf(event.id).salaryCap).toBe(STANDARD_PRICING.budget);
    expect(store.priceRows.map((row) => [row.rosterSize, row.price])).toEqual(budgetRosterSizes().map((rosterSize) => [rosterSize, 50_000]));
  });

  it('prices a field by seed, though every participant has odds, when its league names the pricing profile that reads seeds first', async () => {
    const { store, service } = setup();
    const league = Object.assign(store.addSportLeague('sport-1', 'Seeded Playoffs'), { pricingProfile: PricingProfile.STANDARD_BY_SEED });
    const playoff = store.addSlottedEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    store.addToField(playoff.id, 'p-seed-2', { seedNumber: 2, oddsToWin: 3 });
    store.addToField(playoff.id, 'p-seed-1', { seedNumber: 1, oddsToWin: 10 });

    await service.autoAssignPrices({ sportEventId: playoff.id });

    const views = await valuationsNow(service, store, playoff.id);
    expect(Object.fromEntries(views.map((view) => [view.participantId, view.price]))).toEqual({ 'p-seed-1': 30_300, 'p-seed-2': 19_700 });
  });

  it('answers each priced event\'s salary cap from its slot and leaves out an event whose slot is not priced', async () => {
    const { store, event, service } = setup();
    const unpriced = store.addSlottedEvent({ status: SportEventStatus.DRAFT });
    store.addToField(event.id, 'p-1', { seedNumber: 1 });
    store.slotSalaryCaps.set(store.tierSetSlotOf(event.id).id, 5_000);

    const caps = await service.salaryCaps([event.id, unpriced.id], contestSetOf(store, event.id, unpriced.id));

    expect(Object.fromEntries(caps)).toEqual({ [event.id]: 5000 });
  });

  it('throws when the event\'s sport league names no pricing profile, a broken reference, pricing no one and recording no salary cap', async () => {
    const { store, event, service } = setup();
    store.addToField(event.id, 'p-1', { seedNumber: 1 });
    Object.assign(event, { sportLeagueId: 'no-such-league' });

    await expect(service.autoAssignPrices({ sportEventId: event.id })).rejects.toThrow('no-such-league');
    expect(store.valuationRows).toEqual([]);
    expect(store.tierSetSlotOf(event.id).salaryCap).toBeNull();
  });

  it('reads a price-only valuation with no tier, which a read starting from the tiers would miss', async () => {
    const { store, event, service } = setup();
    const entry = store.addToField(event.id, 'p-budget');
    await store.valuationRepo().replaceSlotPrices({
      slot: store.tierSetSlotOf(event.id),
      salaryCap: STANDARD_PRICING.budget,
      source: 'AUTO_ODDS',
      prices: samePriceForEverySize([{ sportEventParticipantId: entry.id, price: 12 }]),
    });

    expect(await valuationsNow(service, store, event.id)).toEqual([
      expect.objectContaining({ participantId: 'p-budget', price: 12, tierId: null, tierKey: null }),
    ]);
    expect(await tiersNow(service, store, event.id)).toEqual([]);
  });

  it.each([
    ['a room\'s set', (service: SportEventTierService, store: InMemorySportEvents, sportEventId: string, field: SportEventParticipant[]) => service.roomPickSet(sportEventId, field, contestSetOf(store, sportEventId), 3)],
    ['a preview\'s set', (service: SportEventTierService, _store: InMemorySportEvents, sportEventId: string, field: SportEventParticipant[]) => service.previewPickSet(sportEventId, field, 3)],
  ])('answers %s, its tiers, valuations and salary cap, from one read each of tiers and valuations, and reads no field, which the caller hands it (#1196)', async (_case, read) => {
    const { store, event } = setup();
    await store.addTiers(event.id, [TWO_TIERS[0]]);
    const [tier] = store.tierRows;
    const entry = store.addToField(event.id, 'p-1');
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier.id, tierOrderIndex: 1 }]);
    await store.valuationRepo().replaceSlotPrices({ slot: store.tierSetSlotOf(event.id), salaryCap: 5000, source: 'AUTO_ODDS', prices: [{ sportEventParticipantId: entry.id, rosterSize: 3, price: 40 }, { sportEventParticipantId: entry.id, rosterSize: 4, price: 30 }] });
    const field = store.fieldRepo();
    const findBySportEvent = jest.spyOn(field, 'findBySportEvent');
    const tiers = store.tierRepo();
    const setSlots = store.setSlots();
    const findTiers = jest.spyOn(tiers, 'findBySlot');
    const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents: store.sportEventRepo(), tiers, setSlots, valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field, eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });
    const heldField = await store.fieldRepo().findBySportEvent(event.id);

    const both = await read(service, store, event.id, heldField);

    expect(both.tiers).toEqual([expect.objectContaining({ id: tier.id, participants: [expect.objectContaining({ participantId: 'p-1' })] })]);
    expect(both.valuations).toEqual([expect.objectContaining({ participantId: 'p-1', tierId: tier.id, tierNumber: tier.tierNumber, price: 40 })]);
    expect(both.salaryCap).toBe(5000);
    expect(findTiers).toHaveBeenCalledTimes(1);
    expect(findBySportEvent).not.toHaveBeenCalled();
  });

  it('answers several events\' tiers from one read each of tiers, valuations and fields, each event with its own tiers and an untiered one with none', async () => {
    const { store, event } = setup();
    const second = store.addSlottedEvent({ status: SportEventStatus.DRAFT });
    const untiered = store.addSlottedEvent({ status: SportEventStatus.DRAFT });
    await store.addTiers(event.id, TWO_TIERS);
    await store.addTiers(second.id, [TWO_TIERS[0]]);
    const [first1, first2, second1] = store.tierRows;
    const firstEntry = store.addToField(event.id, 'p-1');
    const secondEntry = store.addToField(event.id, 'p-2');
    const otherEntry = store.addToField(second.id, 'p-3');
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [
      { sportEventParticipantId: firstEntry.id, sportEventSlotTierId: first2.id, tierOrderIndex: 1 },
      { sportEventParticipantId: secondEntry.id, sportEventSlotTierId: first1.id, tierOrderIndex: 1 },
    ]);
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(second.id), [
      { sportEventParticipantId: otherEntry.id, sportEventSlotTierId: second1.id, tierOrderIndex: 1 },
    ]);
    const tiers = store.tierRepo();
    const setSlots = store.setSlots();
    const valuations = store.valuationRepo();
    const field = store.fieldRepo();
    const reads = [
      jest.spyOn(tiers, 'findBySlots'),
      jest.spyOn(valuations, 'findBySlots'),
      jest.spyOn(field, 'findBySportEvents'),
    ];
    const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents: store.sportEventRepo(), tiers, setSlots, valuations, seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field, eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });

    const byEvent = await service.getEffectiveTiersForSportEvents([event.id, second.id, untiered.id], contestSetOf(store, event.id, second.id, untiered.id));

    const placed = (sportEventId: string) => (byEvent.get(sportEventId) ?? [])
      .map((group) => [group.tierKey, group.participants.map((participant) => participant.participantId)]);
    expect(placed(event.id)).toEqual([['tier-1', ['p-2']], ['tier-2', ['p-1']]]);
    expect(placed(second.id)).toEqual([['tier-1', ['p-3']]]);
    expect(byEvent.get(untiered.id)).toEqual([]);
    for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
  });

  it('gives several events\' picks their tier numbers and prices from one read each of tiers and valuations and no field read, an event with no set left out (#3140)', async () => {
    const { store, event } = setup();
    const second = store.addSlottedEvent({ status: SportEventStatus.DRAFT });
    await store.addTiers(event.id, TWO_TIERS);
    const [, tier2] = store.tierRows;
    const placed = store.addToField(event.id, 'p-1');
    const unplaced = store.addToField(event.id, 'p-2');
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [
      { sportEventParticipantId: placed.id, sportEventSlotTierId: expectDefined(tier2).id, tierOrderIndex: 1 },
    ]);
    // A row priced but in no tier.
    await store.valuationRepo().replaceSlotPrices({ slot: store.tierSetSlotOf(event.id), salaryCap: STANDARD_PRICING.budget, source: 'AUTO_SEED', prices: [{ sportEventParticipantId: unplaced.id, rosterSize: 3, price: 5 }, { sportEventParticipantId: unplaced.id, rosterSize: 4, price: 4 }] });
    const tiers = store.tierRepo();
    const setSlots = store.setSlots();
    const valuations = store.valuationRepo();
    const field = store.fieldRepo();
    const reads = [jest.spyOn(tiers, 'findBySlots'), jest.spyOn(valuations, 'findBySlots')];
    const fieldReads = [jest.spyOn(field, 'findBySportEvents'), jest.spyOn(field, 'findBySportEvent')];
    const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents: store.sportEventRepo(), tiers, setSlots, valuations, seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field, eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });

    // One entry's picked row alone, with the set's cap, and nothing for an event with no set (#4096).
    const ofRow = await service.pickValuesOfRows(event.id, contestSetOf(store, event.id), [placed.id], 3);
    expect([[...expectDefined(ofRow).byRowId], ofRow?.salaryCap]).toEqual([[[placed.id, { tierNumber: expectDefined(tier2).tierNumber, price: null }]], STANDARD_PRICING.budget]);
    expect(await service.pickValuesOfRows('no-such-event', contestSetOf(store, event.id), [placed.id], 3)).toBeNull();
    for (const read of reads) expect(read).not.toHaveBeenCalled();

    const byEvent = await service.pickValuesForSportEvents([event.id, second.id, 'no-such-event'], contestSetOf(store, event.id, second.id), 3);

    expect([...expectDefined(byEvent.get(event.id)).byRowId]).toEqual([
      [placed.id, { tierNumber: expectDefined(tier2).tierNumber, price: null }],
      [unplaced.id, { tierNumber: null, price: 5 }],
    ]);
    expect(byEvent.get(event.id)?.salaryCap).toBe(STANDARD_PRICING.budget);
    expect(byEvent.get(second.id)?.byRowId.size).toBe(0);
    expect(byEvent.has('no-such-event')).toBe(false);
    for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
    for (const read of fieldReads) expect(read).not.toHaveBeenCalled();
  });

  it('places a player set\'s rows by the events\' player rows, so each placement names its player, and never reads the team field for it (#2030)', async () => {
    const { store, event } = setup();
    await store.addTiers(event.id, [TWO_TIERS[0]]);
    const [tier] = store.tierRows;
    const row = store.addToField(event.id, 'team-1');
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [
      { sportEventParticipantId: row.id, sportEventSlotTierId: expectDefined(tier).id, tierOrderIndex: 1 },
    ]);
    const tiers = store.tierRepo();
    const valuations = store.valuationRepo();
    const field = store.fieldRepo();
    // The store keeps no player set: its one set stands in for the player set, and its row for a player's row.
    const [tiersOf, valuationsOf] = [tiers.findBySlots.bind(tiers), valuations.findBySlots.bind(valuations)];
    jest.spyOn(tiers, 'findBySlots').mockImplementation((slotIds) => tiersOf(slotIds, TierSetKind.FIELD));
    jest.spyOn(valuations, 'findBySlots').mockImplementation((slotIds) => valuationsOf(slotIds, TierSetKind.FIELD));
    const setSlots = store.setSlots();
    const slotsOf = setSlots.findContestSetSlots.bind(setSlots);
    jest.spyOn(setSlots, 'findContestSetSlots').mockImplementation((eventIds, choice) => slotsOf(eventIds, { ...choice, setKind: TierSetKind.FIELD }));
    const players = jest.spyOn(field, 'findPlayersBySportEvents').mockResolvedValue([{ ...row, participantId: 'player-1' }]);
    const teams = jest.spyOn(field, 'findBySportEvents');
    const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents: store.sportEventRepo(), tiers, setSlots, valuations, seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field, eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });

    const byEvent = await service.getEffectiveTiersForSportEvents([event.id], { ...contestSetOf(store, event.id), setKind: TierSetKind.PLAYER });

    expect(byEvent.get(event.id)?.map((group) => group.participants.map((participant) => participant.participantId))).toEqual([['player-1']]);
    expect(players).toHaveBeenCalledWith([event.id]);
    expect(teams).not.toHaveBeenCalled();
  });
});

describe('SportEventTierService pick sheet reads — what a pick change checks a lineup against (#3973)', () => {
  /** The service over the store, with the pick sheet's row reads answered as the adapter answers them. */
  function sheetService(store: InMemorySportEvents, rows: Awaited<ReturnType<SportEventParticipantRepository['findPickSheetRows']>>) {
    const findPickSheetRows = jest.fn(async () => rows);
    const findCheapestOpenRows = jest.fn(async () => rows);
    const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents: store.sportEventRepo(), tiers: store.tierRepo(), setSlots: store.setSlots(), valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS,
      field: { ...store.fieldRepo(), findPickSheetRows, findCheapestOpenRows }, eventGames: store.eventGames(), participants: store.participantRepo(),
      platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });
    return { service, findPickSheetRows, findCheapestOpenRows };
  }

  it('getPickSheet answers the set\'s slot, its tiers with no rows read and its cap', async () => {
    const { store, event } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    const slot = store.tierSetSlotOf(event.id);
    const { service, findPickSheetRows } = sheetService(store, []);

    const sheet = await service.getPickSheet(event.id, contestSetOf(store, event.id), 3);

    expect(sheet.scope).toEqual({ sportEventId: event.id, setKind: TierSetKind.FIELD, sportEventSlotId: slot.id, rosterSize: 3 });
    expect(sheet.tiers.map((tier) => tier.tierNumber)).toEqual([1, 2]);
    expect(sheet.salaryCap).toBeNull();
    expect(findPickSheetRows).not.toHaveBeenCalled();
  });

  it('getPickSheet answers an event holding no set with no slot, no tiers and no cap', async () => {
    const store = new InMemorySportEvents();
    const event = store.addEvent({ status: SportEventStatus.DRAFT });
    const { service } = sheetService(store, []);

    await expect(service.getPickSheet(event.id, { coveredSlotDefinitionIds: ['def-none'], setKind: TierSetKind.FIELD }, 3)).resolves.toEqual({
      scope: { sportEventId: event.id, setKind: TierSetKind.FIELD, sportEventSlotId: null, rosterSize: 3 },
      tiers: [],
      salaryCap: null,
    });
  });

  it('getPickSheetRows reads only the named rows and answers each with its tier and its tier\'s number and price', async () => {
    const { store, event } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    const [first, second] = store.tierRows;
    const { service, findPickSheetRows } = sheetService(store, [
      { id: 'sep-a', participantId: 'p-a', status: SportEventParticipantStatus.ACTIVE, valuation: { sportEventSlotTierId: first.id, price: 40 } },
      { id: 'sep-b', participantId: 'p-b', status: SportEventParticipantStatus.WITHDRAWN, valuation: { sportEventSlotTierId: second.id, price: null } },
      { id: 'sep-c', participantId: 'p-c', status: SportEventParticipantStatus.ACTIVE, valuation: null },
    ]);
    const sheet = await service.getPickSheet(event.id, contestSetOf(store, event.id), 3);

    const rows = await service.getPickSheetRows(sheet, ['sep-a', 'sep-b', 'sep-c']);

    expect(findPickSheetRows).toHaveBeenCalledWith({ ...sheet.scope, ids: ['sep-a', 'sep-b', 'sep-c'] });
    expect(rows).toEqual([
      { sportEventParticipantId: 'sep-a', participantId: 'p-a', status: SportEventParticipantStatus.ACTIVE, sportEventSlotTierId: first.id, tierNumber: 1, price: 40 },
      { sportEventParticipantId: 'sep-b', participantId: 'p-b', status: SportEventParticipantStatus.WITHDRAWN, sportEventSlotTierId: second.id, tierNumber: 2, price: null },
      { sportEventParticipantId: 'sep-c', participantId: 'p-c', status: SportEventParticipantStatus.ACTIVE, sportEventSlotTierId: null, tierNumber: null, price: null },
    ]);
    expect(pickSheetTierGroups(sheet, rows).map((tier) => [tier.tierNumber, tier.participants.map((row) => row.participantId)])).toEqual([[1, ['p-a']], [2, ['p-b']]]);
  });

  it('getCheapestOpenRows asks for the open places\' count of rows, leaving out the entry\'s own', async () => {
    const { store, event } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    const { service, findCheapestOpenRows } = sheetService(store, [
      { id: 'sep-c', participantId: 'p-c', status: SportEventParticipantStatus.ACTIVE, valuation: { sportEventSlotTierId: null, price: 7 } },
    ]);
    const sheet = await service.getPickSheet(event.id, contestSetOf(store, event.id), 3);

    const rows = await service.getCheapestOpenRows(sheet, ['sep-a'], 2);

    expect(findCheapestOpenRows).toHaveBeenCalledWith({ ...sheet.scope, excludingIds: ['sep-a'], limit: 2 });
    expect(rows.map((row) => [row.sportEventParticipantId, row.price])).toEqual([['sep-c', 7]]);
  });
});

describe('SportEventTierService — locked once the event is released (#431)', () => {
  it.each([
    SportEventStatus.SCHEDULED,
    SportEventStatus.IN_PROGRESS,
    SportEventStatus.COMPLETED,
  ])('refuses every tier and price write on a %s event with 409 SPORT_EVENT_TIERS_LOCKED, changing nothing', async (status) => {
    const { store, event, service } = setup(status);
    await store.addTiers(event.id, TWO_TIERS);
    const entry = store.addToField(event.id, 'participant-a', { ranking: 1, seedNumber: 1 });
    const locked = { code: 'SPORT_EVENT_TIERS_LOCKED' };

    await expect(service.replaceTiers({ sportEventId: event.id, admin: ADMIN, tiers: slotTiers(1, 10) })).rejects.toMatchObject(locked);
    await expect(service.replaceTierAssignments({
      sportEventId: event.id,
      admin: ADMIN,
      assignments: [{ sportEventParticipantId: entry.id, tierKey: 'tier-1', tierOrderIndex: 1 }],
    })).rejects.toMatchObject(locked);
    await expect(service.autoAssignTiers({ sportEventId: event.id })).rejects.toMatchObject(locked);
    await expect(service.autoAssignPrices({ sportEventId: event.id })).rejects.toMatchObject(locked);

    expect(store.tierRows).toHaveLength(2);
    expect(store.valuationRows).toEqual([]);
  });

  it('refuses a tier write on an unknown event with 404 EVENT_NOT_FOUND', async () => {
    const { service } = setup();

    await expect(service.autoAssignTiers({ sportEventId: 'missing' }))
      .rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
  });
});

describe('SportEventTierService — the field changing between assignments', () => {
  it('places golfers with no ranking after every ranked golfer when tiering by ranking', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, [TWO_TIERS[0]]);
    store.addToField(event.id, 'p-unranked');
    store.addToField(event.id, 'p-second', { ranking: 2 });
    store.addToField(event.id, 'p-first', { ranking: 1 });

    await service.autoAssignTiers({ sportEventId: event.id });
    const [group] = await tiersNow(service, store, event.id);

    expect(group.participants.map((placement) => placement.participantId)).toEqual(['p-first', 'p-second', 'p-unranked']);
  });

  it('keeps a golfer who withdrew after an earlier assignment in their old tier when tiers are re-run, so picks of them still show in a tier', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS, groupsOf(1));
    const withdrawn = store.addToField(event.id, 'p-withdrawn', { oddsToWin: 2 });
    store.addToField(event.id, 'p-fav', { oddsToWin: 5 });
    store.addToField(event.id, 'p-long', { oddsToWin: 50 });
    await service.autoAssignTiers({ sportEventId: event.id });

    withdrawn.status = SportEventParticipantStatus.WITHDRAWN;
    await service.autoAssignTiers({ sportEventId: event.id });
    const groups = await tiersNow(service, store, event.id);

    expect(groups[0].participants.map((placement) => placement.participantId)).toEqual(['p-withdrawn', 'p-fav']);
    expect(groups[1].participants.map((placement) => placement.participantId)).toEqual(['p-long']);
  });

  it('refuses a hand move of a golfer out of the field to another tier with 409 FIELD_ROW_NOT_IN_FIELD, writing nothing, while a save that lists them where they already are goes through (#3708)', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS, groupsOf(1));
    const withdrawn = store.addToField(event.id, 'p-withdrawn', { oddsToWin: 2 });
    const fav = store.addToField(event.id, 'p-fav', { oddsToWin: 5 });
    await service.autoAssignTiers({ sportEventId: event.id });
    withdrawn.status = SportEventParticipantStatus.WITHDRAWN;
    const before = store.valuationRows.map((row) => ({ ...row }));

    await expect(service.replaceTierAssignments({ sportEventId: event.id, admin: ADMIN, assignments: [{ sportEventParticipantId: withdrawn.id, tierKey: 'tier-2', tierOrderIndex: 0 }] }))
      .rejects.toMatchObject({ code: 'FIELD_ROW_NOT_IN_FIELD' });
    expect(store.valuationRows).toEqual(before);

    await service.replaceTierAssignments({ sportEventId: event.id, admin: ADMIN, assignments: [
      { sportEventParticipantId: withdrawn.id, tierKey: 'tier-1', tierOrderIndex: 0 },
      { sportEventParticipantId: fav.id, tierKey: 'tier-1', tierOrderIndex: 1 },
    ] });
    expect(expectDefined(store.valuationRows.find((row) => row.sportEventParticipantId === fav.id)).sportEventSlotTierId).toBe(store.tierRows[0].id);
  });

  it('counts only the golfers still in the field in a tier\'s size, though a golfer who withdrew keeps their place in the tier (#3708)', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS, groupsOf(2));
    const withdrawn = store.addToField(event.id, 'p-withdrawn', { oddsToWin: 2 });
    store.addToField(event.id, 'p-fav', { oddsToWin: 5 });
    store.addToField(event.id, 'p-long', { oddsToWin: 50 });
    await service.autoAssignTiers({ sportEventId: event.id });

    withdrawn.status = SportEventParticipantStatus.WITHDRAWN;

    expect(await service.tierSizes([{ sportEventId: event.id, ...contestSetOf(store, event.id) }])).toEqual([[1, 1]]);
  });

  it('lists a tier\'s golfers by their order index, with any that have none last', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, [TWO_TIERS[0]]);
    const [tier] = store.tierRows;
    const unordered = store.addToField(event.id, 'p-unordered');
    const second = store.addToField(event.id, 'p-second');
    const first = store.addToField(event.id, 'p-first');
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [
      { sportEventParticipantId: unordered.id, sportEventSlotTierId: tier.id, tierOrderIndex: 3 },
      { sportEventParticipantId: second.id, sportEventSlotTierId: tier.id, tierOrderIndex: 2 },
      { sportEventParticipantId: first.id, sportEventSlotTierId: tier.id, tierOrderIndex: 1 },
    ]);
    // A stored row may hold no order index (the column is nullable); no assignment writes one so.
    expectDefined(store.valuationRows.find((row) => row.sportEventParticipantId === unordered.id)).tierOrderIndex = null;

    const [group] = await tiersNow(service, store, event.id);

    expect(group.participants.map((placement) => placement.participantId)).toEqual(['p-first', 'p-second', 'p-unordered']);
  });

  it('saves a tier list on a field with none of its profile\'s order values, leaving the field where it was rather than refusing (#3287)', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, TWO_TIERS);
    const entry = store.addToField(event.id, 'p-1');
    const [tier1] = store.tierRows;
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier1.id, tierOrderIndex: 1 }]);

    await service.replaceTiers({ sportEventId: event.id, admin: ADMIN, tiers: slotTiers(1, 10) });
    const groups = await tiersNow(service, store, event.id);

    expect(groups.map((group) => [group.tierKey, group.participants.map((p) => p.participantId)])).toEqual([['tier-1', ['p-1']]]);
  });

  it('prices nothing and writes nothing when the event has no active golfer', async () => {
    const { store, event, service } = setup();
    store.addToField(event.id, 'p-withdrawn', { seedNumber: 1, status: SportEventParticipantStatus.WITHDRAWN });

    await service.autoAssignPrices({ sportEventId: event.id });

    expect(await valuationsNow(service, store, event.id)).toEqual([]);
    expect(store.valuationRows).toEqual([]);
  });
});

describe('SportEventTierService — a set on each slot a tiered or budget template lists (#2044)', () => {
  /**
   * A three-slot knockout event: a play-in no tiered or budget template lists, then a round of 64
   * and a round of 32 that one does. Twelve teams, p-01 the shortest odds.
   */
  /** A lock still ahead of every test's clock. */
  const LOCK_AHEAD = new Date('2099-01-01T00:00:00.000Z');

  async function knockout(status: SportEventStatus = SportEventStatus.DRAFT) {
    const store = new InMemorySportEvents();
    const event = store.addEvent({ status });
    const [playIn, roundOf64, roundOf32] = store.addRoundSlots(event.id, [
      { slotKind: SlotKind.PLAY_IN, slotDefinitionId: 'def-play-in', locksAt: LOCK_AHEAD },
      { slotKind: SlotKind.ROUND_OF_64, slotDefinitionId: 'def-r64', locksAt: LOCK_AHEAD },
      { slotKind: SlotKind.ROUND_OF_32, slotDefinitionId: 'def-r32', locksAt: LOCK_AHEAD },
    ]);
    // A tiered template a contest may start at either round with (one slot), so each holds a set.
    store.tierSetTemplates = [{ templateId: 'tiered', coverageMode: TemplateCoverageMode.ONE_SLOT, slotDefinitionIds: ['def-r64', 'def-r32'] }];
    const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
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
    await service.createDefaultTiers({ id: event.sportLeagueId, platformTierProfileId: IN_MEMORY_PLATFORM_TIER_PROFILE_ID }, [event.id]);
    addFieldByOdds(store, event.id, 12);
    // A slot's lock passing fixes its set (#3078); the feed calling it under way does not.
    const startSlot = (seasonSlotId: string) => Object.assign(store.seasonSlots.find((slot) => slot.id === seasonSlotId) as object, { locksAt: new Date(Date.now() - 60_000) });
    return { store, event, service, playIn, roundOf64, roundOf32, startSlot };
  }

  const placed = (groups: ReadonlyArray<{ participants: readonly unknown[] }>) => groups.reduce((sum, group) => sum + group.participants.length, 0);

  it('gives every listed slot the default tiers and the play-in none, answering the round of 64 as the event\'s tier-set slot', async () => {
    const { store, event, roundOf64, roundOf32 } = await knockout();

    expect(store.tierSlotsOf(event.id).map((slot) => [slot.seasonSlotId, slot.holdsTierSet, slot.isTierSetSlot])).toEqual([
      [expect.any(String), false, false], [roundOf64, true, true], [roundOf32, true, false],
    ]);
    expect(new Set(store.tierRows.map((tier) => store.tierSlotsOf(event.id).find((slot) => slot.id === tier.sportEventSlotId)?.seasonSlotId))).toEqual(new Set([roundOf64, roundOf32]));
  });

  it('tiers the round of 32 from the teams that lost no decided round of 64 game, with a team on a bye and both teams of an unplayed game still in, leaving the round of 64\'s set as it was', async () => {
    const { store, event, service, roundOf64, roundOf32 } = await knockout();
    await service.autoAssignTiers({ sportEventId: event.id });
    const rowOf = (participantId: string) => expectDefined(store.field.find((row) => row.participantId === participantId), participantId).id;
    const game = (matchNumber: number, home: string, away: string, outcome: { winnerSide: MatchSide } | null) => legacyMatch({
      id: `r64-${String(matchNumber)}`, sportEventId: event.id, roundNumber: 2, matchNumber, slot: roundSlot(SlotKind.ROUND_OF_64, { seasonSlotId: roundOf64 }),
      homeSportEventParticipantId: rowOf(home), awaySportEventParticipantId: rowOf(away),
      ...(outcome === null ? {} : { status: MatchStatus.COMPLETED, winnerSide: outcome.winnerSide }),
    });
    // p-02 and p-05 lose; p-03 and p-04 have not played; every other team waits on a bye.
    store.matchRows.push(
      game(1, 'p-11', 'p-02', { winnerSide: MatchSide.HOME }),
      game(2, 'p-05', 'p-08', { winnerSide: MatchSide.AWAY }),
      game(3, 'p-03', 'p-04', null),
    );

    await service.autoAssignTiers({ sportEventId: event.id, seasonSlotId: roundOf32 });
    const later = await tiersNow(service, store, event.id, roundOf32);

    const tiered = later.flatMap((group) => group.participants.map((placement) => placement.participantId)).sort();
    expect([tiered, placed(await tiersNow(service, store, event.id, roundOf64))]).toEqual([
      ['p-01', 'p-03', 'p-04', 'p-06', 'p-07', 'p-08', 'p-09', 'p-10', 'p-11', 'p-12'], 12,
    ]);
  });

  it('prices a later slot over the teams still in going into it, leaving out one knocked out before it', async () => {
    const { store, event, service, roundOf64, roundOf32 } = await knockout();
    const rowOf = (participantId: string) => expectDefined(store.field.find((row) => row.participantId === participantId), participantId).id;
    store.matchRows.push(legacyMatch({
      id: 'r64-1', sportEventId: event.id, roundNumber: 2, matchNumber: 1, slot: roundSlot(SlotKind.ROUND_OF_64, { seasonSlotId: roundOf64 }),
      homeSportEventParticipantId: rowOf('p-11'), awaySportEventParticipantId: rowOf('p-02'), status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME,
    }));
    await service.autoAssignPrices({ sportEventId: event.id, seasonSlotId: roundOf64 });
    await service.autoAssignPrices({ sportEventId: event.id, seasonSlotId: roundOf32 });

    const pricesIn = (seasonSlotId: string) => {
      const slot = store.tierSlotsOf(event.id).find((each) => each.seasonSlotId === seasonSlotId);
      return store.priceRows.filter((row) => row.sportEventSlotId === slot?.id && row.rosterSize === 3).map((row) => row.price);
    };
    expect([pricesIn(roundOf64).length, pricesIn(roundOf32).length]).toEqual([12, 11]);
    // Each round's own field is cut into the three bands, so the price of the best left falls on fewer teams.
    expect([Math.max(...pricesIn(roundOf32)), Math.min(...pricesIn(roundOf32))]).toEqual([26_900, 8_600]);
  });

  it('refuses to price the play-in, which holds no set, with 409 SLOT_HOLDS_NO_TIER_SET', async () => {
    const { event, service, playIn } = await knockout();

    await expect(service.autoAssignPrices({ sportEventId: event.id, seasonSlotId: playIn })).rejects.toMatchObject({ code: 'SLOT_HOLDS_NO_TIER_SET' });
  });

  it('keeps a later slot\'s set open once the event is released, until that slot\'s lock passes (#3043, #3078)', async () => {
    const { store, event, service, roundOf64, roundOf32, startSlot } = await knockout(SportEventStatus.SCHEDULED);

    await expect(service.autoAssignTiers({ sportEventId: event.id, seasonSlotId: roundOf64 })).rejects.toMatchObject({ code: 'SPORT_EVENT_TIERS_LOCKED' });
    await service.autoAssignTiers({ sportEventId: event.id, seasonSlotId: roundOf32 });
    expect(placed(await tiersNow(service, store, event.id, roundOf32))).toBe(12);
    startSlot(roundOf32);
    await expect(service.autoAssignPrices({ sportEventId: event.id, seasonSlotId: roundOf32 })).rejects.toMatchObject({ code: 'SPORT_EVENT_TIERS_LOCKED' });
  });

  it('refuses a write on the play-in with 409 SLOT_HOLDS_NO_TIER_SET, and on a Season slot the event is not played in with 404 SPORT_EVENT_SLOT_NOT_FOUND', async () => {
    const { event, service, playIn } = await knockout();

    await expect(service.replaceTiers({ sportEventId: event.id, admin: ADMIN, seasonSlotId: playIn, tiers: slotTiers(2, 10) })).rejects.toMatchObject({ code: 'SLOT_HOLDS_NO_TIER_SET' });
    await expect(service.autoAssignTiers({ sportEventId: event.id, seasonSlotId: 'season-slot-elsewhere' })).rejects.toMatchObject({ code: 'SPORT_EVENT_SLOT_NOT_FOUND' });
  });

  it('values a released event\'s later slot from each field sync, reporting the locked tier-set slot', async () => {
    const { store, event, service, roundOf32 } = await knockout(SportEventStatus.SCHEDULED);

    const outcome = await service.valueSyncedField(event.id);

    expect(outcome).toEqual({ outcome: 'SKIPPED', reason: 'LOCKED' });
    expect([placed(await tiersNow(service, store, event.id, roundOf32)), store.tierSlotsOf(event.id).find((slot) => slot.seasonSlotId === roundOf32)?.salaryCap]).toEqual([12, STANDARD_PRICING.budget]);
  });

  it('reads a contest\'s set from the first slot it covers holding one, so a round-of-32 contest sees the round of 32\'s tiers', async () => {
    const { store, event, service, roundOf32 } = await knockout();
    await service.autoAssignTiers({ sportEventId: event.id, seasonSlotId: roundOf32 });

    const field = await store.fieldRepo().findBySportEvent(event.id);
    const covering = { coveredSlotDefinitionIds: ['def-play-in', 'def-r32'], setKind: TierSetKind.FIELD };

    const room = await service.roomPickSet(event.id, field, covering, 3);
    const preview = await service.previewPickSet(event.id, field, 3);

    expect([room.valuations.length, preview.valuations.length, store.valuationRows.length]).toEqual([12, 0, 12]);
  });

  it('reads no set for a contest that picks from none: an empty room set and pick sheet, on an event whose set is built (#4080)', async () => {
    const { store, event, service } = setup();
    await store.addTiers(event.id, [TWO_TIERS[0]]);
    const [tier] = store.tierRows;
    const entry = store.addToField(event.id, 'p-1');
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [{ sportEventParticipantId: entry.id, sportEventSlotTierId: tier.id, tierOrderIndex: 1 }]);
    const field = await store.fieldRepo().findBySportEvent(event.id);
    const findTiers = jest.spyOn(store.tierRepo(), 'findBySlot');

    const room = await service.roomPickSet(event.id, field, null, 3);
    const sheet = await service.getPickSheet(event.id, null, 3);

    expect(room).toEqual({ tiers: [], valuations: [], salaryCap: null });
    expect([sheet.scope.sportEventSlotId, sheet.tiers, sheet.salaryCap]).toEqual([null, [], null]);
    expect(findTiers).not.toHaveBeenCalled();
  });

  it('counts the tiers of the first slot a contest covers holding a set, the event\'s own set when it covers none, and none for an event with no player set or no slot, reading no tier rows (#3988)', async () => {
    const { store, event, service, roundOf32 } = await knockout();
    await service.replaceTiers({ sportEventId: event.id, admin: ADMIN, seasonSlotId: roundOf32, tiers: slotTiers(2, 10) });
    const tiers = store.tierRepo();
    const setSlots = store.setSlots();
    const tierRowReads = [jest.spyOn(tiers, 'findBySlot'), jest.spyOn(tiers, 'findBySlots'), jest.spyOn(setSlots, 'findTierSlots')];
    const sportEvents = store.sportEventRepo();
    const countTiers = jest.spyOn(sportEvents, 'countTiers');
    const counting = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents, tiers, setSlots, valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field: store.fieldRepo(), eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });
    const slotless = store.addEvent({ status: SportEventStatus.DRAFT });
    const countCovering = (...coveredSlotDefinitionIds: string[]) => counting.countTiersOfSet(event.id, { coveredSlotDefinitionIds, setKind: TierSetKind.FIELD });

    // The play-in holds no set, so it is passed over; the round of 64, the event's own, keeps its league's six tiers.
    expect([await countCovering('def-play-in', 'def-r32'), await countCovering('def-r64', 'def-r32')]).toEqual([2, 6]);
    expect(await countCovering('def-play-in')).toBe(6);
    expect(await counting.countTiersOfSet(event.id, { coveredSlotDefinitionIds: ['def-r32'], setKind: TierSetKind.PLAYER })).toBe(0);
    expect(await counting.countTiersOfSet(slotless.id, { coveredSlotDefinitionIds: ['def-r32'], setKind: TierSetKind.FIELD })).toBe(0);
    for (const read of tierRowReads) expect(read).not.toHaveBeenCalled();

    // Asked together (#4159), each set answers in its own place from one read of the slots and one count.
    const reads = [jest.spyOn(setSlots, 'findSetSlotOfEach'), countTiers];
    for (const read of reads) read.mockClear();
    const asks = [['def-play-in', 'def-r32'], ['def-r64'], ['def-r32']].map((coveredSlotDefinitionIds, index) => ({ sportEventId: index === 1 ? slotless.id : event.id, choice: { coveredSlotDefinitionIds, setKind: TierSetKind.FIELD } }));
    expect(await counting.countTiersOfSets(asks)).toEqual([2, 0, 2]);
    for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
  });

  it('answers each setup\'s set with how many each tier holds and whether it is priced, in one read of the slots, one count of the tiers and one of who is placed, no tiers and no price where the event has no such set, and reads nothing for no ask (#4378)', async () => {
    const { store, event, service, roundOf32 } = await knockout();
    await service.replaceTiers({ sportEventId: event.id, admin: ADMIN, seasonSlotId: roundOf32, tiers: slotTiers(2, 10) });
    const tiers = store.tierRepo();
    const setSlots = store.setSlots();
    const sportEvents = store.sportEventRepo();
    const reads = [jest.spyOn(setSlots, 'findSetSlotOfEach'), jest.spyOn(sportEvents, 'countTiers'), jest.spyOn(tiers, 'countValuations')];
    const asking = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents, tiers, setSlots, valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field: store.fieldRepo(), eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });
    const ask = (setKind: TierSetKind, ...coveredSlotDefinitionIds: string[]) => ({ sportEventId: event.id, coveredSlotDefinitionIds, setKind });
    const asks = [ask(TierSetKind.PLAYER, 'def-r32'), ask(TierSetKind.FIELD, 'def-r32'), ask(TierSetKind.FIELD, 'def-r64')];

    expect(await asking.contestSets([])).toEqual([]);
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    const sets = await asking.contestSets(asks);

    const caps = await service.salaryCaps([event.id], { coveredSlotDefinitionIds: ['def-r64'], setKind: TierSetKind.FIELD });
    expect(sets.map((set) => set.ask)).toEqual(asks);
    expect(sets.map((set) => set.tierSizes.length)).toEqual([0, 2, 6]);
    expect(await service.tierSizes(asks)).toEqual(sets.map((set) => set.tierSizes));
    expect(await service.salaryCapOfEach(asks)).toEqual([null, null, caps.get(event.id) ?? null]);
    expect([sets.at(0)?.isPriced, sets.at(2)?.isPriced]).toEqual([false, caps.has(event.id)]);
    for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('SportEventTierService slot route reads (#3988)', () => {
  it('names the event slot played in a Season slot without reading the event\'s slots, and refuses a Season slot of another event with 404 SPORT_EVENT_SLOT_NOT_FOUND', async () => {
    const { store, event } = setup();
    const elsewhere = store.addSlottedEvent({ status: SportEventStatus.DRAFT });
    const slot = store.tierSetSlotOf(event.id);
    const tiers = store.tierRepo();
    const setSlots = store.setSlots();
    const listReads = [jest.spyOn(setSlots, 'findTierSlots'), jest.spyOn(setSlots, 'findSetSlotOfEach'), jest.spyOn(setSlots, 'findContestSetSlots')];
    const service = new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring,
      now: () => new Date(), sportEvents: store.sportEventRepo(), tiers, setSlots, valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field: store.fieldRepo(), eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo() });
    const notPlayed = { code: 'SPORT_EVENT_SLOT_NOT_FOUND' };

    await expect(service.requirePlayedInSlot(event.id, slot.seasonSlotId)).resolves.toBe(slot.id);
    await expect(service.requirePlayedInSlot(elsewhere.id, slot.seasonSlotId)).rejects.toMatchObject(notPlayed);
    await expect(service.listTiers(elsewhere.id, { seasonSlotId: slot.seasonSlotId })).rejects.toMatchObject(notPlayed);
    for (const read of listReads) expect(read).not.toHaveBeenCalled();
  });
});

describe('seasonPoolValues (#3075)', () => {
  const setSlot = (id: string) => ({ id, sportEventId: 'event-1', seasonSlotId: `season-${id}`, salaryCap: null });
  const valuedTeams = [{ participantId: 'team-a', tiered: true, priced: true }, { participantId: 'team-b', tiered: true, priced: false }];

  function readsOver(chosen: ReturnType<typeof setSlot> | undefined, rows: typeof valuedTeams = valuedTeams) {
    const findSetSlotOfEach = jest.fn(async (asks: readonly ContestSetAsk[]) => asks.map(() => chosen));
    const findSeasonPoolRows = jest.fn(async (slotIds: readonly string[]) => new Map(slotIds.map((slotId) => [slotId, { sportLeagueSeasonId: 'season-1', rows }])));
    const findSeasonTeamParticipantIds = jest.fn(async (seasonIds: readonly string[]) => new Map(seasonIds.map((seasonId) => [seasonId, rows.map((row) => row.participantId)])));
    return { reads: { setSlots: { findSetSlotOfEach }, valuations: { findSeasonPoolRows }, seasonTeams: { findSeasonTeamParticipantIds } }, findSetSlotOfEach, findSeasonPoolRows, findSeasonTeamParticipantIds };
  }

  it('asks which slot holds the set each request picks from, by what it covers, reads the one slot named, and answers each request with its own: valued for tiered, not for budget where a team holds no price', async () => {
    const { reads, findSetSlotOfEach, findSeasonPoolRows, findSeasonTeamParticipantIds } = readsOver(setSlot('slot-1'));
    const tiered = { sportEventId: 'event-1', coveredSlotDefinitionIds: ['matchday-1', 'matchday-2'], typeDefinition: typeDefinitionOf(ContestType.TIERED) };
    const budget = { sportEventId: 'event-1', coveredSlotDefinitionIds: ['matchday-1', 'matchday-2'], typeDefinition: typeDefinitionOf(ContestType.BUDGET_PICK) };

    const answers = await seasonPoolValues(reads, [tiered, budget]);

    const ask = { sportEventId: 'event-1', coveredSlotDefinitionIds: ['matchday-1', 'matchday-2'], setKind: TierSetKind.FIELD };
    expect(findSetSlotOfEach.mock.calls).toEqual([[[ask, ask]]]);
    expect(findSeasonPoolRows.mock.calls).toEqual([[['slot-1']]]);
    expect(findSeasonTeamParticipantIds.mock.calls).toEqual([[['season-1']]]);
    expect(answers).toEqual([
      { request: tiered, valued: true, unvaluedParticipantIds: [], outsideSeasonParticipantIds: [] },
      { request: budget, valued: false, unvaluedParticipantIds: ['team-b'], outsideSeasonParticipantIds: [] },
    ]);
  });

  it('answers not valued for an event holding no set to pick from, and reads nothing for no request', async () => {
    const { reads, findSetSlotOfEach } = readsOver(undefined);
    const request = { sportEventId: 'event-1', coveredSlotDefinitionIds: ['matchday-1'], typeDefinition: typeDefinitionOf(ContestType.TIERED) };

    await expect(seasonPoolValues(reads, [request])).resolves.toEqual([{ request, valued: false, unvaluedParticipantIds: [], outsideSeasonParticipantIds: [] }]);
    await expect(seasonPoolValues(reads, [])).resolves.toEqual([]);
    expect(findSetSlotOfEach).toHaveBeenCalledTimes(1);
  });

  it('answers not valued for a Season holding no teams, a league of players, whose pool would be empty', async () => {
    const { reads } = readsOver(setSlot('slot-1'), []);
    const request = { sportEventId: 'event-1', coveredSlotDefinitionIds: ['matchday-1'], typeDefinition: typeDefinitionOf(ContestType.TIERED) };

    await expect(seasonPoolValues(reads, [request])).resolves.toEqual([{ request, valued: false, unvaluedParticipantIds: [], outsideSeasonParticipantIds: [] }]);
  });
});
