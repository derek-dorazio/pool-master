/**
 * The admin override store's contract for an Event Field row's overrides (#3286): the same cases
 * against PrismaAdminOverrideRepository and the in-memory fake the field service tests use
 * (rules/testing-rules.md §2 *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import type { AdminOverrideRepository } from '@poolmaster/shared/db';
import { AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideSubject, ProviderCode, Sport, type AdminOverrideKey } from '@poolmaster/shared/domain';
import { PrismaAdminOverrideRepository } from '../../../packages/core-api/src/adapters/prisma-admin-override-repository';
import { linkedProviderEvent } from '../../support/event-edition';
import { InMemoryFieldRowOverrides } from '../../support/in-memory-admin-overrides';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

type FieldRowOverrides = Pick<AdminOverrideRepository, 'standingOverridesForFieldRows' | 'standingOverridesOn' | 'standingOverride' | 'open' | 'closeByAdmin'>;

interface World {
  overrides: FieldRowOverrides;
  /** Two field rows of one event, by id, and the root admin who enters overrides on them. */
  rows: [string, string];
  adminId: string;
}

const ENTERED_AT = new Date('2027-04-20T12:00:00.000Z');
const rankingOf = (subjectId: string): AdminOverrideKey => ({ fact: AdminOverrideFact.FIELD_ROW_RANKING, subjectId });
const statusOf = (subjectId: string): AdminOverrideKey => ({ fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId });
const open = ({ overrides, adminId }: World, subject: AdminOverrideKey, kind: AdminOverrideKind = AdminOverrideKind.FILL) =>
  overrides.open({ subject, kind, enteredByUserId: adminId, enteredAt: ENTERED_AT, note: 'From the tour\'s own list.' });
const close = ({ overrides, adminId }: World, overrideId: string) =>
  overrides.closeByAdmin(overrideId, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: adminId, closedAt: ENTERED_AT, closedValue: 7 });

describeRepositoryContract<World>(
  'AdminOverrideRepository',
  {
    postgres: async () => {
      await cleanupTestData();
      const prisma = getPrisma();
      const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Override Contract ${randomUUID().slice(0, 8)}` });
      const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: `override-contract-${randomUUID()}`, name: 'Override Open', startDate: ENTERED_AT, sportLeagueId: league.id });
      const rowOf = async () => {
        const participant = await prisma.participant.create({ data: { sportLeagueId: league.id, name: `Golfer ${randomUUID().slice(0, 8)}`, participantType: 'INDIVIDUAL' } });
        return (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id }, select: { id: true } })).id;
      };
      const admin = (await createTestUser({ isRootAdmin: true })).user;
      return { overrides: new PrismaAdminOverrideRepository(getAppPrisma()), rows: [await rowOf(), await rowOf()], adminId: admin.id };
    },
    inMemory: () => ({ overrides: new InMemoryFieldRowOverrides(() => 'event-1'), rows: ['row-1', 'row-2'], adminId: 'admin-1' }),
  },
  (world) => {
    describe('AdminOverrideRepository.standingOverridesForFieldRows', () => {
      it('answers the standing overrides of the named rows and facts, and none of another row, another fact or a closed one', async () => {
        const current = world();
        const [mine, other] = current.rows;
        const ranking = await open(current, rankingOf(mine));
        await open(current, statusOf(mine), AdminOverrideKind.CORRECTION);
        await open(current, rankingOf(other));
        const closed = await open(current, { fact: AdminOverrideFact.FIELD_ROW_SEED, subjectId: mine });
        await close(current, closed.id);

        const standing = await current.overrides.standingOverridesForFieldRows([mine], [AdminOverrideFact.FIELD_ROW_RANKING, AdminOverrideFact.FIELD_ROW_SEED]);

        expect(standing.map((override) => [override.id, override.fact, override.subjectId])).toEqual([[ranking.id, AdminOverrideFact.FIELD_ROW_RANKING, mine]]);
      });

      it('answers none for no rows', async () => {
        const current = world();
        await open(current, rankingOf(current.rows[0]));
        await expect(current.overrides.standingOverridesForFieldRows([], [AdminOverrideFact.FIELD_ROW_RANKING])).resolves.toEqual([]);
      });
    });

    describe('AdminOverrideRepository.standingOverridesOn', () => {
      it('answers every standing override of the named rows of the subject, whatever its fact, and none of another row or a closed one', async () => {
        const current = world();
        const [mine, other] = current.rows;
        const ranking = await open(current, rankingOf(mine));
        const status = await open(current, statusOf(mine), AdminOverrideKind.CORRECTION);
        await open(current, rankingOf(other));
        const closed = await open(current, { fact: AdminOverrideFact.FIELD_ROW_SEED, subjectId: mine });
        await close(current, closed.id);

        const standing = await current.overrides.standingOverridesOn(AdminOverrideSubject.FIELD_ROW, [mine]);

        expect(standing.map((override) => override.id).sort()).toEqual([ranking.id, status.id].sort());
      });

      it('answers none for no rows', async () => {
        const current = world();
        await open(current, rankingOf(current.rows[0]));
        await expect(current.overrides.standingOverridesOn(AdminOverrideSubject.FIELD_ROW, [])).resolves.toEqual([]);
      });
    });

    describe('AdminOverrideRepository.standingOverride', () => {
      it('answers the one standing override of the fact and row, and null for another fact or a closed one', async () => {
        const current = world();
        const [mine, other] = current.rows;
        const ranking = await open(current, rankingOf(mine));
        await open(current, rankingOf(other));
        const closed = await open(current, statusOf(mine), AdminOverrideKind.CORRECTION);
        await close(current, closed.id);

        await expect(current.overrides.standingOverride(rankingOf(mine))).resolves.toMatchObject({ id: ranking.id, fact: AdminOverrideFact.FIELD_ROW_RANKING, subjectId: mine });
        await expect(current.overrides.standingOverride(statusOf(mine))).resolves.toBeNull();
        await expect(current.overrides.standingOverride({ fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, subjectId: mine })).resolves.toBeNull();
      });
    });

    describe('AdminOverrideRepository.closeByAdmin', () => {
      it('closes the named standing override, leaving another standing, and answers false for one already closed', async () => {
        const current = world();
        const [mine, other] = current.rows;
        const closing = await open(current, rankingOf(mine));
        const kept = await open(current, rankingOf(other));

        await expect(close(current, closing.id)).resolves.toBe(true);
        await expect(close(current, closing.id)).resolves.toBe(false);

        await expect(current.overrides.standingOverride(rankingOf(mine))).resolves.toBeNull();
        await expect(current.overrides.standingOverride(rankingOf(other))).resolves.toMatchObject({ id: kept.id });
      });
    });
  },
);
