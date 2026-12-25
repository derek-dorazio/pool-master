/**
 * The admin override store's contract for an Event Field row's overrides (#3286): the same cases
 * against PrismaAdminOverrideRepository and the in-memory fake the field service tests use
 * (rules/testing-rules.md §2 *In-memory fakes*).
 */
import { randomUUID } from 'node:crypto';
import type { AdminOverrideRepository } from '@poolmaster/shared/db';
import { AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideLockScope, AdminOverrideSubject, ProviderCode, Sport, type AdminOverrideKey } from '@poolmaster/shared/domain';
import { linkedProviderEvent } from '../../support/event-edition';
import { InMemoryFieldRowOverrides } from '../../support/in-memory-admin-overrides';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { defineTiersByHand, tierSetSlot } from '../../support/event-tier-sets';
import { asWriteRouteCalls, cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, asWriteRoute } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

type FieldRowOverrides = Pick<AdminOverrideRepository, 'standingOverridesForFieldRows' | 'standingOverridesOn' | 'standingOverride' | 'open' | 'closeByAdmin'
  | 'standingOverridesToWrite' | 'standingOverridesOnValuationsOf' | 'standingTierPlacementsIn' | 'closeManyByAdmin' | 'openMany'>;

interface World {
  overrides: FieldRowOverrides;
  /** Two field rows of one event, by id, and the root admin who enters overrides on them. */
  rows: [string, string];
  /** The two rows' valuations in the event's one tier set, in the rows' order (#3287). */
  valuations: [string, string];
  sportEventId: string;
  /** The event's slot whose tier set the valuations are in. */
  sportEventSlotId: string;
  /** Puts a valuation in the set's tier of this key, as a tiering write leaves it. */
  placeInTier: (valuationId: string, tierKey: string) => Promise<void>;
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
        const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: `Golfer ${randomUUID().slice(0, 8)}`, participantType: 'INDIVIDUAL' } });
        return (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id }, select: { id: true } })).id;
      };
      const admin = (await createTestUser({ isRootAdmin: true })).user;
      const rows: [string, string] = [await rowOf(), await rowOf()];
      const slot = await tierSetSlot(prisma, event.id);
      const valuationOf = async (rowId: string) => (await prisma.sportEventSlotParticipantValuation.create({ data: { sportEventId: event.id, sportEventSlotId: slot.id, sportEventParticipantId: rowId }, select: { id: true } })).id;
      const tierIds = await defineTiersByHand(prisma, slot, [{ tierKey: 'tier-1', tierNumber: 1 }, { tierKey: 'tier-2', tierNumber: 2 }]);
      const placeInTier = async (valuationId: string, tierKey: string) => {
        await prisma.sportEventSlotParticipantValuation.update({ where: { id: valuationId }, data: { sportEventSlotTierId: tierIds.get(tierKey) ?? null } });
      };
      return { overrides: asWriteRouteCalls(integrationAdapters().adminOverrides), rows, valuations: [await valuationOf(rows[0]), await valuationOf(rows[1])], sportEventId: event.id, sportEventSlotId: slot.id, placeInTier, adminId: admin.id };
    },
    inMemory: () => {
      const tierOf = new Map<string, string>();
      return {
        overrides: new InMemoryFieldRowOverrides(() => 'event-1', (valuationId) => ({
          sportEventId: 'event-1',
          sportEventParticipantId: valuationId === 'valuation-1' ? 'row-1' : 'row-2',
          sportEventSlotId: 'event-slot-1',
          seasonSlotId: 'season-slot-1',
          tierKey: tierOf.get(valuationId) ?? null,
        })),
        rows: ['row-1', 'row-2'],
        valuations: ['valuation-1', 'valuation-2'],
        sportEventId: 'event-1',
        sportEventSlotId: 'event-slot-1',
        placeInTier: async (valuationId: string, tierKey: string) => { tierOf.set(valuationId, tierKey); },
        adminId: 'admin-1',
      };
    },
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

    describe('AdminOverrideRepository.standingOverridesToWrite', () => {
      it('answers the event\'s standing overrides of the facts asked, on its rows and their valuations, and none of another fact or a closed one (#3287)', async () => {
        const current = world();
        const [mine, other] = current.valuations;
        const tier = await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: mine }, AdminOverrideKind.CORRECTION);
        await open(current, rankingOf(current.rows[0]));
        await close(current, (await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: other }, AdminOverrideKind.CORRECTION)).id);

        // It takes the event's lock, so it runs in a unit of work as its writers do.
        const standing = await asWriteRoute(() => current.overrides.standingOverridesToWrite({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: current.sportEventId }, [AdminOverrideFact.SLOT_VALUATION_TIER, AdminOverrideFact.SLOT_VALUATION_PRICE]));

        expect(standing.map((override) => [override.id, override.fact, override.subjectId])).toEqual([[tier.id, AdminOverrideFact.SLOT_VALUATION_TIER, mine]]);
      });
    });

    describe('AdminOverrideRepository.standingOverridesOnValuationsOf', () => {
      it('answers the standing tier and price overrides of the named rows\' valuations, none of another row\'s, of the row itself or a closed one (#3287)', async () => {
        const current = world();
        const [mineRow] = current.rows;
        const [mine, other] = current.valuations;
        const price = await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_PRICE, subjectId: mine }, AdminOverrideKind.CORRECTION);
        await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: other }, AdminOverrideKind.CORRECTION);
        await open(current, rankingOf(mineRow));
        await close(current, (await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: mine }, AdminOverrideKind.CORRECTION)).id);

        const standing = await current.overrides.standingOverridesOnValuationsOf(current.sportEventId, [mineRow]);

        expect(standing.map((override) => [override.id, override.fact, override.subjectId])).toEqual([[price.id, AdminOverrideFact.SLOT_VALUATION_PRICE, mine]]);
        await expect(current.overrides.standingOverridesOnValuationsOf(current.sportEventId, [])).resolves.toEqual([]);
      });
    });

    describe('AdminOverrideRepository.standingTierPlacementsIn', () => {
      it('answers each standing tier override of a valuation in a tier of the slot\'s set with its row and tier key, and none of a valuation in no tier, a price override or a closed one (#3287)', async () => {
        const current = world();
        const [mineRow] = current.rows;
        const [mine, other] = current.valuations;
        await current.placeInTier(mine, 'tier-2');
        const placed = await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: mine }, AdminOverrideKind.CORRECTION);
        await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_PRICE, subjectId: mine }, AdminOverrideKind.CORRECTION);
        // The other row's override stands, but its valuation is in no tier.
        await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: other }, AdminOverrideKind.CORRECTION);

        await expect(current.overrides.standingTierPlacementsIn(current.sportEventId, current.sportEventSlotId)).resolves.toEqual([
          { overrideId: placed.id, sportEventParticipantId: mineRow, tierKey: 'tier-2' },
        ]);
        await close(current, placed.id);
        await expect(current.overrides.standingTierPlacementsIn(current.sportEventId, current.sportEventSlotId)).resolves.toEqual([]);
      });
    });

    describe('AdminOverrideRepository.openMany', () => {
      it('opens every entry together, each standing on its own subject with its fact, kind and note (#3287)', async () => {
        const current = world();
        const [first, second] = current.valuations;
        const entry = (subject: AdminOverrideKey) => ({ subject, kind: AdminOverrideKind.CORRECTION, enteredByUserId: current.adminId, enteredAt: ENTERED_AT, note: 'Placed by hand.' });

        await current.overrides.openMany([entry({ fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: first }), entry({ fact: AdminOverrideFact.SLOT_VALUATION_PRICE, subjectId: second })]);

        const standing = await current.overrides.standingOverridesOn(AdminOverrideSubject.SLOT_VALUATION, [first, second]);
        expect(standing.map(({ fact, subjectId, kind, note }) => ({ fact, subjectId, kind, note })).sort((left, right) => left.fact.localeCompare(right.fact))).toEqual([
          { fact: AdminOverrideFact.SLOT_VALUATION_PRICE, subjectId: second, kind: AdminOverrideKind.CORRECTION, note: 'Placed by hand.' },
          { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: first, kind: AdminOverrideKind.CORRECTION, note: 'Placed by hand.' },
        ]);
      });

      it('opens nothing for no entries', async () => {
        const current = world();
        await current.overrides.openMany([]);
        expect(await current.overrides.standingOverridesOn(AdminOverrideSubject.SLOT_VALUATION, current.valuations)).toEqual([]);
      });
    });

    describe('AdminOverrideRepository.closeManyByAdmin', () => {
      it('closes the named standing overrides together and answers their ids, leaving one not named standing and one already closed out of the answer (#3287, #3284 slices 7+8)', async () => {
        const current = world();
        const [first, second] = current.valuations;
        const one = await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: first }, AdminOverrideKind.CORRECTION);
        const two = await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_PRICE, subjectId: first }, AdminOverrideKind.CORRECTION);
        const kept = await open(current, { fact: AdminOverrideFact.SLOT_VALUATION_TIER, subjectId: second }, AdminOverrideKind.CORRECTION);
        const closeOf = (overrideId: string) => ({ overrideId, close: { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: current.adminId, closedAt: ENTERED_AT, closedValue: 'tier-2' } });

        await expect(current.overrides.closeManyByAdmin([closeOf(one.id), closeOf(two.id)])).resolves.toEqual([one.id, two.id]);
        await expect(current.overrides.closeManyByAdmin([closeOf(two.id)])).resolves.toEqual([]);

        const standing = await current.overrides.standingOverridesOn(AdminOverrideSubject.SLOT_VALUATION, [first, second]);
        expect(standing.map((override) => override.id)).toEqual([kept.id]);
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
