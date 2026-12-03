import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Prisma } from '@prisma/client';

/**
 * A comment that makes a raw statement's text new to Prisma's statement cache. A migration test
 * that puts an old enum type back inside a rolled-back transaction makes a new type each time, and
 * a statement prepared against the type a previous test made fails with "cache lookup failed for
 * type"; start each statement that casts to a put-back type with this.
 */
export function uncachedStatement(): Prisma.Sql {
  return Prisma.raw(`/* ${randomUUID()} */`);
}

/**
 * The game picks table as it was before 10h.2f.2b (migration 043510) let a bracket pick name a
 * play-in-fed seat: no seat column and no one-holder check, and every pick names its team. A
 * migration written before it puts this first, inside its rolled-back transaction.
 */
export const GAME_PICKS_AS_BEFORE_FED_SEAT: readonly string[] = [
  'ALTER TABLE "contest_entry_round_match_predictions" DROP CONSTRAINT "contest_entry_round_match_predictions_holder_check", DROP COLUMN "fed_season_seat_id", ALTER COLUMN "sport_event_participant_id" SET NOT NULL',
];

/**
 * The game picks table under its name before #2016 part D renamed it (contest_entry_round_match_predictions),
 * with its keys and indexes: a migration written before that rename puts these first, inside its
 * rolled-back transaction, and runs as it was written.
 */
export const GAME_PICKS_TABLE_AS_BEFORE_RENAME: readonly string[] = [
  'ALTER TABLE "contest_entry_round_match_predictions" RENAME TO "contest_entry_match_predictions"',
  ...([
    ['pkey', 'pkey'],
    ['confidence_positive', 'confidence_positive'],
    ['contest_entry_id_fkey', 'contest_entry_id_fkey'],
    ['side_fkey', 'side_fkey'],
    ['sport_event_particip_fkey', 'sport_event_participant_id_fkey'],
    ['sport_event_round_ma_fkey', 'sport_event_round_match_id_fkey'],
  ] as const).map(([renamed, before]) =>
    `ALTER TABLE "contest_entry_match_predictions" RENAME CONSTRAINT "contest_entry_round_match_predictions_${renamed}" TO "contest_entry_match_predictions_${before}"`),
  ...([
    ['sport_event_participa_idx', 'sport_event_participant_id_idx'],
    ['contest_entry_id_spor_key', 'contest_entry_id_sport_even_key'],
    ['sport_event_round_mat_idx', 'sport_event_round_match_id__idx'],
  ] as const).map(([renamed, before]) =>
    `ALTER INDEX "contest_entry_round_match_predictions_${renamed}" RENAME TO "contest_entry_match_predictions_${before}"`),
];

/** The tables whose `contest_type` column was `selection_type` before #2192. */
const CONTEST_TYPE_TABLES = ['contests', 'contest_config_templates'];

/**
 * A migration written before #2192 renamed the selection type to the contest type, run as it was
 * written: its statements between putting the old column name back and taking the new one again,
 * so the rows a test wrote before and reads after keep the schema's names.
 */
export function asBeforeContestTypeRename(statements: readonly string[]): string[] {
  return [
    ...CONTEST_TYPE_TABLES.map((table) => `ALTER TABLE "${table}" RENAME COLUMN "contest_type" TO "selection_type"`),
    ...statements,
    ...CONTEST_TYPE_TABLES.map((table) => `ALTER TABLE "${table}" RENAME COLUMN "selection_type" TO "contest_type"`),
  ];
}

/**
 * A migration file's statements in order, its comments left out, so a migration test can run them
 * one by one on put-back tables: a DO block's own semicolons stay inside it.
 */
export function migrationStatements(file: string): string[] {
  const text = readFileSync(file, 'utf8').replace(/^\s*--.*$/gm, '');
  const statements: string[] = [];
  let current = '';
  let inBlock = false;
  for (const line of text.split('\n')) {
    current += `${line}\n`;
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inBlock = !inBlock;
    if (!inBlock && /;\s*$/.test(line)) {
      statements.push(current.trim().replace(/;$/, ''));
      current = '';
    }
  }
  return statements.filter((statement) => statement.length > 0);
}

