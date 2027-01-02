/**
 * A squares contest on a football event's first game, with two entries of their own squads and a
 * commissioner, written straight to Postgres: what the squares repository tests and its contract
 * suite start from. The game is Game 1 of its match, which kicks off at KICKOFF; its lock is the one
 * the lock-time writer works out from that kickoff (#3078), until a test moves the match and runs the
 * job again.
 */
import { randomUUID } from 'node:crypto';
import { ContestType, ParticipantType, Sport } from '@poolmaster/shared/domain';
import { contestOnEvents, contestTemplateId, entrySlotsCreate, writeFixtureConfiguration } from '../support/contest-rows';
import { freshEventEdition } from '../support/event-edition';
import { createMatchRow } from '../support/match-rows';
import { participantLeagueId } from '../support/participant-league';
import { testRules } from '../support/rules-configuration';
import { TEST_SCORING } from '../support/scoring-fixtures';
import { sportRowKeys } from '../support/sport-rows';
import { createSlottedEvent } from '../support/slotted-events';
import { refreshEventLocks, gameLocksAt } from './event-locks';
import { getPrisma } from './helpers';

/** The fixture event's start, which its game kicks off at. */
export const SQUARES_KICKOFF = new Date('2030-02-03T23:30:00.000Z');

export interface SquaresFixture {
  contestId: string;
  sportEventId: string;
  gameId: string;
  /** The match's Game 1, the contest's Game. */
  gameOneId: string;
  /** Game 1's lock, as the lock-time writer wrote it from the kickoff: when its numbers draw. */
  locksAt: Date;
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
  const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL })), name: `Squares Event ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: SQUARES_KICKOFF }], rounds: 1 });
  const [home, away] = await Promise.all(['Home', 'Away'].map(async (side) => {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Squares ${side} ${suffix}`, participantType: ParticipantType.TEAM  },
    });
    return prisma.sportEventParticipant.create({ data: { sportEventId: sportEvent.id, participantId: participant.id } });
  }));
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: sportEvent.id, roundNumber: 1 } } });
  const game = await createMatchRow(prisma, {
    sportEventId: sportEvent.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, isNeutralSite: true,
    teams: [away.id, home.id], scheduledDate: SQUARES_KICKOFF,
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
  await refreshEventLocks([sportEvent.id]);
  const locksAt = await gameLocksAt(gameOne.id);
  if (locksAt === null) throw new Error('The squares fixture\'s Game took no lock from its kickoff');
  return { contestId: contest.id, sportEventId: sportEvent.id, gameId: game.id, gameOneId: gameOne.id, locksAt, userId: user.id, entryIds: [first, second] as [string, string] };
}

/** Gives the fixture's board what its draw reads: its Game's periods and the contest's own rules. */
export async function makeSquaresDrawable(fixture: Pick<SquaresFixture, 'contestId' | 'sportEventId'>): Promise<void> {
  const prisma = getPrisma();
  // A squares board plays its Game's quarters: the slot's definition states them, as a squares-eligible slot's does.
  const { seasonSlot } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: fixture.sportEventId }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true, sportLeagueId: true } } } });
  await prisma.sportLeagueCompetitionSlot.update({ where: { sportLeagueId_id: { sportLeagueId: seasonSlot.sportLeagueId, id: seasonSlot.sportLeagueCompetitionSlotId } }, data: { periodUnit: 'QUARTER', periodCount: 4 } });
  // The board's rules, as the contest's create writes them: the draw reads its box limit there.
  await writeFixtureConfiguration(prisma, { contestId: fixture.contestId, templateId: await contestTemplateId(prisma, fixture.contestId), rules: testRules(ContestType.SQUARES), scoring: TEST_SCORING });
}
