import { compareSlotDefinitions } from '@poolmaster/shared/domain';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import {
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchGameRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
  PrismaSportEventSlotParticipantValuationRepository,
  PrismaPlayerTierSetRepository,
  PrismaSportEventSlotTierRepository,
} from '../../../packages/core-api/src/adapters';
import { createContestSportEventReader } from '../../../packages/core-api/src/modules/contest-management/contest-sport-event-reader';
import { EventGamesReader } from '../../../packages/core-api/src/modules/events/event-games-reader';
import { PrismaBracketSeatRepository } from '../../../packages/core-api/src/adapters/prisma-bracket-seat-repository';
import { fixtureSeasonId, seasonSlotOfDefinition } from '../../support/event-edition';
import { createEventOnSlots } from '../../support/slotted-events';
import { uniqueTestSlotLabel } from '../../support/test-slots';

// Contest creation's event reads against real Postgres (#2241): a soccer tournament's sweepstake is
// drawn before the group stage, when the event has its rounds, one per slot, and no knockout game
// yet. Its knockout rounds are counted from those rounds' slots, so the draw's round values fit,
// and knockout round points take the event, its bracket checked as the sync places its games.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

function reader() {
  const prisma = getAppPrisma();
  return createContestSportEventReader({
    sportEvents: new PrismaSportEventRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    tiers: new PrismaSportEventSlotTierRepository(prisma),
    valuations: new PrismaSportEventSlotParticipantValuationRepository(prisma),
    playerSets: new PrismaPlayerTierSetRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    eventGames: new EventGamesReader({ matches: new PrismaSportEventRoundMatchRepository(prisma), games: new PrismaSportEventRoundMatchGameRepository(prisma) }),
    rounds: new PrismaSportEventRoundRepository(prisma),
    seats: new PrismaBracketSeatRepository(prisma),
  });
}

/** A World Cup event in every slot of the tournament's competition, a round per slot in play order, with no games. */
async function worldCupBeforeTheGroupStage() {
  const prisma = getPrisma();
  const league = await prisma.sportLeague.findFirstOrThrow({ where: { urlSegment: 'world-cup' }, select: { id: true } });
  const edition = { sportLeagueId: league.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, league.id, 2098) };
  const definitions = (await prisma.sportLeagueCompetitionSlot.findMany({
    where: { sportLeagueId: league.id },
    select: { id: true, slotKind: true, weekNumber: true, key: true },
  })).sort(compareSlotDefinitions);
  const seasonSlotIds: string[] = [];
  for (const [index, definition] of definitions.entries()) {
    seasonSlotIds.push(await seasonSlotOfDefinition(prisma, edition, definition.id, {
      isTestData: true, label: uniqueTestSlotLabel(), dates: { startsAt: new Date(Date.UTC(2098, 5, 11 + index * 4, 16)), endsAt: null },
    }));
  }
  const event = await createEventOnSlots(prisma, { ...edition, name: 'Reader World Cup', seasonSlotIds, rounds: definitions.length });
  return { event, definitions };
}

describe('createContestSportEventReader over a soccer tournament before its group stage (#2241)', () => {
  it('lets knockout round points take the event while its knockout has no games, and a bracket still waits for its games', async () => {
    const { event } = await worldCupBeforeTheGroupStage();

    await expect(reader().findKnockoutProblems([event.id])).resolves.toEqual(new Map([[event.id, null]]));
    await expect(reader().findBracketProblems([event.id])).resolves.toEqual(new Map([[event.id, 'it has no games']]));
  });
});
