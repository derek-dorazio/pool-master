/**
 * The one-time conversion of season codes to typed season places (10h.4b, #2442), against real
 * Postgres: migration 044810 turns every PROVIDER_CODE slot mapping that holds a season code into a
 * SEASON_PLACE row with its season type and the vendor's week or round, keeping vendor ids as
 * PROVIDER_CODE, and stops on a code it cannot read; migration 044820 does the same for the findings
 * that name a place. Each migration runs in a transaction that is rolled back. No mocks.
 */
import { join } from 'node:path';
import { expect } from '@jest/globals';
import type { Prisma } from '@prisma/client';
import { ProviderSeasonType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SlotProviderMatchType } from '@poolmaster/shared/domain';
import { placeOfMappingRow, seasonTypesOfMappings } from '../../../packages/core-api/src/adapters/prisma-slot-provider-place';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { migrationStatements } from '../../support/put-back-sql';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATIONS = join(__dirname, '../../../packages/core-api/prisma/migrations');
const MAPPINGS = 'sport_league_competition_slot_provider_mappings';
const FINDINGS = 'provider_sync_findings';

/** The NBA's reference row, which the baseline migration seeds. */
const NBA = '09f45f12-11be-43ac-bfa6-70a53f6e0169';

/** A season place written back as the code string it was held as before 10h.4b. */
const CODE_OF_PLACE = `CASE "provider_season_type" WHEN 'REGULAR_SEASON' THEN 'REG:' || "provider_place" WHEN 'POSTSEASON' THEN 'POST:' || "provider_place" ELSE 'PLAYIN' END`;

/** The slot mappings table as it was before migration 044810: season places held as PROVIDER_CODE code strings. */
const MAPPINGS_AS_BEFORE: readonly string[] = [
  'DROP INDEX "competition_slot_provider_mappings_season_place_key"',
  `ALTER TABLE "${MAPPINGS}" DROP CONSTRAINT "competition_slot_provider_mappings_value", DROP CONSTRAINT "competition_slot_provider_mappings_season_type", DROP CONSTRAINT "competition_slot_provider_mappings_place"`,
  `UPDATE "${MAPPINGS}" SET "match_type" = 'PROVIDER_CODE', "provider_value" = ${CODE_OF_PLACE} WHERE "match_type" = 'SEASON_PLACE'`,
  `ALTER TABLE "${MAPPINGS}" DROP COLUMN "provider_season_type", DROP COLUMN "provider_place"`,
  `ALTER TABLE "${MAPPINGS}" ADD CONSTRAINT "competition_slot_provider_mappings_value" CHECK (("match_type" IN ('CALENDAR_WEEK', 'DATE_WINDOW', 'REST_OF_PHASE')) = ("provider_value" IS NULL))`,
];

/** The findings table as it was before migration 044820: a place held as a code string in provider_value. */
const FINDINGS_AS_BEFORE: readonly string[] = [
  `ALTER TABLE "${FINDINGS}" DROP CONSTRAINT "provider_sync_findings_season_place", DROP CONSTRAINT "provider_sync_findings_place_has_season_type"`,
  `UPDATE "${FINDINGS}" SET "provider_value" = ${CODE_OF_PLACE} WHERE "provider_season_type" IS NOT NULL`,
  'DROP INDEX "provider_sync_findings_subject_key"',
  `ALTER TABLE "${FINDINGS}" DROP COLUMN "provider_season_type", DROP COLUMN "provider_place"`,
  `CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "${FINDINGS}"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "sync_kind", "participant_id", "season_slot_id") NULLS NOT DISTINCT`,
];

class Rollback extends Error {}

/**
 * Runs `before`, then the migration's statements, then `read`, in one transaction that is rolled
 * back: what `read` gave, or the error the migration raised.
 */
async function migrate<T>(migration: string, before: readonly string[], read: (tx: Prisma.TransactionClient) => Promise<T>, extra: readonly string[] = []) {
  const statements = migrationStatements(join(MIGRATIONS, migration, 'migration.sql'));
  let result = null as T | null;
  let failure: unknown = null;
  await getPrisma().$transaction(async (tx) => {
    for (const statement of [...before, ...extra]) await tx.$executeRawUnsafe(statement);
    try {
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
    } catch (error) {
      failure = error;
      throw new Rollback();
    }
    result = await read(tx);
    throw new Rollback();
  }, { timeout: 60_000 }).catch((error: unknown) => {
    if (!(error instanceof Rollback)) throw error;
  });
  return { result, failure };
}

/** Every slot mapping's id and the place it names, in one order. */
function mappingPlaces(prisma: Pick<Prisma.TransactionClient, 'sportLeagueCompetitionSlotProviderMapping'>) {
  return prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
    select: { id: true, matchType: true, providerValue: true, providerSeasonType: true, providerPlace: true },
    orderBy: { id: 'asc' },
  });
}

