/**
 * 18.A0 — a pick'em week is its covered slot, not its event, against Postgres. In a league whose
 * regular season is one event over every week (ONE_EVENT grouping), each week is a Season slot of
 * that one event. An entry picks, submits and is judged on each week's own entry row and its own
 * games: submitting week 2 leaves week 1 open, and week 1's picks never touch week 2's.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  ContestEntryStatus,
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
} from '../../../packages/core-api/src/adapters';
import { PredictionService } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { expectDefined } from '../../support/expect-defined';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, seedLeagueWithTeams } from '../list-route-seeds';
import { testDomainEvents } from '../../support/domain-events';
import { HOME_SIDE } from '../../support/match-sides';
import { createMatchRow, rowSideTeam } from '../../support/match-rows';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { eventRoundSlots, fixtureSeasonId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { applySlotTiebreakerRule } from '../slot-tiebreakers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const HOUR = 60 * 60 * 1000;
const GAMES_PER_WEEK = 2;

function predictionService() {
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
async function seedSeasonOfTwoWeeks() {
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
  return { week1: { input: weekInput(week1Slot), ...expectDefined(weeks[0]) }, week2: { input: weekInput(week2Slot), ...expectDefined(weeks[1]) }, statuses };
}

/** Home on every game of the week. */
function homePicks(games: readonly Awaited<ReturnType<typeof createMatchRow>>[]) {
  return games.map((game) => ({ sportEventRoundMatchId: game.id, sportEventParticipantId: expectDefined(rowSideTeam(game, HOME_SIDE) ?? undefined), confidence: null }));
}

describe('a pick\'em week of a season played as one event is its covered slot (18.A0)', () => {
  it('reads each week with only its own games, on its own entry row', async () => {
    const { week1, week2 } = await seedSeasonOfTwoWeeks();

    const [first, second] = await Promise.all([predictionService().getGamePicks(week1.input), predictionService().getGamePicks(week2.input)]);

    expect(first.games.map((game) => game.match.id)).toEqual(week1.games.map((game) => game.id));
    expect(second.games.map((game) => game.match.id)).toEqual(week2.games.map((game) => game.id));
    expect([first.contestSeasonSlotId, second.contestSeasonSlotId]).toEqual([week1.input.contestSeasonSlotId, week2.input.contestSeasonSlotId]);
  });

  it('submits week 2 on its own row while week 1 stays an open draft, and a week 1 save keeps week 2\'s picks and status', async () => {
    const { week1, week2, statuses } = await seedSeasonOfTwoWeeks();
    const service = predictionService();

    await service.saveGamePicks({ ...week2.input, picks: homePicks(week2.games), tiebreakerValue: 41 });
    const submitted = await service.submitGamePicks(week2.input);
    const week1Saved = await service.saveGamePicks({ ...week1.input, picks: homePicks(week1.games), tiebreakerValue: 37 });

    expect(submitted.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(week1Saved).toMatchObject({ status: ContestEntryStatus.DRAFT, pickedCount: GAMES_PER_WEEK, gameCount: GAMES_PER_WEEK });
    await expect(statuses()).resolves.toEqual([ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED]);
    const week2Again = await service.getGamePicks(week2.input);
    expect(week2Again).toMatchObject({ status: ContestEntryStatus.SUBMITTED, pickedCount: GAMES_PER_WEEK, tiebreakerValue: 41 });
  });
});
