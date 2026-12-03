/**
 * An NCAA tournament game is placed by its vendor round (#2442), against real Postgres: the vendor's
 * bracket, mapped by the real NCAA mapping, gives each game its round as a season place, and the
 * reference NCAA leagues' SEASON_PLACE slot mappings place it on the slot of that round. No round is
 * counted or offset in code: the men's and women's brackets number their First Four differently, and
 * only their mapping rows say so. No mocks.
 */
import { expect } from '@jest/globals';
import { SlotKind, SlotProviderMatchType, samePlace } from '@poolmaster/shared/domain';
import { placeOfMappingRow, SLOT_PROVIDER_PLACE_SELECT } from '../../../packages/core-api/src/adapters/prisma-slot-provider-place';
import { ncaabBracketListSchema, ncaaBracketListSchema } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-contract';
import { toNcaaScheduledGames } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-mapping';
import { readBalldontlieFixture } from '../../support/balldontlie-vendor-spec';
import { ncaaFullBracket } from '../../support/ncaa-full-bracket';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/** The slot kind each game's place lands on, through the reference league's slot mappings for a provider league code. */
async function slotKindsOf(providerLeagueCode: string, games: ReturnType<typeof toNcaaScheduledGames>) {
  const rows = await getPrisma().sportLeagueCompetitionSlotProviderMapping.findMany({
    where: { matchType: SlotProviderMatchType.SEASON_PLACE, sportLeagueProviderMapping: { providerLeague: { code: providerLeagueCode } } },
    select: { ...SLOT_PROVIDER_PLACE_SELECT, slot: { select: { slotKind: true } } },
  });
  return games.map((game) => {
    const placed = rows.filter((row) => {
      const place = placeOfMappingRow(row);
      return place !== null && game.slotPlace !== undefined && samePlace(place, game.slotPlace);
    });
    return placed.length === 1 ? placed[0].slot.slotKind : `${String(placed.length)} slots`;
  });
}

describe('An NCAA tournament game is placed by its vendor round through the slot mappings (#2442)', () => {
  it('places the men\'s First Four on the play-in slot and the round of 64 on its slot, each game on exactly one slot', async () => {
    const games = toNcaaScheduledGames(ncaabBracketListSchema.parse({ data: ncaaFullBracket() }).data);

    expect(await slotKindsOf('ncaab', games)).toEqual([SlotKind.PLAY_IN, SlotKind.PLAY_IN, ...Array.from({ length: 30 }, () => SlotKind.ROUND_OF_64)]);
  });

  it('places the women\'s First Four, numbered from round 0 by its vendor, on the play-in slot, and its championship on the final, by the women\'s own mapping rows', async () => {
    const games = toNcaaScheduledGames(ncaaBracketListSchema.parse(readBalldontlieFixture('ncaaw', 'bracket-2025.json')).data);

    expect(await slotKindsOf('ncaaw', games)).toEqual([SlotKind.PLAY_IN, SlotKind.ROUND_OF_64, SlotKind.ROUND_OF_64, SlotKind.FINAL]);
  });
});