describe('Migration 044810 converts the season codes of slot mappings to typed season places (#2442)', () => {
  it('leaves every reference league\'s season codes as SEASON_PLACE rows, and no PROVIDER_CODE row holding one', async () => {
    const rows = await getPrisma().sportLeagueCompetitionSlotProviderMapping.findMany({ select: { matchType: true, providerValue: true } });

    expect(rows.filter((row) => row.matchType === SlotProviderMatchType.PROVIDER_CODE && /^(REG|POST|PLAYIN)/.test(row.providerValue ?? ''))).toEqual([]);
    expect(rows.filter((row) => row.matchType === SlotProviderMatchType.SEASON_PLACE && row.providerValue !== null)).toEqual([]);
    expect(await getPrisma().sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { sportLeagueId: NBA, matchType: SlotProviderMatchType.SEASON_PLACE },
      select: { providerSeasonType: true, providerPlace: true },
      orderBy: [{ providerSeasonType: 'asc' }, { providerPlace: 'asc' }],
    })).toEqual([
      { providerSeasonType: ProviderSeasonType.PLAY_IN, providerPlace: null },
      ...[1, 2, 3, 4].map((providerPlace) => ({ providerSeasonType: ProviderSeasonType.POSTSEASON, providerPlace })),
    ]);
  });

  it('turns each code back into the very season type and place it names, a play-in into its season type with no place, and keeps every other row as it was', async () => {
    const before = await mappingPlaces(getPrisma());

    const { result, failure } = await migrate('20271218044810_season_place_mappings', MAPPINGS_AS_BEFORE, mappingPlaces);

    expect(failure).toBeNull();
    expect(result).toEqual(before);
    expect(before.some((row) => row.matchType === SlotProviderMatchType.SEASON_PLACE)).toBe(true);
  });

  it('stops, converting nothing, on a PROVIDER_CODE row whose value looks like a season code it cannot read', async () => {
    const [row] = await getPrisma().sportLeagueCompetitionSlotProviderMapping.findMany({ where: { sportLeagueId: NBA, matchType: SlotProviderMatchType.SEASON_PLACE, providerSeasonType: ProviderSeasonType.POSTSEASON }, take: 1, select: { id: true } });

    const { failure } = await migrate('20271218044810_season_place_mappings', MAPPINGS_AS_BEFORE, mappingPlaces, [`UPDATE "${MAPPINGS}" SET "provider_value" = 'POST:final' WHERE "id" = '${row.id}'`]);

    expect(String(failure)).toContain('A PROVIDER_CODE slot mapping still holds a season code the conversion did not read');
  });
});

describe('A converted slot mapping row reads as the place its match type names (#2442)', () => {
  it('reads every reference SEASON_PLACE and PROVIDER_CODE row as a place, every other row as none, and a row missing its place columns as none', async () => {
    const rows = await mappingPlaces(getPrisma());
    const named = new Set<string>([SlotProviderMatchType.SEASON_PLACE, SlotProviderMatchType.PROVIDER_CODE]);

    expect(rows.filter((row) => (placeOfMappingRow(row) !== null) !== named.has(row.matchType))).toEqual([]);
    expect(placeOfMappingRow({ matchType: SlotProviderMatchType.SEASON_PLACE, providerValue: null, providerSeasonType: null, providerPlace: 2 })).toBeNull();
    expect(placeOfMappingRow({ matchType: SlotProviderMatchType.PROVIDER_CODE, providerValue: null, providerSeasonType: null, providerPlace: null })).toBeNull();
  });

  it('names each season type its SEASON_PLACE rows name once, in season order, and none for a row of another type or with no season type', () => {
    expect(seasonTypesOfMappings([
      { matchType: SlotProviderMatchType.SEASON_PLACE, providerSeasonType: ProviderSeasonType.POSTSEASON },
      { matchType: SlotProviderMatchType.CALENDAR_WEEK, providerSeasonType: null },
      { matchType: SlotProviderMatchType.SEASON_PLACE, providerSeasonType: null },
      { matchType: SlotProviderMatchType.SEASON_PLACE, providerSeasonType: ProviderSeasonType.REGULAR_SEASON },
      { matchType: SlotProviderMatchType.SEASON_PLACE, providerSeasonType: ProviderSeasonType.POSTSEASON },
    ])).toEqual([ProviderSeasonType.REGULAR_SEASON, ProviderSeasonType.POSTSEASON]);
  });
});

describe('Migration 044820 converts the season codes of sync findings to typed season places (#2442)', () => {
  it('converts an unmapped place\'s and an outside-season place\'s code to its season type and place, and keeps a vendor id and every other kind\'s value as it was', async () => {
    const prisma = getPrisma();
    const at = new Date('2027-01-10T00:00:00Z');
    const subject = { sportLeagueId: NBA, providerId: BALLDONTLIE_TEST_PROVIDER_ID, severity: ProviderSyncFindingSeverity.INFO, firstSeenAt: at, lastSeenAt: at, statusChangedAt: at };
    const findings = await Promise.all([
      prisma.providerSyncFinding.create({ data: { ...subject, kind: ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, providerSeasonType: ProviderSeasonType.POSTSEASON, providerPlace: 4 } }),
      prisma.providerSyncFinding.create({ data: { ...subject, kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON, providerSeasonType: ProviderSeasonType.PLAY_IN } }),
      prisma.providerSyncFinding.create({ data: { ...subject, kind: ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, providerValue: '17' } }),
      prisma.providerSyncFinding.create({ data: { ...subject, kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, providerValue: 'POST:2' } }),
    ]);
    const ids = findings.map((finding) => finding.id);
    const read = (tx: Prisma.TransactionClient) => tx.providerSyncFinding.findMany({ where: { id: { in: ids } }, select: { id: true, providerValue: true, providerSeasonType: true, providerPlace: true } });

    const { result, failure } = await migrate('20271218044820_finding_season_places', FINDINGS_AS_BEFORE, read);

    expect(failure).toBeNull();
    const byId = new Map((result ?? []).map((row) => [row.id, [row.providerValue, row.providerSeasonType, row.providerPlace]]));
    expect(ids.map((id) => byId.get(id))).toEqual([
      [null, ProviderSeasonType.POSTSEASON, 4],
      [null, ProviderSeasonType.PLAY_IN, null],
      ['17', null, null],
      ['POST:2', null, null],
    ]);
  });
});
