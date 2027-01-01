/**
 * A contest starting at a later slot of its event is checked against the set it picks from (#4416):
 * the tiers and prices of the slots it covers, never those of an earlier slot its template also
 * lists. One golf event played over two slots, each with a set of its own.
 */
import { randomUUID } from 'node:crypto';
import { ContestOpening, ContestOpeningReason, ContestType, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { ContestOfferingListResponseSchema } from '@poolmaster/shared/dto';
import { expectDefined } from '../../support/expect-defined';
import { cleanupTestData, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, get, okBody, seedLeagueWithTeams } from '../list-route-seeds';
import { makeSeasonCurrent } from '../../support/current-season';
import { createEventOnRoundSlots, freshEventEdition } from '../../support/event-edition';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { defineTiersByHand, valueByHand } from '../../support/event-tier-sets';
import { priceTierSetIn, standardPricingIn } from '../../support/budget-pricing';
import { newTemplateScoringConfigurationId, TEST_SCORING } from '../../support/scoring-configuration';
import { newTemplateRulesConfigurationId, testRules } from '../../support/rules-configuration';

// No mocks.

const TEMPLATE_KEY = 'later-start-set';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());
// The setup holds its sports league, which the cleanup would otherwise empty; a contest made from it lets go of it first.
afterEach(async () => {
  const ours = { templateKey: { startsWith: TEMPLATE_KEY } };
  await getPrisma().contestConfiguration.deleteMany({ where: { template: ours } });
  await getPrisma().contestConfigTemplate.deleteMany({ where: ours });
});

/** A response's status, with its error code when it is not `success`. */
const outcomeOf = (response: Awaited<ReturnType<typeof get>>, success: number) => (
  response.statusCode === success ? [success] : [response.statusCode, response.json<{ error: { code: string } }>().error.code]);

/** An event over two slots with four golfers, and a setup of `contestType` that may start at either. */
async function twoSlotEvent(contestType: typeof ContestType.TIERED | typeof ContestType.BUDGET_PICK) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Two Slot Tour ${suffix}` });
  const edition = await freshEventEdition(prisma, { sport: Sport.GOLF, sportLeagueId: sportLeague.id });
  const start = Date.now() + 30 * DAY;
  const { event, eventSlotIds } = await createEventOnRoundSlots(prisma, { ...edition, name: `Two Slot Open ${suffix}`, status: SportEventStatus.SCHEDULED }, [
    { slotKind: 'SEMIFINAL', startsAt: new Date(start) },
    { slotKind: 'FINAL', startsAt: new Date(start + 7 * DAY) },
  ], { isTestData: false });
  await makeSeasonCurrent(prisma, event.sportLeagueId, event.sportLeagueSeasonId);
  const rows = await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
  const [first, later] = eventSlotIds.map((id) => ({ id, sportEventId: event.id, seasonSlotId: expectDefined(rows.find((row) => row.id === id)).sportLeagueSeasonCompetitionSlotId }));
  const template = await prisma.contestConfigTemplate.create({
    data: {
      scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, TEST_SCORING),
      rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, testRules(contestType)),
      sportLeagueId: event.sportLeagueId,
      coverageMode: 'ONE_SLOT',
      contestType,
      templateKey: `${TEMPLATE_KEY}-${suffix}`,
      name: 'Either slot',
      description: 'A later-start fixture.',
      sortOrder: 0,
      slots: { create: rows.map((row) => ({ sportLeagueCompetitionSlotId: row.seasonSlot.sportLeagueCompetitionSlotId })) },
    },
  });
  const field: Array<{ id: string }> = [];
  for (let index = 0; index < 4; index += 1) {
    const golfer = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: event.sportLeagueId, name: `Golfer ${suffix} ${String(index)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' } });
    field.push(await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id } }));
  }
  const { league, commissioner } = await seedLeagueWithTeams(0);
  type Slot = NonNullable<typeof first>;

  /** Deals the field round `tiers` tiers of the slot's set. */
  const tier = async (slot: Slot, tiers: number) => {
    const keys = Array.from({ length: tiers }, (_, index) => `T${String(index + 1)}`);
    await defineTiersByHand(prisma, slot, keys.map((tierKey, index) => ({ tierKey, tierNumber: index + 1 })));
    await valueByHand(prisma, slot, field.map((row, index) => ({ sportEventParticipantId: row.id, tierKey: keys[index % tiers], tierOrderIndex: Math.floor(index / tiers) + 1 })));
  };
  /** Prices the slot's set, every golfer at `price`, under the standard $50,000 cap. */
  const price = async (slot: Slot, each: number) => {
    await priceTierSetIn(prisma, slot.id, await standardPricingIn(prisma));
    await valueByHand(prisma, slot, field.map((row) => ({ sportEventParticipantId: row.id, price: each })));
  };
  /** The setup as Create contest is offered it at the slot. */
  const offeredAt = async (slot: Slot) => {
    const { offerings } = okBody(await get(`/api/v1/leagues/${league.id}/contest-management/offerings?sportEventId=${event.id}`, commissioner), ContestOfferingListResponseSchema);
    return expectDefined(offerings.find((offering) => offering.templateId === template.id && offering.startingSlotId === slot.seasonSlotId));
  };
  /** Creates a contest of the setup starting at the slot; answers its status and any refusal's code. */
  const createAt = async (slot: Slot, configuration?: Record<string, unknown>) => {
    const response = await getApp().inject({
      method: 'POST', url: `/api/v1/leagues/${league.id}/contests/`, headers: commissioner.headers,
      payload: { name: `At ${slot.id.slice(0, 8)}`, contestType, templateId: template.id, sportEventIds: [event.id], startingSlotId: slot.seasonSlotId, ...(configuration !== undefined && { configuration }) },
    });
    return outcomeOf(response, 201);
  };
  /** Moves the league's one contest to start at the slot, as Change event does; answers its status and any refusal's code. */
  const moveTo = async (slot: Slot) => {
    const contest = await prisma.contest.findFirstOrThrow({ where: { leagueId: league.id }, select: { id: true } });
    const response = await getApp().inject({
      method: 'PUT', url: `/api/v1/leagues/${league.id}/contest-management/contests/${contest.id}/coverage`, headers: commissioner.headers,
      payload: { sportEventIds: [event.id], startingSlotId: slot.seasonSlotId },
    });
    return outcomeOf(response, 200);
  };
  return { first: expectDefined(first), later: expectDefined(later), tier, price, offeredAt, createAt, moveTo };
}

