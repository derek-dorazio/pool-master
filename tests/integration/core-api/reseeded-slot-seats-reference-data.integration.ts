/**
 * A slot that pairs its winners by seed (`RESEEDED`) reads those seeds from its competition's
 * bracket seats (#2182): SEATS_FILLED is the one seed check a release makes, and no release check
 * counts field rows without a seed. Against the migrated reference data in real Postgres, every
 * competition with a reseeded slot has seat definitions, so no event of one is released without
 * its seeds judged. No mocks. Only migrations write a slot's pairing and its seat definitions, and
 * nothing in production works this fact out, so the test states it. If a route ever writes either,
 * the rule moves into that service's validation in the same PR, and this test calls it.
 */
import { expect } from '@jest/globals';
import { SlotPairing } from '@poolmaster/shared/domain';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

describe('the competitions whose slots pair by seed', () => {
  it('each has bracket seat definitions, so the seats check judges its seeds and none is released unseeded', async () => {
    const competitions = await getPrisma().sportLeagueCompetition.findMany({
      // A seeded league alone has a display order: a league another test file makes meanwhile is not reference data.
      where: { sportLeague: { displayOrder: { not: null } }, slots: { some: { pairing: SlotPairing.RESEEDED } } },
      select: { code: true, sportLeague: { select: { name: true } }, slots: { select: { _count: { select: { bracketSeats: true } } } } },
    });
    const seatsOf = (competition: (typeof competitions)[number]) => competition.slots.reduce((sum, slot) => sum + slot._count.bracketSeats, 0);

    expect(competitions.length).toBeGreaterThan(0);
    expect(competitions.filter((competition) => seatsOf(competition) === 0).map((competition) => `${competition.sportLeague.name} ${competition.code}`)).toEqual([]);
  });
});