const SEATS = 'sport_league_season_competition_slot_bracket_seats';

/**
 * The seats as they were before 10h.3a (migration 043800) seated the World Cup's round of 32: its
 * seats are gone (the thirds' among them, which hold a seed and no group), the seed groups' provider
 * values are gone, and a seat's seed and group are null together again.
 */
export const SEATS_AS_BEFORE_WORLD_CUP_SEATS: readonly string[] = [
  `DELETE FROM "${SEATS}" WHERE "sport_league_id" = '1015d5a8-22d1-482d-ba6a-d41c672e32b8'`,
  'DELETE FROM "sport_league_competition_slot_bracket_seats" WHERE "sport_league_competition_id" IN (SELECT "id" FROM "sport_league_competitions" WHERE "sport_league_id" = \'1015d5a8-22d1-482d-ba6a-d41c672e32b8\')',
  'DROP TABLE "sport_league_competition_seed_group_provider_mappings"',
  `ALTER TABLE "${SEATS}" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_seed_line_check", ADD CONSTRAINT "sport_league_season_slot_bracket_seats_seed_line_check" CHECK (("seed_group_id" IS NULL) = ("seed" IS NULL))`,
  'ALTER TABLE "sport_league_competition_slot_bracket_seats" DROP CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_line_check", ADD CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_line_check" CHECK (("seed_group_id" IS NULL) = ("seed" IS NULL))',
];

/**
 * The seats as they were before 10h.2h (migration 043500) gave the NBA its play-in: the timeless
 * play-in links and the Season links' copy of them are gone, and so are the play-in slot's seats.
 */
export const SEATS_AS_BEFORE_NBA_PLAY_IN: readonly string[] = [
  // The World Cup's round of 32 a later migration (043800) seats, its thirds with no group, go first.
  ...SEATS_AS_BEFORE_WORLD_CUP_SEATS,
  'ALTER TABLE "sport_league_season_competition_play_in_links" DROP COLUMN "definition_link_id"',
  'DROP TABLE "sport_league_competition_play_in_links"',
  'DROP INDEX "sport_league_competition_slot_bracket_seats_competition_id_key"',
  `DELETE FROM "${SEATS}" WHERE "sport_league_competition_slot_id" IN (SELECT "id" FROM "sport_league_competition_slots" WHERE "key" = 'PLAY_IN' AND "sport_league_id" = '09f45f12-11be-43ac-bfa6-70a53f6e0169')`,
  `DELETE FROM "sport_league_competition_slot_bracket_seats" WHERE "sport_league_competition_slot_id" IN (SELECT "id" FROM "sport_league_competition_slots" WHERE "key" = 'PLAY_IN' AND "sport_league_id" = '09f45f12-11be-43ac-bfa6-70a53f6e0169')`,
];

/**
 * The seats as they were before 10h.2f.2 (migration 042910) added the play-in links: the link table
 * is gone, the First Four seats with no seed line are gone, and every seat holds a seed line again.
 */
export const SEATS_AS_BEFORE_PLAY_IN_LINKS: readonly string[] = [
  ...SEATS_AS_BEFORE_NBA_PLAY_IN,
  'DROP TABLE "sport_league_season_competition_play_in_links"',
  'DROP TYPE "PrismaPlayInOutcome"',
  'DROP INDEX "sport_league_season_competition_slots_season_competition_id_key"',
  'DROP INDEX "sport_league_season_slot_bracket_seats_competition_id_key"',
  `DELETE FROM "${SEATS}" WHERE "seed" IS NULL`,
  'DELETE FROM "sport_league_competition_slot_bracket_seats" WHERE "seed" IS NULL',
  `ALTER TABLE "${SEATS}" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_seed_line_check", ALTER COLUMN "seed_group_id" SET NOT NULL, ALTER COLUMN "seed" SET NOT NULL`,
  'ALTER TABLE "sport_league_competition_slot_bracket_seats" DROP CONSTRAINT "sport_league_competition_slot_bracket_seats_seed_line_check", ALTER COLUMN "seed_group_id" SET NOT NULL, ALTER COLUMN "seed" SET NOT NULL',
];