describe('a contest starting at the later of its event\'s two slots', () => {
  it('takes the picks per tier its own set allows, though the first slot\'s smaller tiers would not, and is refused more than its own tiers hold', async () => {
    const { first, later, tier, offeredAt, createAt } = await twoSlotEvent(ContestType.TIERED);
    await tier(first, 4);
    await tier(later, 2);
    const twoPerTier = { ...testRules(ContestType.TIERED), picksPerTier: 2, maxEntriesPerSquad: 1 };

    expect((await offeredAt(later)).tierSet?.tieredRosterChoices.map((choice) => choice.picksPerTier)).toContain(2);
    expect(await createAt(later, twoPerTier)).toEqual([201]);
    expect(await createAt(first, twoPerTier)).toEqual([422, 'CONTEST_TIER_FIELD_OUT_OF_RANGE']);
  });

  it('waits for its own slot\'s prices as a budget contest, offered as FIELD_NOT_PRICED and refused with 409, though the first slot is priced', async () => {
    const { first, later, price, offeredAt, createAt } = await twoSlotEvent(ContestType.BUDGET_PICK);
    await price(first, 9_000);

    const offered = await offeredAt(later);
    expect([offered.opening, offered.openingReason]).toEqual([ContestOpening.NOT_YET, ContestOpeningReason.FIELD_NOT_PRICED]);
    expect(await createAt(later)).toEqual([409, 'CONTEST_EVENT_NOT_PRICED']);
    expect(await createAt(first)).toEqual([201]);
  });

  it('has its budget roster checked against its own slot\'s prices, refused when nobody there fits the cap though the first slot\'s golfers would', async () => {
    const { first, later, price, createAt } = await twoSlotEvent(ContestType.BUDGET_PICK);
    await price(first, 9_000);
    await price(later, 60_000);

    expect(await createAt(later)).toEqual([409, 'CONTEST_BUDGET_UNFILLABLE']);
    expect(await createAt(first)).toEqual([201]);
  });

  it('is refused as a budget contest moved there by Change event while that slot has no prices, and moved once it has them', async () => {
    const { first, later, price, createAt, moveTo } = await twoSlotEvent(ContestType.BUDGET_PICK);
    await price(first, 9_000);
    expect(await createAt(first)).toEqual([201]);

    expect(await moveTo(later)).toEqual([409, 'CONTEST_EVENT_NOT_PRICED']);
    await price(later, 9_000);
    expect(await moveTo(later)).toEqual([200]);
  });
});
