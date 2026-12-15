import type { PrismaClient } from '@prisma/client';
import { ensureChampionshipYears } from './championship-years';
import { ProviderCode, providerSourceIdOf } from '@poolmaster/shared/domain';
import { makeSeasonCurrent } from './current-season';

/**
 * The provider id a league synced by `syncLeagueTo` reads as its sync provider, and its events
 * carry: BALLDONTLIE's adapter id, the only provider with a row (#1997).
 */
export const SYNCED_PROVIDER_ID = providerSourceIdOf(ProviderCode.BALLDONTLIE);

/**
 * Turns a test sport league's event sync on (#1997): maps it to a provider league by its code (one
 * of the BALLDONTLIE leagues the migration seeds, `pga`, unless `providerCode` names another
 * provider) and selects that mapping, as the league settings Save does. Returns the mapping's id.
 */
export async function syncLeagueTo(
  prisma: Pick<PrismaClient, 'providerLeague' | 'sportLeagueProviderMapping' | 'sportLeague'>,
  sportLeagueId: string,
  providerLeagueCode: string,
  /** The provider whose league it is: BALLDONTLIE's unless a test made a league of another provider. */
  providerCode: ProviderCode = ProviderCode.BALLDONTLIE,
): Promise<string> {
  const providerLeague = await prisma.providerLeague.findFirstOrThrow({
    where: { code: providerLeagueCode, provider: { code: providerCode } },
    select: { id: true },
  });
  const mapping = await prisma.sportLeagueProviderMapping.create({
    data: { sportLeagueId, providerLeagueId: providerLeague.id },
    select: { id: true },
  });
  await prisma.sportLeague.update({ where: { id: sportLeagueId }, data: { selectedProviderMappingId: mapping.id } });
  return mapping.id;
}

/**
 * Gives a synced test league the Seasons a migration would (#2003): one per `championshipYears`,
 * each mapped to the provider's own id for it (BALLDONTLIE names a season by its year), the first
 * made current, as the daily recompute would. Returns the Season ids in the order asked.
 */
export async function syncSeasonsTo(
  prisma: PrismaClient,
  sportLeagueId: string,
  sportLeagueProviderMappingId: string,
  championshipYears: readonly number[],
): Promise<string[]> {
  await ensureChampionshipYears(prisma, championshipYears);
  const ids: string[] = [];
  for (const championshipYear of championshipYears) {
    const { id } = await prisma.sportLeagueSeason.create({
      data: {
        sportLeagueId,
        championshipYear,
        name: String(championshipYear),
        startsAt: new Date(Date.UTC(championshipYear, 0, 1)),
        endsAt: new Date(Date.UTC(championshipYear + 1, 0, 1) - 1),
      },
      select: { id: true },
    });
    await prisma.sportLeagueSeasonProviderMapping.create({
      data: { sportLeagueId, sportLeagueSeasonId: id, sportLeagueProviderMappingId, providerSeasonId: String(championshipYear) },
    });
    ids.push(id);
  }
  if (ids.length > 0) await makeSeasonCurrent(prisma, sportLeagueId, ids[0]);
  return ids;
}
