/**
 * A sport league's current Season is never set by hand (#2003): the nightly recompute
 * (`CurrentSeasonRecompute`) chooses it from the league's Season rows by `currentSeasonOf`. A test
 * that needs a Season current runs that recompute for its league, on a day inside the Season.
 *
 * Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import { PrismaSportLeagueSeasonRepository } from '../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { CurrentSeasonRecompute } from '../../packages/core-api/src/modules/sport-catalog/current-season-recompute';

/**
 * Runs the current-Season recompute for one league on the middle day of `sportLeagueSeasonId`'s
 * span, which makes that Season current. Throws when the rule picks another (a Season overlapping it).
 */
export async function makeSeasonCurrent(prisma: PrismaClient, sportLeagueId: string, sportLeagueSeasonId: string): Promise<void> {
  const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { startsAt: true, endsAt: true } });
  const repository = new PrismaSportLeagueSeasonRepository(prisma);
  // The recompute over this league only: other suites' leagues keep theirs.
  const recompute = new CurrentSeasonRecompute({
    findCurrentSeasonFacts: async () => {
      const facts = await repository.findCurrentSeasonFactsOfLeague(sportLeagueId);
      return facts === null ? [] : [facts];
    },
    setCurrentSeasons: (changes) => repository.setCurrentSeasons(changes),
  });
  await recompute.purge(new Date((season.startsAt.getTime() + season.endsAt.getTime()) / 2));
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { currentSeasonId: true } });
  if (currentSeasonId !== sportLeagueSeasonId) throw new Error(`Season ${sportLeagueSeasonId} is not current on its own middle day: another Season of league ${sportLeagueId} overlaps it.`);
}

/**
 * Puts back each migration league's current Season that a suite moved (`makeSeasonCurrent`), as
 * it was before the suite ran. Teardown, not test data.
 */
export async function putBackCurrentSeasons(prisma: PrismaClient, originals: ReadonlyMap<string, string | null>): Promise<void> {
  for (const [sportLeagueId, currentSeasonId] of originals) {
    await new PrismaSportLeagueSeasonRepository(prisma).setCurrentSeasons([{ sportLeagueId, currentSeasonId }]);
  }
}
