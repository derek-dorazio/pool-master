/**
 * Events' matches as their shape (#3953), against real Postgres: what the offerings' event checks
 * and an offering's teams are answered from, in one read of every event asked about, with no Game
 * and no score.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters/prisma-match-repositories';
import { expectDefined } from '../../support/expect-defined';
import { createMatchRow, rowSideTeam } from '../../support/match-rows';
import { writeGolfRounds } from '../golf-rounds';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, seedEventWithField, seedFootballWeek } from '../list-route-seeds';
import { recordStatements, statementCounts } from '../statement-log';
import { oneEventSlotId } from '../../support/test-slots';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const repository = () => new PrismaSportEventRoundMatchRepository(getAppPrisma());

describe('PrismaSportEventRoundMatchRepository.findStructuresBySportEvents', () => {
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

    const { slotTeams } = await repository().findStructuresBySportEvents([event.id, randomUUID()]);

    expect(slotTeams.get(eventSlot.sportLeagueSeasonCompetitionSlotId)).toEqual(seated.map((team) => ({ participantId: team.id, name: team.name })));
    expect([...slotTeams.keys()]).toEqual([eventSlot.sportLeagueSeasonCompetitionSlotId]);
  });

  it('answers each event\'s head-to-head matches as the full read has them, less their Games, with one read of the matches and none of Games, results or period scores', async () => {
    const [week, knockout] = [
      await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED, played: 1 }),
      await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 14 * DAY), status: SportEventStatus.SCHEDULED, rounds: 2, final: true }),
    ];
    const eventIds = [week.event.id, knockout.event.id];
    const whole = await repository().findBySportEvents(eventIds);

    const { result, statements } = await recordStatements(() => repository().findStructuresBySportEvents(eventIds));

    expect(result.matches).toEqual(whole.map(({ games: _games, ...match }) => match));
    expect(result.matches).toHaveLength(5);
    expect(statementCounts(statements)).toEqual([['SELECT sport_event_round_matches', 1]]);
  });

  it('seats a golf round\'s competitors as its slot\'s teams but answers its FIELD match as no head-to-head match', async () => {
    const { event, field } = await seedEventWithField(2);
    await getPrisma().sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: await oneEventSlotId(getPrisma(), event.id), roundNumber: 1, scheduledDate: event.startDate } });
    await writeGolfRounds(getPrisma(), event.id, [{ roundNumber: 1, scores: field.map((row, index) => ({ sportEventParticipantId: row.id, strokes: 70 + index, scoreToPar: index - 2 })) }]);
    const roundSlot = await getPrisma().sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
    const golfers = await getPrisma().sportEventParticipant.findMany({ where: { id: { in: field.map((row) => row.id) } }, select: { participant: { select: { id: true, name: true } } } });

    const { matches, slotTeams } = await repository().findStructuresBySportEvents([event.id]);

    expect(matches).toEqual([]);
    expect(slotTeams.get(roundSlot.eventSlot.sportLeagueSeasonCompetitionSlotId)?.map((team) => team.participantId).sort()).toEqual(golfers.map((row) => row.participant.id).sort());
  });

  it('reads nothing for no events', async () => {
    const { result, statements } = await recordStatements(() => repository().findStructuresBySportEvents([]));

    expect(result).toEqual({ matches: [], slotTeams: new Map() });
    expect(statements).toEqual([]);
  });
});