/**
 * The Season bracket seats as they were before 10h.2c.5 (migration 037600) gave each its Season
 * competition and test flag and the one-real-seat-per-team key: a migration written before it puts
 * these first, inside its rolled-back transaction, and runs on the tables it was written for.
 */
export const SEATS_AS_BEFORE_SEED_ON_SEAT: readonly string[] = [
  // The play-in links a later migration (042910) keys on the seats' Season competition go first.
  ...SEATS_AS_BEFORE_PLAY_IN_LINKS,
  'DROP INDEX "sport_league_season_slot_bracket_seats_competition_team_key"',
  `ALTER TABLE "${SEATS}" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey"`,
  'DROP INDEX "sport_league_season_slot_bracket_seats_season_slot_idx"',
  'DROP INDEX "sport_league_season_competition_slots_seat_target_key"',
  'CREATE UNIQUE INDEX "sport_league_season_competition_slots_season_definition_id_key" ON "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "id")',
  `CREATE INDEX "sport_league_season_slot_bracket_seats_season_slot_idx" ON "${SEATS}"("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id")`,
  `ALTER TABLE "${SEATS}" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey" FOREIGN KEY ("sport_league_season_id", "sport_league_competition_slot_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_season_id", "sport_league_competition_slot_id", "id") ON DELETE CASCADE ON UPDATE CASCADE`,
  `ALTER TABLE "${SEATS}" DROP COLUMN "sport_league_season_competition_id", DROP COLUMN "is_test_data"`,
];

/**
 * The seats as they were before 10h.2f.1b (migration 042600) seated the NCAA tournaments' round of
 * 64 in their regions: those definition seats and their Season copies are gone.
 */
export const SEATS_AS_BEFORE_NCAA_ROUND_OF_64: readonly string[] = [
  ...SEATS_AS_BEFORE_PLAY_IN_LINKS,
  `DELETE FROM "${SEATS}" WHERE "seed_group_id" IN (SELECT "id" FROM "sport_league_competition_seed_groups" WHERE "code" IN ('REGION_1', 'REGION_2', 'REGION_3', 'REGION_4'))`,
  `DELETE FROM "sport_league_competition_slot_bracket_seats" WHERE "seed_group_id" IN (SELECT "id" FROM "sport_league_competition_seed_groups" WHERE "code" IN ('REGION_1', 'REGION_2', 'REGION_3', 'REGION_4'))`,
];

/**
 * The bracket tables as they were before 10h.2f.1 (migration 041500) gave each match its
 * seed group's id and each seed group a Season name: a match holds its region's copied label
 * again, the groups that migration adds are gone, and no group says whether it is named each
 * Season. A migration test puts these first, inside its rolled-back transaction.
 */
export const MATCHES_AS_BEFORE_SEED_GROUP_NAMES: readonly string[] = [
  // The NCAA round-of-64 seats a later migration (042600) seats in those regions go first.
  ...SEATS_AS_BEFORE_NCAA_ROUND_OF_64,
  'DROP TABLE "sport_league_season_competition_seed_groups"',
  'DROP INDEX "sport_league_season_competitions_competition_id_key"',
  'ALTER TABLE "sport_event_round_matches" DROP COLUMN "seed_group_id"',
  'ALTER TABLE "sport_event_round_matches" ADD COLUMN "region_label" VARCHAR(40)',
  `DELETE FROM "sport_league_competition_seed_groups" WHERE "code" IN ('REGION_1', 'REGION_2', 'REGION_3', 'REGION_4', 'TOP_QUARTER', 'SECOND_QUARTER', 'THIRD_QUARTER', 'BOTTOM_QUARTER')
    OR ("sport_league_id" = '1d4245e7-27e5-4386-bb2f-fad87ef7b8e5' AND "code" IN ('EAST', 'WEST'))`,
  'ALTER TABLE "sport_league_competition_seed_groups" DROP COLUMN "named_per_season"',
];

