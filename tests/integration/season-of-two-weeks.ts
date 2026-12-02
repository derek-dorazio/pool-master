/**
 * A season played as one event over two weeks (ONE_EVENT grouping), each week its own Season slot
 * with two games, for the tests of a week being its covered slot (18.A0) and settling when its slot
 * completes (18.A). An OPEN straight-up pick'em contest covers both weeks, with one entry.
 */
import { randomUUID } from 'node:crypto';
import {
  ContestStatus,
  ContestType,
  PickEmMode,
  Sport,
  SportEventStatus,
  contestEntrySlotStatus,
  entrySlotIdsOf,
} from '@poolmaster/shared/domain';
import {
  PrismaContestConfigurationRepository,
  PrismaContestEntryRepository,
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestRepository,
  PrismaParticipantContestScoringRuleRepository,
  PrismaParticipantRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSquadMembershipRepository,
} from '../../packages/core-api/src/adapters';
import { PredictionService } from '../../packages/core-api/src/modules/selections/prediction-service';
import { expectDefined } from '../support/expect-defined';
import { getPrisma } from './helpers';
import { DAY, seedLeagueWithTeams } from './list-route-seeds';
import { testDomainEvents } from '../support/domain-events';
import { HOME_SIDE } from '../support/match-sides';
import { createMatchRow, rowSideTeam } from '../support/match-rows';
import { contestOnEvents, contestTemplateId } from '../support/contest-rows';
import { eventRoundSlots, fixtureSeasonId } from '../support/event-edition';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { sportPlay } from '../support/sport-play';
import { sportRowKeys } from '../support/sport-rows';
import { applySlotTiebreakerRule } from './slot-tiebreakers';

const HOUR = 60 * 60 * 1000;
export const GAMES_PER_WEEK = 2;

export function predictionService() {
  const prisma = getPrisma();
  return new PredictionService({
    domainEvents: testDomainEvents(),
    contests: new PrismaContestRepository(prisma),
    configurations: new PrismaContestConfigurationRepository(prisma),
    scoringRules: new PrismaParticipantContestScoringRuleRepository(prisma),
    entries: new PrismaContestEntryRepository(prisma),
    squadMemberships: new PrismaSquadMembershipRepository(prisma),
    sportEvents: new PrismaSportEventRepository(prisma),
    matches: new PrismaSportEventRoundMatchRepository(prisma),
    field: new PrismaSportEventParticipantRepository(prisma),
    participants: new PrismaParticipantRepository(prisma),
    predictions: new PrismaContestEntryRoundMatchPredictionRepository(prisma),
  });
}

/**
 * An NFL regular season played as one event over two weeks, each its own Season slot with two
 * games, a week apart and both still to kick off; an OPEN straight-up pick'em contest covering
 * both weeks, and one entry with a row for each week.
 */
export async function seedSeasonOfTwoWeeks() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const seasonStart = new Date(Date.now() + 30 * DAY);
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.upsert({
    where: { sportId_name: { sportId: sport.id, name: 'NFL' } },
    create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: 'NFL' },
    update: {},
  });
  const event = await prisma.sportEvent.create({
    data: {
      sportLeagueId: sportLeague.id,
      sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, seasonStart.getUTCFullYear()),
      name: `Regular Season ${suffix}`,
      startDate: seasonStart,
      status: SportEventStatus.SCHEDULED,
    },
  });
  // The one event plays both weeks: a Season slot each, in play order.
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [
    { slotKind: 'WEEK', weekNumber: 1, key: 'REGULAR_WEEK_1', name: 'Week 1' },
    { slotKind: 'WEEK', weekNumber: 2, key: 'REGULAR_WEEK_2', name: 'Week 2' },
  ]);
  const weeks = [];
  for (const [index, sportEventSlotId] of eventSlotIds.entries()) {
    const weekStart = new Date(seasonStart.getTime() + index * 7 * DAY);
    const round = await prisma.sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId, roundNumber: index + 1, scheduledDate: weekStart } });
    const games = [];
    for (let matchNumber = 1; matchNumber <= GAMES_PER_WEEK; matchNumber += 1) {
      const team = async (side: string) => {
        const participant = await prisma.participant.create({ data: { sportLeagueId: sportLeague.id, name: `${side} ${suffix} ${String(index + 1)}-${String(matchNumber)}`, participantType: 'TEAM' } });
        return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } });
      };
      const [home, away] = await Promise.all([team('Home'), team('Away')]);
      games.push(await createMatchRow(prisma, {
        sportEventId: event.id,
        sportEventRoundId: round.id,
        sportEventSlotId,
        matchNumber,
        // The away team on side 1 and the home team on side 2, as the sync writes them.
        teams: [away.id, home.id],
        isNeutralSite: false,
        scheduledDate: new Date(weekStart.getTime() + (matchNumber - 1) * HOUR),
      }));
    }
    weeks.push({ games });
  }
  // Each week's last kickoff is its tiebreaker game, as the rule names it (#2048).
  await applySlotTiebreakerRule(event.id);

  const seeded = await seedLeagueWithTeams(1);
  const squad = expectDefined(seeded.squads[0]);
  const created = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      name: `Season weeks ${suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.PICK_EM,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      contestId: created.id,
      templateId: await contestTemplateId(prisma, created.id),
      configJson: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, againstTheSpread: false },
    },
  });
  const contest = expectDefined(await new PrismaContestRepository(prisma).findById(created.id));
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: squad.name, slots: { create: entrySlotIdsOf(contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId })) } },
  });
  const owner = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: squad.id } });
  const [week1Slot, week2Slot] = contest.coveredSlots;
  const weekInput = (slot: typeof week1Slot) => ({ contestId: contest.id, entryId: entry.id, contestSeasonSlotId: expectDefined(slot).contestSeasonSlotId, actorUserId: owner.userId });
  /** Each week's status on the entry's own row for it. */
  const statuses = async () => {
    const stored = expectDefined(await new PrismaContestEntryRepository(prisma).findByIdWithSquad(entry.id));
    return contest.coveredSlots.map((slot) => contestEntrySlotStatus(stored, slot.contestSeasonSlotId));
  };
  return { event, contest, entry, week1: { input: weekInput(week1Slot), ...expectDefined(weeks[0]) }, week2: { input: weekInput(week2Slot), ...expectDefined(weeks[1]) }, statuses };
}

/** Home on every game of the week. */
export function homePicks(games: readonly Awaited<ReturnType<typeof createMatchRow>>[]) {
  return games.map((game) => ({ sportEventRoundMatchId: game.id, sportEventParticipantId: expectDefined(rowSideTeam(game, HOME_SIDE) ?? undefined), confidence: null }));
}
