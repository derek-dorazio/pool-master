/**
 * An NCAA tournament game is placed by its vendor round (#2442), against real Postgres: the vendor's
 * bracket, mapped by the real NCAA mapping, gives each game its round as a season place, and the
 * sync's own matcher (`matchProviderSlots`) places it on the Season slot whose SEASON_PLACE mapping
 * names that round, from the slots the sync reads (`findSyncSlots`) of a reference NCAA league's
 * Season. No round is counted or offset in code: the men's and women's brackets number their First
 * Four differently, and only their mapping rows say so. No mocks.
 */
import { expect } from '@jest/globals';
import { matchProviderSlots, type ProviderSlotPlay, StartPrecision } from '@poolmaster/shared/domain';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { ncaabBracketListSchema, ncaaBracketListSchema } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-contract';
import { toNcaaScheduledGames } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-mapping';
import type { ProviderScheduledGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { readBalldontlieFixture } from '../../support/balldontlie-vendor-spec';
import { ncaaFullBracket } from '../../support/ncaa-full-bracket';
import { getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const UNTIMED = new Date('2025-03-18T00:00:00Z');

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/**
 * The slot kind of the Season slot the sync's matcher places each game on, from a Season of the
 * reference league that a provider league code syncs; a game it places nowhere fails the test.
 */
async function slotKindsOf(providerLeagueCode: string, games: readonly ProviderScheduledGame[]) {
  const prisma = getPrisma();
  const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { providerLeague: { code: providerLeagueCode } }, select: { id: true, sportLeagueId: true } });
  const season = await prisma.sportLeagueSeason.findFirstOrThrow({ where: { sportLeagueId: mapping.sportLeagueId }, select: { id: true } });
  const slots = await new PrismaSportLeagueSeasonRepository(getAppPrisma()).findSyncSlots(season.id, mapping.id);
  const kinds = new Map((await prisma.sportLeagueSeasonCompetitionSlot.findMany({
    where: { id: { in: slots.map((slot) => slot.seasonSlotId) } },
    select: { id: true, definition: { select: { slotKind: true } } },
  })).map((row) => [row.id, row.definition.slotKind]));
  // A placed game is matched by its place alone; a game the vendor has not timed yet takes any time.
  const plays: ProviderSlotPlay[] = games.map((game) => {
    const at = game.scheduledAt?.at ?? UNTIMED;
    return { place: game.slotPlace ?? null, startsAt: at, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at, endsAtPrecision: StartPrecision.DATE_TIME };
  });

  const { matched, unmatched } = matchProviderSlots(plays, slots);

  expect(unmatched).toEqual([]);
  return plays.map((play) => {
    // Several games at one place are one match of its slot, holding each of them (#2165).
    const found = matched.find((match) => match.games.includes(play));
    return found === undefined ? 'placed nowhere' : kinds.get(found.slot.seasonSlotId);
  });
}

describe('An NCAA tournament game is placed by its vendor round through the slot mappings (#2442)', () => {
  it('places the men\'s First Four on the play-in slot, the round of 64 on its slot, and each later round\'s game the vendor lists before its teams are known on that round\'s slot (#3252)', async () => {
    const games = toNcaaScheduledGames(ncaabBracketListSchema.parse({ data: ncaaFullBracket() }).data);

    expect(await slotKindsOf('ncaab', games)).toEqual(['PLAY_IN', 'PLAY_IN', ...Array.from({ length: 30 }, () => 'ROUND_OF_64'), 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL']);
  });

  it('places the men\'s championship, the vendor\'s last round, on the final', async () => {
    const games = toNcaaScheduledGames(ncaabBracketListSchema.parse(readBalldontlieFixture('ncaab', 'bracket-2025.json')).data);

    expect((await slotKindsOf('ncaab', games)).at(-1)).toBe('FINAL');
  });

  it('places the women\'s First Four, numbered from round 0 by its vendor, on the play-in slot, and its championship on the final, by the women\'s own mapping rows', async () => {
    const games = toNcaaScheduledGames(ncaaBracketListSchema.parse(readBalldontlieFixture('ncaaw', 'bracket-2025.json')).data);

    expect(await slotKindsOf('ncaaw', games)).toEqual(['PLAY_IN', 'ROUND_OF_64', 'ROUND_OF_64', 'FINAL']);
  });
});