/**
 * The Season roster row as it was before #2337 moved its team onto its Season team row: the team
 * named by participant, and no key into the Season's team list. A migration written before that
 * puts this first, inside its rolled-back transaction, so the Season team list it changes has no
 * roster key depending on it.
 */
export const ROSTER_ROWS_AS_BEFORE_SEASON_TEAM: readonly string[] = [
  'ALTER TABLE "sport_league_season_participant_teams" DROP CONSTRAINT "sport_league_season_participant_teams_season_team_fkey"',
  'DROP INDEX "sport_league_season_participant_teams_season_team_idx"',
  'ALTER TABLE "sport_league_season_participant_teams" DROP COLUMN "season_team_id"',
  'ALTER TABLE "sport_league_season_participant_teams" ADD COLUMN "team_participant_id" UUID',
];

/**
 * A league's points table and a finish's stored points as they were before 20e (#2035, migration
 * 045500) made them profiles: the scale enum, a league's scale (STANDARD unless set) and custom
 * list, and the points a finish was settled with. Rows already there take STANDARD and 0 points.
 * A crowned cup's frozen table is not put back: no migration test before 20e crowns a cup.
 */
export const POINTS_AS_BEFORE_PROFILES: readonly string[] = [
  'CREATE TYPE "PrismaCupPointsScale" AS ENUM (\'STANDARD\', \'TOP_TEN\', \'FIELD_BEATEN\', \'CUSTOM\')',
  'ALTER TABLE "leagues" ADD COLUMN "cup_points_scale" "PrismaCupPointsScale" NOT NULL DEFAULT \'STANDARD\', ADD COLUMN "cup_custom_points" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[]',
  'ALTER TABLE "leagues" ADD CONSTRAINT "leagues_cup_custom_points_check" CHECK (("cup_points_scale" = \'CUSTOM\'::"PrismaCupPointsScale") = (cardinality("cup_custom_points") > 0))',
  'ALTER TABLE "contest_squad_finishes" ADD COLUMN "points" INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE "contest_squad_finishes" ALTER COLUMN "points" DROP DEFAULT',
];

/**
 * Everything as it was before 20e (#2035, migration 045500): no profile tables, enums or profile
 * columns, and the old points columns back (`POINTS_AS_BEFORE_PROFILES`) with a crowned cup's
 * frozen table, so the migration itself can run. A cup already crowned takes STANDARD.
 */
export const PROFILES_AS_BEFORE: readonly string[] = [
  'ALTER TABLE "cups" DROP CONSTRAINT "cups_crowned_check"',
  'ALTER TABLE "leagues" DROP COLUMN "platform_points_profile_id", DROP COLUMN "platform_championship_profile_id"',
  'ALTER TABLE "cups" DROP COLUMN "crowned_points_profile_id"',
  'ALTER TABLE "league_championship_years" DROP COLUMN "platform_points_profile_id", DROP COLUMN "platform_championship_profile_id"',
  'DROP TABLE "platform_points_profile_places", "platform_points_profiles", "platform_championship_profiles"',
  'DROP TYPE "PrismaPointsProfileKind", "PrismaChampionshipCounting"',
  ...POINTS_AS_BEFORE_PROFILES,
  'ALTER TABLE "cups" ADD COLUMN "crowned_points_scale" "PrismaCupPointsScale", ADD COLUMN "crowned_custom_points" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[]',
  'UPDATE "cups" SET "crowned_points_scale" = \'STANDARD\' WHERE "status" = \'CROWNED\'',
  'ALTER TABLE "cups" ADD CONSTRAINT "cups_crowned_check" CHECK (((("status" = \'CROWNED\'::"PrismaCupStatus") = ("crowned_at" IS NOT NULL)) AND (("status" = \'CROWNED\'::"PrismaCupStatus") = ("crowned_points_scale" IS NOT NULL)) AND ((NOT ("crowned_points_scale" IS DISTINCT FROM \'CUSTOM\'::"PrismaCupPointsScale")) = (cardinality("crowned_custom_points") > 0))))',
];

