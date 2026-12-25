import { z } from 'zod';
import { balldontliePaginationSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import {
  soccerMatchListSchema,
  soccerMatchSchema,
  soccerRosterListSchema,
  soccerTeamListSchema,
  soccerTeamSchema,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/soccer-contract';
import { contractGapsAgainst } from '../../../support/balldontlie-contract-gaps';
import { describeErrors, loadVendorSpec, readBalldontlieFixture, readRecordedResponse } from '../../../support/balldontlie-vendor-spec';

/**
 * The BALLDONTLIE contract of a soccer league read by matchweek (#3857), held against each such
 * league's own published OpenAPI document (vendored at tests/fixtures/balldontlie/openapi/epl.yml
 * and mls.yml), the way nfl-contract.test.ts holds the NFL's: every fixture fits its document and
 * parses with the adapter's schemas, and every field the shared reader reads is documented in each
 * document, with a type, nullability and value set it accepts. The two documents must agree on
 * every field the reader reads, so a later change to one fails here by name.
 */

/** Each league read by matchweek, by its vendored document and its row of the endpoint table. */
const LEAGUES = [
  ['epl', BALLDONTLIE_PATHS.epl],
  ['mls', BALLDONTLIE_PATHS.mls],
] as const;

/** The document requires nothing on a team and only the state on a match. */
const gapsOf = (document: string) => contractGapsAgainst(loadVendorSpec(document), new Map());

/** The Premier League's matches and teams, written to its document, and MLS's teams as recorded. */
const fixtures: Array<[file: string, document: string, path: string, read: () => unknown, adapterSchema: z.ZodType]> = [
  ['epl/teams-2026.json', 'epl', BALLDONTLIE_PATHS.epl.teams, () => readBalldontlieFixture('epl', 'teams-2026.json'), soccerTeamListSchema],
  ['epl/matches-2026.json', 'epl', BALLDONTLIE_PATHS.epl.games, () => readBalldontlieFixture('epl', 'matches-2026.json'), soccerMatchListSchema],
  ['mls/recorded-teams-2025.json', 'mls', BALLDONTLIE_PATHS.mls.teams, () => readRecordedResponse('mls', 'recorded-teams-2025.json'), soccerTeamListSchema],
  ['mls/recorded-rosters-2025.json', 'mls', BALLDONTLIE_PATHS.mls.rosters, () => readRecordedResponse('mls', 'recorded-rosters-2025.json'), soccerRosterListSchema],
  ['epl/recorded-rosters-2025.json', 'epl', BALLDONTLIE_PATHS.epl.rosters, () => readRecordedResponse('epl', 'recorded-rosters-2025.json'), soccerRosterListSchema],
];

/** A component's properties, as the schema the adapter reads names them, from one document. */
function readFields(document: string, component: string, adapterSchema: z.ZodType): Record<string, unknown> {
  const ours = z.toJSONSchema(adapterSchema, { io: 'input' }) as { properties?: Record<string, unknown> };
  const theirs = loadVendorSpec(document).component(component) as { properties?: Record<string, unknown> };
  return Object.fromEntries(Object.keys(ours.properties ?? {}).map((field) => [field, theirs.properties?.[field] ?? null]));
}

describe('BALLDONTLIE contract of the soccer leagues read by matchweek', () => {
  it.each(fixtures)('%s fits the vendor document\'s response schema for its GET', (_file, document, path, read) => {
    const validate = loadVendorSpec(document).responseValidator(path);
    const valid = validate(read());
    expect(describeErrors(validate)).toBe('');
    expect(valid).toBe(true);
  });

  it.each(fixtures)('%s parses with the adapter\'s schema', (_file, _document, _path, read, adapterSchema) => {
    const parsed = adapterSchema.safeParse(read());
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  describe.each(LEAGUES)('the %s document', (document) => {
    it.each([
      ['SoccerMatch', soccerMatchSchema],
      ['SoccerTeam', soccerTeamSchema],
      ['SoccerRoster', soccerRosterListSchema.shape.data.element],
      ['Pagination', balldontliePaginationSchema],
    ])('documents every field read from %s with a type, nullability and value set the adapter accepts', (component, adapterSchema) => {
      const ours = z.toJSONSchema(adapterSchema, { io: 'input' }) as Record<string, unknown>;
      expect(gapsOf(document)(ours, loadVendorSpec(document).component(component), component)).toEqual([]);
    });

    it('flags a match\'s round number read as never null, since the vendor documents it nullable', () => {
      const strict = z.toJSONSchema(z.object({ round_number: z.number().int().optional() })) as Record<string, unknown>;
      expect(gapsOf(document)(strict, loadVendorSpec(document).component('SoccerMatch'), 'SoccerMatch')).toEqual([
        expect.stringContaining('SoccerMatch.round_number'),
      ]);
    });
  });

  it.each(LEAGUES)('asks for a %s season\'s matches and teams with the season parameter each endpoint documents, which offers no matchweek filter', (document, paths) => {
    const spec = loadVendorSpec(document);
    expect(spec.queryParameters(paths.games).map((each) => each.name)).toEqual(expect.arrayContaining(['season', 'cursor', 'per_page']));
    expect(spec.queryParameters(paths.games).map((each) => each.name)).not.toContain('round_number');
    expect(spec.queryParameters(paths.teams).map((each) => each.name)).toEqual(['season']);
  });

  it.each([
    ['SoccerMatch', soccerMatchSchema],
    ['SoccerTeam', soccerTeamSchema],
    ['SoccerRoster', soccerRosterListSchema.shape.data.element],
  ])('finds the Premier League and MLS documents describing every field the shared reader reads from %s the same way', (component, adapterSchema) => {
    expect(readFields('mls', component, adapterSchema)).toEqual(readFields('epl', component, adapterSchema));
  });
});
