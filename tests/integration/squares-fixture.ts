/**
 * A squares contest on a football event's first game, with two entries of their own squads and a
 * commissioner, written straight to Postgres: what the squares repository tests and its contract
 * suite start from. The game is Game 1 of its match, with no kickoff of its own, so its event's
 * start (KICKOFF) is its kickoff until a test moves the match.
 */
import { randomUUID } from 'node:crypto';
import { ParticipantType, Sport } from '@poolmaster/shared/domain';
import { contestOnEvents, entrySlotsCreate } from '../support/contest-rows';
import { freshEventEdition } from '../support/event-edition';
import { createMatchRow } from '../support/match-rows';
import { participantLeagueId } from '../support/participant-league';
import { sportRowKeys } from '../support/sport-rows';
import { oneEventSlotId } from '../support/test-slots';
import { getPrisma } from './helpers';

/** The fixture event's start, which its game kicks off at. */
export const SQUARES_KICKOFF = new Date('2030-02-03T23:30:00.000Z');

export interface SquaresFixture {
  contestId: string;
  sportEventId: string;
  gameId: string;
  /** The match's Game 1, the contest's Game. */
  gameOneId: string;
  userId: string;
  entryIds: [string, string];
}

export async function seedSquaresContest(): Promise<SquaresFixture> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);

  const user = await prisma.user.create({
    data: { email: `squares-${suffix}@integration.test`, username: `squares-${suffix}`, firstName: 'Squares', lastName: 'Commissioner', status: 'ACTIVE' },
  });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `SQR${suffix.toUpperCase()}`, name: `Squares League ${suffix}`, iconKey: 'TROPHY' },
  });
  const squads = await Promise.all([1, 2].map((number) => prisma.squad.create({
    data: { leagueId: league.id, name: `Squares Squad ${number} ${suffix}`, createdBy: user.id },
  })));
  const sport = await prisma.sport.upsert({
    where: { sport: 'FOOTBALL' },
    create: { sport: 'FOOTBALL', ...sportRowKeys('FOOTBALL') },
    update: {},
  });
  const sportEvent = await prisma.sportEvent.create({
    data: {
      ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL })),
      name: `Squares Event ${suffix}`,
      startDate: SQUARES_KICKOFF,
      status: 'SCHEDULED',
    },
  });
  const [home, away] = await Promise.all(['Home', 'Away'].map(async (side) => {
    const participant = await prisma.participant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Squares ${side} ${suffix}`, participantType: ParticipantType.TEAM  },
    });
    return prisma.sportEventParticipant.create({ data: { sportEventId: sportEvent.id, participantId: participant.id } });
  }));
  const round = await prisma.sportEventRound.create({
    data: { sportEventId: sportEvent.id, sportEventSlotId: await oneEventSlotId(prisma, sportEvent.id), roundNumber: 1, scheduledDate: sportEvent.startDate },
  });
  const game = await createMatchRow(prisma, {
    sportEventId: sportEvent.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, isNeutralSite: true,
    teams: [away.id, home.id],
  });
  const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: game.id, gameNumber: 1 } });
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, [sportEvent.id])),
      squaresGame: { create: { sportEventRoundMatchGameId: gameOne.id } },
      name: `Squares Contest ${suffix}`,
      status: 'OPEN',
      contestType: 'SQUARES',
    },
  });
  const slots = await entrySlotsCreate(prisma, contest.id);
  const entries = await Promise.all(squads.map((squad, index) => prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Squares Entry ${index} ${suffix}`, slots },
  })));
  const [first, second] = entries.map((entry) => entry.id);
  return { contestId: contest.id, sportEventId: sportEvent.id, gameId: game.id, gameOneId: gameOne.id, userId: user.id, entryIds: [first, second] as [string, string] };
}
