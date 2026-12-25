/**
 * #1242, #1248 — the fixtures the list-route query-scaling tests seed: leagues with their teams,
 * golf events with a field, and NFL weeks with their games. Each seeds the child rows a route
 * lists at any count, so one case can read 2 and then 20.
 *
 * Scaffolding only: no assertions and no route reads here.
 */
import { randomUUID } from 'crypto';
import { ProviderCode, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import type { Response } from 'light-my-request';
import type { z } from 'zod';
import { createTestUser, getApp, getPrisma, type TestUserResult } from './helpers';
import { freshEventEdition, fixtureSeasonId, RUN_SEASON_YEAR } from '../support/event-edition';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { sportRowKeys } from '../support/sport-rows';
import { sportPlay } from '../support/sport-play';
import { applySlotTiebreakerRule } from './slot-tiebreakers';
import { createEventOnSlots, createSlottedEvent } from '../support/slotted-events';
import { testSlotIdIn, undatedSyncedSlotIdIn } from '../support/test-slots';
import type { PrismaClient } from '@prisma/client';
import { createMatchRow, readMatchRow } from '../support/match-rows';
import { defineTiersByHand, valueByHand, tierSetSlot } from '../support/event-tier-sets';

export const DAY = 24 * 60 * 60 * 1000;
export const HOUR = 60 * 60 * 1000;

/** The route's 200 body, parsed with its response schema; anything else fails the case before its count is compared. */
export function okBody<Schema extends z.ZodType>(response: Response, schema: Schema): z.infer<Schema> {
  expect(response.statusCode).toBe(200);
  return schema.parse(response.json());
}

export function get(url: string, viewer: TestUserResult) {
  return getApp().inject({ method: 'GET', url, headers: viewer.headers });
}

/** A league run by `commissioner`, with `teams` members who each own a team of their own. */
export async function seedLeagueWithTeams(teams: number) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ displayName: `Scaling Commissioner ${suffix}` });
  const league = await prisma.league.create({
    data: { cupName: 'Scaling Cup', leagueCode: `SCALE${suffix.toUpperCase()}`, name: `Scaling League ${suffix}` },
  });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: commissioner.user.id, role: 'COMMISSIONER', status: 'ACTIVE' },
  });
  const squads = [];
  for (let index = 0; index < teams; index += 1) {
    const member = await createTestUser({ displayName: `Scaling Member ${suffix}${index}` });
    await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' } });
    const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: member.user.id, name: `Team ${suffix} ${index}` } });
    await prisma.squadMembership.create({ data: { squadId: squad.id, leagueId: league.id, userId: member.user.id } });
    squads.push(squad);
  }
  return { commissioner, league, squads, suffix };
}

interface EventOptions {
  /** When it starts, from now: negative for one already under way or played. Next month by default. */
  startsInDays?: number;
  status?: SportEventStatus;
  /** Its series in a golf sports league of its own instead of the shared fixture tour, so a read per sports league scales too. */
  ownSportLeague?: boolean;
  /**
   * The Season it is in: the run's (`RUN_SEASON_YEAR`) by default, whatever `startsInDays` gives,
   * so the events a test dates from today stay in one Season across New Year, as a contest's
   * events must (#2014, #3905).
   */
  championshipYear?: number;
  /** On the PGA TOUR, whose seeded templates a contest is created from through the API. */
  onPgaTour?: boolean;
}

