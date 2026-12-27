/**
 * The points and championship profile adapters (#2035) over a Prisma double: which profile a
 * league's custom points reuse, and what removing a league's own profile answers. The statements
 * themselves are proved against Postgres in points-profiles.integration.ts.
 */
import { expect } from '@jest/globals';
import { Prisma } from '@prisma/client';
import { PrismaChampionshipProfileRepository, PrismaPointsProfileRepository } from '../../../packages/core-api/src/adapters';
import { asOwnerClient } from '../../support/prisma-double';
import { placesOf } from '../../support/points-profiles';

const LEAGUE_ID = 'league-1';

function ownRow(id: string, points: number[]) {
  return { id, code: null, kind: 'TABLE', pointsAfterTable: 0, ownerLeagueId: LEAGUE_ID, places: placesOf(points) };
}

function prismaError(code: string) {
  return new Prisma.PrismaClientKnownRequestError(`Prisma ${code}`, { code, clientVersion: Prisma.prismaVersion.client });
}

function prismaDouble(options: { own?: unknown[]; deleteError?: Error } = {}) {
  return {
    platformPointsProfile: {
      findMany: jest.fn((..._args: unknown[]) => Promise.resolve(options.own ?? [])),
      create: jest.fn((args: { data: { places: { create: Array<{ place: number; points: number }> } } }) => Promise.resolve({ ...ownRow('created', []), places: args.data.places.create })),
      delete: jest.fn((..._args: unknown[]) => (options.deleteError === undefined ? Promise.resolve({ id: 'deleted' }) : Promise.reject(options.deleteError))),
    },
    platformChampionshipProfile: { findMany: jest.fn((..._args: unknown[]) => Promise.resolve([])) },
  };
}

describe('the points profile adapter', () => {
  it('reuses the league\'s own profile with exactly the same places, and makes a new one when no own profile matches place for place', async () => {
    const prisma = prismaDouble({ own: [ownRow('shorter', [10, 6]), ownRow('different', [10, 6, 4]), ownRow('same', [10, 6, 3])] });
    const repo = new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prisma));

    const same = await repo.findOrCreateForLeague(LEAGUE_ID, placesOf([10, 6, 3]));
    const made = await repo.findOrCreateForLeague(LEAGUE_ID, placesOf([9]));

    expect(same.id).toBe('same');
    expect(made).toMatchObject({ id: 'created', ownerLeagueId: LEAGUE_ID, places: placesOf([9]) });
    expect(prisma.platformPointsProfile.create).toHaveBeenCalledTimes(1);
  });

  it('answers the platform profiles, and refuses an unowned row with no code rather than leave it out', async () => {
    const standard = { id: 'standard', code: 'STANDARD', kind: 'TABLE', pointsAfterTable: 5, ownerLeagueId: null, places: placesOf([100, 80]) };

    const listed = await new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prismaDouble({ own: [standard] }))).findPlatform();
    const broken = new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prismaDouble({ own: [standard, { ...standard, id: 'nameless', code: null }] })));

    expect(listed.map((profile) => profile.code)).toEqual(['STANDARD']);
    await expect(broken.findPlatform()).rejects.toThrow('Platform points profile nameless has no code.');
  });

  it('answers no profiles for no ids without reading', async () => {
    const prisma = prismaDouble();

    await expect(new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prisma)).findByIds([])).resolves.toEqual([]);
    await expect(new PrismaChampionshipProfileRepository(asOwnerClient<'profiles'>(prisma)).findByIds([])).resolves.toEqual([]);
    expect(prisma.platformPointsProfile.findMany).not.toHaveBeenCalled();
    expect(prisma.platformChampionshipProfile.findMany).not.toHaveBeenCalled();
  });

  it('answers DELETED when it removes a league\'s own profile, NOT_FOUND when there is none to remove, and IN_USE for one a foreign key keeps', async () => {
    const removed = new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prismaDouble()));
    const gone = new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prismaDouble({ deleteError: prismaError('P2025') })));
    const named = new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prismaDouble({ deleteError: prismaError('P2003') })));

    await expect(removed.deleteUnlessUsed('own')).resolves.toBe('DELETED');
    await expect(gone.deleteUnlessUsed('own')).resolves.toBe('NOT_FOUND');
    await expect(named.deleteUnlessUsed('own')).resolves.toBe('IN_USE');
  });

  it('passes on any other failure removing a profile', async () => {
    const boom = new Error('database down');
    const otherCode = prismaError('P2034');

    await expect(new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prismaDouble({ deleteError: boom }))).deleteUnlessUsed('own')).rejects.toBe(boom);
    await expect(new PrismaPointsProfileRepository(asOwnerClient<'profiles'>(prismaDouble({ deleteError: otherCode }))).deleteUnlessUsed('own')).rejects.toBe(otherCode);
  });
});
