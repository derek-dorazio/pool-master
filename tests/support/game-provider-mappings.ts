import type { PrismaClient } from '@prisma/client';
import { ProviderCode } from '@poolmaster/shared/domain';

/**
 * The league mapping a Game's provider id is kept under (#2678): its event's league's mapping of
 * the provider, made for a test league that has none, from the provider's first league.
 */
export async function gameLeagueMapping(
  prisma: PrismaClient,
  sportEventId: string,
  providerCode: ProviderCode = ProviderCode.BALLDONTLIE,
): Promise<{ sportLeagueId: string; sportLeagueProviderMappingId: string }> {
  const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true } });
  const existing = await prisma.sportLeagueProviderMapping.findFirst({
    where: { sportLeagueId, providerLeague: { provider: { code: providerCode } } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  if (existing !== null) return { sportLeagueId, sportLeagueProviderMappingId: existing.id };
  const providerLeague = await prisma.providerLeague.findFirstOrThrow({ where: { provider: { code: providerCode } }, select: { id: true }, orderBy: { id: 'asc' } });
  const created = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId, providerLeagueId: providerLeague.id }, select: { id: true } });
  return { sportLeagueId, sportLeagueProviderMappingId: created.id };
}

/** Maps a Game to the provider's id for it, under its league's mapping of the provider (#2678). */
export async function mapGameAtProvider(
  prisma: PrismaClient,
  game: { id: string; sportEventId: string },
  externalId: string,
  providerCode: ProviderCode = ProviderCode.BALLDONTLIE,
): Promise<void> {
  const mapping = await gameLeagueMapping(prisma, game.sportEventId, providerCode);
  await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: game.id, externalId, ...mapping } });
}
