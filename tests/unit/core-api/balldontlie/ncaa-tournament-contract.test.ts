import { z } from 'zod';
import { balldontliePaginationSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import {
  NCAA_MEN,
  NCAA_WOMEN,
  ncaabBracketGameSchema,
  ncaabBracketListSchema,
  ncaaBracketGameSchema,
  ncaaBracketListSchema,
  ncaaBracketTeamSchema,
  ncaaPlayerListSchema,
  ncaaTeamListSchema,
  ncaaTeamSchema,
  type NcaaTournamentLeague,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-contract';
import { contractGapsAgainst } from '../../../support/balldontlie-contract-gaps';
import { describeErrors, loadVendorSpec, readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';

/**
 * The BALLDONTLIE NCAA tournament contract, men's and women's, held against the vendor's own
 * published OpenAPI documents (vendored at tests/fixtures/balldontlie/openapi/ncaab.yml and
 * ncaaw.yml), the way nfl-contract.test.ts holds the NFL's: every fixture fits its document and
 * parses with the adapter's schemas, and every field the adapter reads is documented in both,
 * with a type, nullability and value set it accepts. The documents give no response examples for
 * these paths, so every fixture is written to them.
 */

/** Each league's bracket schemas: the men's also reads each game's region, which only its document has. */
const leagues: Array<[
  name: string, league: NcaaTournamentLeague, code: 'ncaab' | 'ncaaw', prefix: 'NCAAB' | 'NCAAW', brackets: string[],
  gameSchema: z.ZodType, listSchema: z.ZodType, gamesGameSchema: z.ZodType, gamesListSchema: z.ZodType, gamesFiles: string[],
]> = [
  ['men\'s', NCAA_MEN, 'ncaab', 'NCAAB', ['bracket-2025.json', 'bracket-2026-partial.json'], ncaabBracketGameSchema, ncaabBracketListSchema, NCAA_MEN.gameSchema, NCAA_MEN.gameListSchema, ['games-conference-tournament-2026.json', 'games-tournament-day-2027.json']],
  ['women\'s', NCAA_WOMEN, 'ncaaw', 'NCAAW', ['bracket-2025.json'], ncaaBracketGameSchema, ncaaBracketListSchema, NCAA_WOMEN.gameSchema, NCAA_WOMEN.gameListSchema, ['games-conference-tournament-2026.json']],
];

describe.each(leagues)('BALLDONTLIE NCAA %s tournament', (_name, league, code, prefix, brackets, gameSchema, listSchema, gamesGameSchema, gamesListSchema, gamesFiles) => {
  const spec = loadVendorSpec(code);
  /** The documents require nothing on a team and only the state on a bracket game. */
  const contractGaps = contractGapsAgainst(spec, new Map());
  const fixtures: Array<[file: string, path: string, adapterSchema: z.ZodType]> = [
    ['teams.json', `/${code}/v1/teams`, ncaaTeamListSchema],
    ['players-active.json', `/${code}/v1/players/active`, ncaaPlayerListSchema],
    ...brackets.map((file): [string, string, z.ZodType] => [file, `/${code}/v1/bracket`, listSchema]),
    ...gamesFiles.map((file): [string, string, z.ZodType] => [file, `/${code}/v1/games`, gamesListSchema]),
  ];

  it.each(fixtures)('%s fits the vendor document\'s response schema for GET %s', (file, path) => {
    const validate = spec.responseValidator(path);
    const valid = validate(readBalldontlieFixture(code, file));
    expect(describeErrors(validate)).toBe('');
    expect(valid).toBe(true);
  });

  it.each(fixtures)('%s parses with the adapter\'s schema for GET %s', (file, _path, adapterSchema) => {
    const parsed = adapterSchema.safeParse(readBalldontlieFixture(code, file));
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it.each([
    [`${prefix}Bracket`, gameSchema],
    [`${prefix}BracketTeam`, ncaaBracketTeamSchema],
    [`${prefix}Team`, ncaaTeamSchema],
    [`${prefix}Player`, ncaaPlayerListSchema.shape.data.element],
    [`${prefix}Game`, gamesGameSchema],
    ['Pagination', balldontliePaginationSchema],
  ])('documents every field read from %s with a type, nullability and value set the adapter accepts', (component, adapterSchema) => {
    const ours = z.toJSONSchema(adapterSchema, { io: 'input' }) as Record<string, unknown>;
    expect(contractGaps(ours, spec.component(component), component)).toEqual([]);
  });

  it('flags a bracket side read as never null, since the vendor sends null while a side is to be decided', () => {
    const strict = z.toJSONSchema(z.object({ id: z.number().int().optional() })) as Record<string, unknown>;
    expect(contractGaps(strict, spec.component(`${prefix}BracketTeam`), `${prefix}BracketTeam`)).toEqual([
      expect.stringContaining(`${prefix}BracketTeam.id`),
    ]);
  });

  it('numbers the First Four and the championship as the rounds the league\'s slot provider mappings code (POST:1 to POST:7 men\'s, POST:0 to POST:6 women\'s)', () => {
    const round = spec.queryParameters(`/${code}/v1/bracket`).find((each) => each.name === 'round_id');
    // The vendor's own numbering, which the reference data's slot provider mappings code (#2442).
    expect(round?.schema).toMatchObject(league === NCAA_MEN ? { minimum: 1, maximum: 7 } : { minimum: 0, maximum: 6 });
  });

  it('reads each overtime\'s points from the lists the document describes as one score per overtime period, in the order played', () => {
    const component = spec.component(`${prefix}Game`) as { properties: Record<string, { description?: string } | undefined> };
    expect(component.properties['home_ot_scores']?.description).toBe('Array of home team scores for each overtime period');
    expect(component.properties['away_ot_scores']?.description).toBe('Array of away team scores for each overtime period');
  });

  it('asks for a day\'s games with the query parameter the games endpoint documents for it', () => {
    expect(spec.queryParameters(`/${code}/v1/games`).map((each) => each.name)).toContain('dates[]');
  });

  it('joins a bracket game to its games list row by the game id both documents name', () => {
    const bracket = spec.component(`${prefix}Bracket`) as { properties: Record<string, unknown> };
    const game = spec.component(`${prefix}Game`) as { properties: Record<string, unknown> };
    expect(bracket.properties).toHaveProperty('game_id');
    expect(game.properties).toHaveProperty('id');
  });

  it('asks for a season\'s bracket with the one query parameter the endpoint documents for it', () => {
    expect(spec.queryParameters(`/${code}/v1/bracket`).map((each) => each.name)).toContain('season');
  });
});
