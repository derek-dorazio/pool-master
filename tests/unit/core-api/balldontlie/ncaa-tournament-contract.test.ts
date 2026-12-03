import { z } from 'zod';
import { balldontliePaginationSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import {
  ncaabBracketGameSchema,
  ncaabBracketListSchema,
  ncaaBracketGameSchema,
  ncaaBracketListSchema,
  ncaaBracketTeamSchema,
  ncaaTeamListSchema,
  ncaaTeamSchema,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-contract';
import { NCAA_MEN, NCAA_WOMEN, type NcaaTournamentLeague } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-mapping';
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
const leagues: Array<[name: string, league: NcaaTournamentLeague, code: 'ncaab' | 'ncaaw', prefix: 'NCAAB' | 'NCAAW', brackets: string[], gameSchema: z.ZodType, listSchema: z.ZodType]> = [
  ['men\'s', NCAA_MEN, 'ncaab', 'NCAAB', ['bracket-2025.json', 'bracket-2026-partial.json'], ncaabBracketGameSchema, ncaabBracketListSchema],
  ['women\'s', NCAA_WOMEN, 'ncaaw', 'NCAAW', ['bracket-2025.json'], ncaaBracketGameSchema, ncaaBracketListSchema],
];

describe.each(leagues)('BALLDONTLIE NCAA %s tournament', (_name, league, code, prefix, brackets, gameSchema, listSchema) => {
  const spec = loadVendorSpec(code);
  /** The documents require nothing on a team and only the state on a bracket game. */
  const contractGaps = contractGapsAgainst(spec, new Map());
  const fixtures: Array<[file: string, path: string, adapterSchema: z.ZodType]> = [
    ['teams.json', `/${code}/v1/teams`, ncaaTeamListSchema],
    ...brackets.map((file): [string, string, z.ZodType] => [file, `/${code}/v1/bracket`, listSchema]),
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

  it('asks for a season\'s bracket with the one query parameter the endpoint documents for it', () => {
    expect(spec.queryParameters(`/${code}/v1/bracket`).map((each) => each.name)).toContain('season');
  });
});