/** A golf event with a field of `golfers`. */
export async function seedEventWithField(golfers: number, { startsInDays = 30, status = SportEventStatus.SCHEDULED, ownSportLeague = false, championshipYear, onPgaTour = false }: EventOptions = {}) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const startDate = new Date(Date.now() + startsInDays * DAY);
  const tour = ownSportLeague
    ? await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Scaling Tour ${suffix}` } })
    : undefined;
  const edition = await freshEventEdition(prisma, { championshipYear: championshipYear ?? RUN_SEASON_YEAR, sportLeagueId: tour?.id, onPgaTour });
  // The field's golfers belong to the event's sport league (#1853).
  const { sportLeagueId } = edition;
  const event = await createSlottedEvent(prisma, {
    ...edition,
    name: `Scaling Open ${suffix}`,
    slots: [{ startsAt: startDate, endsAt: new Date(startDate.getTime() + 3 * DAY) }],
    status,
  });
  const field = [];
  for (let index = 0; index < golfers; index += 1) {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId, name: `Golfer ${suffix} ${index}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
    });
    field.push(await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } }));
  }
  return { event, field };
}

/** `tiers` tiers in the event's one slot's set (#2044), its field dealt into them in turn: golfer N in tier N mod `tiers`. */
export async function seedTiers(sportEventId: string, field: readonly { id: string }[], tiers: number) {
  const prisma = getPrisma();
  const slot = await tierSetSlot(prisma, sportEventId);
  const tierKey = (tierNumber: number) => `T${String(tierNumber)}`;
  await defineTiersByHand(prisma, slot, Array.from({ length: tiers }, (_, index) => ({ tierKey: tierKey(index + 1), tierNumber: index + 1 })));
  await valueByHand(prisma, slot, field.map((row, index) => ({ sportEventParticipantId: row.id, tierKey: tierKey((index % tiers) + 1), tierOrderIndex: Math.floor(index / tiers) + 1 })));
}

/**
 * An NFL week of `games` games an hour apart from `startDate`, each between two teams of its own,
 * so no two weeks share a team, each match holding its Game 1 mapped to a provider game id as
 * the sync leaves it (#2007), and its last kickoff the slot's tiebreaker game (#2048). With `played`, the first that many games are final, the home team
 * winning 20-17.
 */
/**
 * With `final`, a two-game week is a knockout: round 2's final is loaded first with no teams, and
 * each game is loaded advancing into it (the first's winner to side 2, the second's to side 1), so
 * a played game's result fills the final's side as the result writer does.
 */
/**
 * With `undatedRound`, the week's event also plays a later round in a slot the feed has not dated
 * yet, as the events sync loads an event with its competition's unplayed slots: its one game has
 * teams but no kickoff, so neither it nor its slot has a lock.
 */
/**
 * With `sportLeagueSeasonId`, the week is in that Season, as a later week of a season contest is in
 * its first week's (pass `event.sportLeagueSeasonId`). With `championshipYear`, it is in that year's
 * Season, as a week a test dates on a fixed day of a given year states. Left out, it is in the run's
 * Season (`RUN_SEASON_YEAR`, #3905), whatever its start, so weeks either side of New Year share one.
 */
