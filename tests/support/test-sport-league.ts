import type { PrismaClient } from '@prisma/client';
import type { Sport } from '@poolmaster/shared/domain';
import { withCurrentSeason } from './event-edition';
import { SPORT_PLATFORM_TIER_PROFILE_CODE, sportLeagueRowDefaults } from './league-profiles';
import { sportPlay } from './sport-play';

/**
 * A test's own sport league, written as a migration writes one (#2075): there is no API that adds a
 * sport league, so a test that needs a league of its own inserts the row. It plays as its sport's
 * leagues do, names its sport's tier profile and Standard pricing, has a URL segment no other
 * test's league has, and starts with `championshipYear`'s Season (this year's by default) as its
 * current one, as the daily recompute would set it. With `seasonHolds`, that Season's span is
 * stretched to hold those dates, as a Season named for one year can run into the next (a football
 * Season does): a test dating its games from today keeps them in one Season in late December too.
 * Returns the row's id and name.
 */
export async function insertTestSportLeague(
  prisma: PrismaClient,
  /** `withSeason` false leaves it with no Season, so no current one, as a league no migration has given Seasons yet. */
  input: { sport: Sport; name: string; timeZone?: string; championshipYear?: number; withSeason?: boolean; seasonHolds?: { from: Date; to: Date } },
): Promise<{ id: string; name: string }> {
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: input.sport }, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: {
      ...(await sportLeagueRowDefaults(prisma, SPORT_PLATFORM_TIER_PROFILE_CODE[input.sport])),
      ...sportPlay(input.sport),
      sportId: sport.id,
      name: input.name,
      timeZone: input.timeZone ?? 'UTC',
    },
    select: { id: true, name: true },
  });
  if (input.withSeason ?? true) {
    const seasonId = await withCurrentSeason(prisma, league.id, input.championshipYear);
    if (input.seasonHolds !== undefined) await stretchSeasonToHold(prisma, seasonId, input.seasonHolds);
  }
  return league;
}

/**
 * Gives a test event's competition a seed group, as a migration writes one (10h.2f): there is no
 * API that adds a seed group, so a test bracket that names a match's group by code first inserts
 * the row. The event's slots name its one competition. Returns the group's id.
 */
export async function insertTestEventSeedGroup(
  prisma: PrismaClient,
  input: { sportEventId: string; code: string; name: string },
): Promise<string> {
  const competition = await prisma.sportLeagueCompetition.findFirstOrThrow({
    where: { slots: { some: { seasonSlots: { some: { eventSlot: { sportEventId: input.sportEventId } } } } } },
    select: { id: true, sportLeagueId: true },
  });
  const group = await prisma.sportLeagueCompetitionSeedGroup.create({
    data: {
      sportLeagueId: competition.sportLeagueId, sportLeagueCompetitionId: competition.id, code: input.code, name: input.name,
      description: `The test bracket's ${input.name}.`, orderIndex: 1, namedPerSeason: false,
    },
    select: { id: true },
  });
  return group.id;
}

/** Stretches a test league's one Season to start by `from` and end no sooner than `to`. */
async function stretchSeasonToHold(prisma: PrismaClient, sportLeagueSeasonId: string, span: { from: Date; to: Date }): Promise<void> {
  const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { startsAt: true, endsAt: true } });
  await prisma.sportLeagueSeason.update({
    where: { id: sportLeagueSeasonId },
    data: {
      startsAt: new Date(Math.min(season.startsAt.getTime(), span.from.getTime())),
      endsAt: new Date(Math.max(season.endsAt.getTime(), span.to.getTime())),
    },
  });
}
