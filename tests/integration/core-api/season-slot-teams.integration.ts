/**
 * The teams seated in the games of events' Season slots (#2020), against real Postgres: what an
 * offering lists as the teams it covers. One read for every event asked about.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { expectDefined } from '../../support/expect-defined';
import { createMatchRow, rowSideTeam } from '../../support/match-rows';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, seedFootballWeek } from '../list-route-seeds';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaSportLeagueSeasonRepository.findEventSlotTeams', () => {
  it('lists each team seated in an event\'s Season slot games once, in game and side order, leaving out an empty side, and nothing for an event with no games', async () => {
    const prisma = getPrisma();
    const { event, games } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED });
    const [first, second] = games;
    const eventSlot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
    // A third game whose first team already plays the first game, and whose other side is still to be decided.
    await createMatchRow(prisma, {
      sportEventId: event.id,
      sportEventRoundId: round.id,
      sportEventSlotId: eventSlot.id,
      matchNumber: 3,
      teams: [expectDefined(rowSideTeam(expectDefined(first), 1)), null],
      isNeutralSite: false,
    });
    const nameOf = async (sportEventParticipantId: string | null) => (await prisma.sportEventParticipant.findUniqueOrThrow({
      where: { id: expectDefined(sportEventParticipantId) },
      select: { participant: { select: { id: true, name: true } } },
    })).participant;
    const seated = await Promise.all([first, first, second, second].map((game, index) => nameOf(rowSideTeam(expectDefined(game), (index % 2) + 1))));
    const noGames = randomUUID();

    const teams = await new PrismaSportLeagueSeasonRepository(getAppPrisma()).findEventSlotTeams([event.id, noGames]);

    expect(teams.get(eventSlot.sportLeagueSeasonCompetitionSlotId)).toEqual(seated.map((team) => ({ participantId: team.id, name: team.name })));
    expect([...teams.keys()]).toEqual([eventSlot.sportLeagueSeasonCompetitionSlotId]);
  });

  it('reads nothing for no events', async () => {
    expect(await new PrismaSportLeagueSeasonRepository(getAppPrisma()).findEventSlotTeams([])).toEqual(new Map());
  });
});