export async function seedFootballWeek({ games, startDate, status, played = 0, rounds = 1, final: withFinal = false, undatedRound = false, sportLeagueSeasonId: inSeason, championshipYear = RUN_SEASON_YEAR }: { games: number; startDate: Date; status: SportEventStatus; played?: number; rounds?: number; final?: boolean; undatedRound?: boolean; sportLeagueSeasonId?: string; championshipYear?: number }) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  // The integration cleanup empties sport leagues no template names, so the football rows are set up here.
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.upsert({
    where: { sportId_name: { sportId: sport.id, name: 'NFL' } },
    create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: 'NFL' },
    update: {},
  });
  const sportLeagueSeasonId = inSeason ?? await fixtureSeasonId(prisma, sportLeague.id, championshipYear);
  const undatedSlotId = undatedRound ? await undatedSyncedSlotIdIn(prisma, sportLeague.id, sportLeagueSeasonId) : null;
  // A completed week takes its finals while it is under way and closes after, as the feed's order is:
  // a test week past its correction window takes no feed result (#3278).
  const writtenStatus = status === SportEventStatus.COMPLETED ? SportEventStatus.IN_PROGRESS : status;
  const created = undatedSlotId === null
    ? await createSlottedEvent(prisma, {
      sportLeagueId: sportLeague.id,
      sportLeagueSeasonId,
      name: `Scaling Week ${suffix}`,
      slots: [{ startsAt: startDate }],
      // Its games are round 1's; a later round, a day after each, has none.
      rounds,
      status: writtenStatus,
    })
    // A round in each slot: the dated one first.
    : await createEventOnSlots(prisma, {
      sportLeagueId: sportLeague.id,
      sportLeagueSeasonId,
      name: `Scaling Week ${suffix}`,
      seasonSlotIds: [await testSlotIdIn(prisma, sportLeague.id, sportLeagueSeasonId, startDate, null, false), undatedSlotId],
      rounds: 2,
      status: writtenStatus,
    });
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: created.id, roundNumber: 1 } } });
  const finalRound = withFinal ? await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: created.id, roundNumber: 2 } } }) : null;
  const finalMatch = finalRound === null ? null : await createMatchRow(prisma, {
    sportEventId: created.id, sportEventRoundId: finalRound.id, sportEventSlotId: finalRound.sportEventSlotId, matchNumber: games + 1, isNeutralSite: true, teams: [null, null],
  });
  const matches = [];
  for (let matchNumber = 1; matchNumber <= games; matchNumber += 1) {
    const team = async (side: string) => {
      const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `${side} ${suffix} ${matchNumber}`, participantType: 'TEAM' } });
      return prisma.sportEventParticipant.create({ data: { sportEventId: created.id, participantId: participant.id } });
    };
    const [home, away] = await Promise.all([team('Home'), team('Away')]);
    const final = matchNumber <= played;
    // The away team on side 1 and the home team on side 2, as the sync writes them.
    const match = await createMatchRow(prisma, {
      sportEventId: created.id,
      sportEventRoundId: round.id,
      sportEventSlotId: round.sportEventSlotId,
      matchNumber,
      teams: [away.id, home.id],
      isNeutralSite: false,
      scheduledDate: new Date(startDate.getTime() + (matchNumber - 1) * HOUR),
      ...(final ? { result: { winnerSideNumber: 2, scores: [17, 20] } } : {}),
      providerMapping: { providerCode: ProviderCode.BALLDONTLIE, externalId: `${suffix}-${String(matchNumber)}` },
      ...(finalMatch !== null && { advancesTo: { matchId: finalMatch.id, sideNumber: matchNumber === 1 ? 2 : 1 } }),
    });
    matches.push(match);
  }
  // The week's last kickoff is its tiebreaker game, as the rule the sync's bracket load queues names it (#2048).
  await applySlotTiebreakerRule(created.id);
  const event = writtenStatus === status ? created : await prisma.sportEvent.update({ where: { id: created.id }, data: { status } });
  const undated = undatedSlotId === null ? null : await undatedRoundGame(prisma, { sportLeagueId: sportLeague.id, sportEventId: event.id, seasonSlotId: undatedSlotId, suffix });
  return { event, games: matches, final: finalMatch === null ? null : await readMatchRow(prisma, finalMatch.id), undated };
}

/** The undated round's one game: its teams set, no kickoff yet. */
async function undatedRoundGame(prisma: PrismaClient, input: { sportLeagueId: string; sportEventId: string; seasonSlotId: string; suffix: string }) {
  const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: input.sportEventId, eventSlot: { sportLeagueSeasonCompetitionSlotId: input.seasonSlotId } } });
  const teams = [];
  for (const side of ['Away', 'Home']) {
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: input.sportLeagueId, name: `${side} ${input.suffix} later`, participantType: 'TEAM' } });
    teams.push((await prisma.sportEventParticipant.create({ data: { sportEventId: input.sportEventId, participantId: participant.id } })).id);
  }
  const game = await createMatchRow(prisma, {
    sportEventId: input.sportEventId, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [teams[0] ?? null, teams[1] ?? null], isNeutralSite: false,
  });
  return { seasonSlotId: input.seasonSlotId, game };
}
