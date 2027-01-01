/**
 * Budget prices by number of picks (#4428), through the real routes against real Postgres: one
 * field of 14 priced by the pricing route, and contests of three and four picks on it, each entry
 * held to the salary cap at the prices of its own contest's number of picks.
 */
import { ContestStatus, ContestType, SportEventStatus } from '@poolmaster/shared/domain';
import { SelectionStateResponseSchema, SportEventParticipantListResponseSchema } from '@poolmaster/shared/dto';
import { expectDefined } from '../../support/expect-defined';
import { contestOnEvents, contestTemplateId, entrySlotIdsOfRow, entrySlotsCreate } from '../../support/contest-rows';
import { tierSetSlotRoute } from '../../support/event-tier-sets';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { TEST_SCORING, newScoringConfigurationId } from '../../support/scoring-configuration';
import { authHeaders, cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders } from '../helpers';
import { okBody, seedEventWithField, seedLeagueWithTeams } from '../list-route-seeds';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A released field of 14 ranked 1 to 14, best first, priced through the root admin's route. */
async function pricedField() {
  const prisma = getPrisma();
  const admin = await createTestUser({ isRootAdmin: true });
  const { event, field } = await seedEventWithField(14, { status: SportEventStatus.DRAFT });
  for (const [index, row] of field.entries()) await prisma.sportEventParticipant.update({ where: { id: row.id }, data: { ranking: index + 1 } });
  const priced = await getApp().inject({ method: 'POST', url: await tierSetSlotRoute(prisma, event.id, 'prices/auto-assign'), headers: withoutJsonBodyHeaders(admin.headers) });
  okBody(priced, SportEventParticipantListResponseSchema);
  await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
  return { event, placeIds: field.map((row) => row.id) };
}

/** An open budget contest of `rosterSize` picks on the event, and its one team's entry: `submitPlaces` picks those places of the field's order and submits them. */
async function budgetContest(sportEventId: string, placeIds: readonly string[], rosterSize: number) {
  const prisma = getPrisma();
  const { league, squads, suffix } = await seedLeagueWithTeams(1);
  const squad = expectDefined(squads[0]);
  const owner = await prisma.user.findUniqueOrThrow({ where: { id: squad.createdBy } });
  const headers = authHeaders(owner.id, owner.email);
  const contest = await prisma.contest.create({
    data: { leagueId: league.id, ...(await contestOnEvents(prisma, [sportEventId])), name: `Bands ${suffix}`, status: ContestStatus.OPEN, contestType: ContestType.BUDGET_PICK },
  });
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      scoringConfigurationId: await newScoringConfigurationId(prisma, TEST_SCORING),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.BUDGET_PICK, rosterSize, countedScores: rosterSize }),
    },
  });
  const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'First', slots: await entrySlotsCreate(prisma, contest.id) } });
  const [entrySlotId] = await entrySlotIdsOfRow(prisma, contest.id);
  const pricesInOrder = async () => {
    const room = okBody(await getApp().inject({ method: 'GET', url: `/api/v1/selections/${contest.id}?entryId=${entry.id}`, headers: withoutJsonBodyHeaders(headers) }), SelectionStateResponseSchema);
    const priceOf = new Map(expectDefined(room.selectionGroups).flatMap((group) => group.participants).map((row) => [row.sportEventParticipantId, row.price]));
    return placeIds.map((id) => priceOf.get(id));
  };
  const submitPlaces = async (places: readonly number[]) => {
    await prisma.contestEntryPick.deleteMany({ where: { entryId: entry.id } });
    await prisma.contestEntryPick.createMany({ data: places.map((place, index) => ({ entryId: entry.id, sportEventParticipantId: expectDefined(placeIds[place - 1]), lineupSlot: index + 1 })) });
    return getApp().inject({ method: 'POST', url: `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${entrySlotId}/submit`, headers: withoutJsonBodyHeaders(headers) });
  };
  return { pricesInOrder, submitPlaces };
}

describe('budget prices by number of picks (#4428)', () => {
  it('refuses a three-pick entry of the top three of a field of 14 with 409 ENTRY_OVER_BUDGET, and takes places 1, 7 and 14', async () => {
    const { event, placeIds } = await pricedField();
    const { submitPlaces } = await budgetContest(event.id, placeIds, 3);

    const favorites = await submitPlaces([1, 2, 3]);
    expect([favorites.statusCode, favorites.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ENTRY_OVER_BUDGET']);
    const spread = await submitPlaces([1, 7, 14]);
    expect([spread.statusCode, spread.statusCode === 200 ? '' : spread.body]).toEqual([200, '']);
  });

  it('shows a three-pick and a four-pick contest on one event each its own prices, the favorite dearer where there are fewer picks', async () => {
    const { event, placeIds } = await pricedField();
    const three = await budgetContest(event.id, placeIds, 3);
    const four = await budgetContest(event.id, placeIds, 4);

    const [forThree, forFour] = [await three.pricesInOrder(), await four.pricesInOrder()];

    expect(forThree).toEqual([27_900, 24_100, 20_900, 18_400, 16_500, 14_900, 13_300, 12_300, 11_500, 10_800, 10_200, 9_600, 9_000, 8_500]);
    expect(forFour).toHaveLength(14);
    expect(expectDefined(forFour[0])).toBeLessThan(27_900);
    expect(forFour.every((price) => typeof price === 'number' && price > 0)).toBe(true);
  });
});