/**
 * Cup weights as they were before 20c (#2023, migration 045300) took them out: the weight enum, a
 * contest's own weight, NORMAL unless set, and the weight a finish was settled with. Rows already
 * there take NORMAL. The points profiles that came after are put back first.
 */
export const CUP_WEIGHTS_AS_BEFORE_REMOVAL: readonly string[] = [
  ...POINTS_AS_BEFORE_PROFILES,
  'CREATE TYPE "PrismaCupWeight" AS ENUM (\'NORMAL\', \'BONUS\', \'DOUBLE\', \'NOT_COUNTED\')',
  'ALTER TABLE "contests" ADD COLUMN "cup_weight" "PrismaCupWeight" NOT NULL DEFAULT \'NORMAL\'',
  'ALTER TABLE "contest_squad_finishes" ADD COLUMN "weight" "PrismaCupWeight" NOT NULL DEFAULT \'NORMAL\'',
  'ALTER TABLE "contest_squad_finishes" ALTER COLUMN "weight" DROP DEFAULT',
];

/**
 * The finishes as they were before 20b (#2022, migration 044700) made them a contest's squad
 * finishes: the league's year finishes, with their own `year` and settled time, keyed to the
 * contest by its id alone. A migration written before that puts this first, inside its rolled-back
 * transaction; rows already there take the moment of the put-back as their settled time. The
 * squad key is its plain id again, as #2335's league-scoped key came with it. Cup weights are put
 * back first, since they went after.
 */
export const FINISHES_AS_BEFORE_CONTEST_SQUAD_FINISHES: readonly string[] = [
  ...CUP_WEIGHTS_AS_BEFORE_REMOVAL,
  'ALTER TABLE "contest_squad_finishes" DROP CONSTRAINT "contest_squad_finishes_contest_fkey"',
  'DROP INDEX "contests_id_league_id_championship_year_key"',
  'ALTER TABLE "contest_squad_finishes" DROP CONSTRAINT "contest_squad_finishes_squad_fkey"',
  'DROP INDEX "contest_squad_finishes_squad_id_league_id_idx"',
  'DROP INDEX "squads_id_league_id_key"',
  'CREATE INDEX "league_year_finishes_squad_id_idx" ON "contest_squad_finishes"("squad_id")',
  'ALTER TABLE "contest_squad_finishes" RENAME CONSTRAINT "contest_squad_finishes_pkey" TO "league_year_finishes_pkey"',
  'ALTER INDEX "contest_squad_finishes_contest_id_squad_id_key" RENAME TO "league_year_finishes_contest_id_squad_id_key"',
  'ALTER INDEX "contest_squad_finishes_league_id_championship_year_idx" RENAME TO "league_year_finishes_league_id_year_idx"',
  'ALTER TABLE "contest_squad_finishes" RENAME CONSTRAINT "contest_squad_finishes_league_id_fkey" TO "league_year_finishes_league_id_fkey"',
  'ALTER TABLE "contest_squad_finishes" RENAME COLUMN "championship_year" TO "year"',
  'ALTER TABLE "contest_squad_finishes" ADD COLUMN "settled_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP',
  'ALTER TABLE "contest_squad_finishes" ALTER COLUMN "settled_at" DROP DEFAULT',
  'ALTER TABLE "contest_squad_finishes" RENAME TO "league_year_finishes"',
  'ALTER TABLE "league_year_finishes" ADD CONSTRAINT "league_year_finishes_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE',
  'ALTER TABLE "league_year_finishes" ADD CONSTRAINT "league_year_finishes_squad_id_fkey" FOREIGN KEY ("squad_id") REFERENCES "squads"("id") ON DELETE CASCADE ON UPDATE CASCADE',
];
