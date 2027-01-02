import { z } from 'zod';
import {
  pgaPlayerListSchema,
  pgaPlayerSchema,
  pgaPlayerSummarySchema,
  pgaResultRoundSchema,
  pgaTeeGroupListSchema,
  pgaTournamentCompetitorSchema,
  pgaTournamentCourseSchema,
  pgaTournamentListSchema,
  pgaTournamentResultSchema,
  pgaTournamentRoundSchema,
  pgaTournamentSchema,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/pga-contract';
import { toGolfRoundUpdates } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/pga-mapping';
import { balldontliePaginationSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { contractGapsAgainst } from '../../../support/balldontlie-contract-gaps';
import { describeErrors, loadVendorSpec, readBalldontlieFixture, vendorListOf } from '../../../support/balldontlie-vendor-spec';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';

/**
 * The BALLDONTLIE PGA TOUR contract, held three ways against the vendor's own published
 * OpenAPI document (vendored at tests/fixtures/balldontlie/openapi/pga.yml):
 *
 * 1. every fixture the adapter tests read fits the document's response schema, so no test
 *    passes on data the vendor would never send;
 * 2. every fixture parses with the adapter's own schemas, so the adapter reads what the
 *    document describes;
 * 3. every field the adapter reads is in the document with a type and nullability the adapter
 *    accepts, and every enum value the document lists is one the adapter handles.
 *
 * When the real API is reachable, `npm run balldontlie:contract-check` runs the same
 * schemas against live responses and diffs the live document against this copy.
 */

const spec = loadVendorSpec('pga');

type JsonSchema = Record<string, unknown>;

describe('BALLDONTLIE PGA fixtures', () => {
  const fixtures: Array<[file: string, path: string, adapterSchema: z.ZodType]> = [
    ['doc-example-tournaments.json', '/pga/v2/tournaments', pgaTournamentListSchema],
    ['tournaments-2026.json', '/pga/v2/tournaments', pgaTournamentListSchema],
    ['doc-example-tournament-competitors.json', '/pga/v2/tournament_competitors', vendorListOf(pgaTournamentCompetitorSchema)],
    ['tournament-competitors-41.json', '/pga/v2/tournament_competitors', vendorListOf(pgaTournamentCompetitorSchema)],
    ['doc-example-tournament-results.json', '/pga/v2/tournament_results', vendorListOf(pgaTournamentResultSchema)],
    ['tournament-results-41-live.json', '/pga/v2/tournament_results', vendorListOf(pgaTournamentResultSchema)],
    ['tournament-results-40-final.json', '/pga/v2/tournament_results', vendorListOf(pgaTournamentResultSchema)],
    ['players.json', '/pga/v1/players', pgaPlayerListSchema],
    ['doc-example-tee-times.json', '/pga/v2/tee_times', pgaTeeGroupListSchema],
    ['tee-times-41.json', '/pga/v2/tee_times', pgaTeeGroupListSchema],
  ];

  it.each(fixtures)('%s fits the vendor document\'s response schema for GET %s', (file, path) => {
    const validate = spec.responseValidator(path);
    const valid = validate(readBalldontlieFixture('pga', file));
    expect(describeErrors(validate)).toBe('');
    expect(valid).toBe(true);
  });

  it.each(fixtures)('%s parses with the adapter\'s schema for GET %s', (file, _path, adapterSchema) => {
    const parsed = adapterSchema.safeParse(readBalldontlieFixture('pga', file));
    expect(parsed.error?.issues ?? []).toEqual([]);
  });

  it('the vendor\'s documented examples are served verbatim, so a changed example shows up as a changed fixture', () => {
    const exampleFor = (path: string) => {
      const pathItem = z.object({
        get: z.object({ responses: z.object({ '200': z.object({ content: z.object({ 'application/json': z.object({ example: z.unknown() }) }) }) }) }),
      }).parse(spec.resolveRef(`#/paths/${path.replace(/\//g, '~1')}`));
      return pathItem.get.responses['200'].content['application/json'].example;
    };
    expect(readBalldontlieFixture('pga', 'doc-example-tournaments.json')).toEqual(exampleFor('/pga/v2/tournaments'));
    expect(readBalldontlieFixture('pga', 'doc-example-tournament-competitors.json')).toEqual(exampleFor('/pga/v2/tournament_competitors'));
    expect(readBalldontlieFixture('pga', 'doc-example-tournament-results.json')).toEqual(exampleFor('/pga/v2/tournament_results'));
    expect(readBalldontlieFixture('pga', 'doc-example-tee-times.json')).toEqual(exampleFor('/pga/v2/tee_times'));
  });
});

/**
 * Fields we read as always present that the vendor does not list as required, each with why
 * that is safe. Nothing else may be read as required unless the document requires it.
 */
const PRESENT_BY_REQUEST: ReadonlyMap<string, string> = new Map([
  ['PGATournamentV2.format_type', 'present when include_format=true, which every adapter read of /pga/v2/tournaments sends'],
  ['PGAPlayer.id', 'a player record with no id is not a player; every other player shape requires it'],
  ['PGAPlayer.display_name', 'the one name a golfer is shown by; PGAPlayerSummaryV2 requires it for the same golfers'],
]);

const contractGaps = contractGapsAgainst(spec, PRESENT_BY_REQUEST);

describe('BALLDONTLIE PGA fields the adapter reads', () => {
  const pairs: Array<[component: string, adapterSchema: z.ZodType]> = [
    ['PGATournamentV2', pgaTournamentSchema],
    ['PGATournamentRound', pgaTournamentRoundSchema],
    ['PGATournamentCourse', pgaTournamentCourseSchema],
    ['PGAPlayerSummaryV2', pgaPlayerSummarySchema],
    ['PGATournamentCompetitorV2', pgaTournamentCompetitorSchema],
    ['PGAPlayer', pgaPlayerSchema],
    ['PGATournamentResultV2', pgaTournamentResultSchema],
    ['PGAResultRoundV2', pgaResultRoundSchema],
    ['PGATeeGroupV2', pgaTeeGroupListSchema.shape.data.element],
    ['Pagination', balldontliePaginationSchema],
  ];

  it.each(pairs)('every field read from %s is documented with a type, nullability and value set the adapter accepts', (component, adapterSchema) => {
    const ours = z.toJSONSchema(adapterSchema, { io: 'input' }) as JsonSchema;
    expect(contractGaps(ours, spec.component(component), component)).toEqual([]);
  });

  it('flags a field the vendor makes nullable that the adapter reads as never null', () => {
    const strict = z.toJSONSchema(z.object({ end_date: z.iso.date() })) as JsonSchema;
    expect(contractGaps(strict, spec.component('PGATournamentV2'), 'PGATournamentV2')).toEqual([
      'PGATournamentV2.end_date: the vendor documents type null; the adapter accepts string',
    ]);
  });

  it('flags a field the adapter reads that the vendor does not document', () => {
    const invented = z.toJSONSchema(z.object({ tour_name: z.string() })) as JsonSchema;
    expect(contractGaps(invented, spec.component('PGATournamentV2'), 'PGATournamentV2')).toEqual([
      'PGATournamentV2.tour_name: the adapter reads it, but the vendor documents no such field',
    ]);
  });

  it('flags a documented enum value the adapter does not handle', () => {
    const partial = z.toJSONSchema(z.object({ type: z.enum(['PLAYER', 'TEAM']) })) as JsonSchema;
    expect(contractGaps(partial, spec.component('PGATournamentCompetitorV2'), 'PGATournamentCompetitorV2')).toEqual([
      'PGATournamentCompetitorV2.type: the vendor documents "CUP_TEAM", which the adapter does not handle',
      'PGATournamentCompetitorV2.type: the vendor documents "PAIRING", which the adapter does not handle',
    ]);
  });

  it('flags a fixed value set the adapter imposes on a field the vendor leaves free', () => {
    const narrowed = z.toJSONSchema(z.object({ position: z.enum(['1', 'CUT']).nullable() })) as JsonSchema;
    expect(contractGaps(narrowed, spec.component('PGATournamentResultV2'), 'PGATournamentResultV2')).toEqual([
      'PGATournamentResultV2.position: the adapter accepts only [1, CUT], but the vendor documents no fixed set',
    ]);
  });

  it('flags a field read as always present that the vendor does not require', () => {
    const optionalElsewhere = z.toJSONSchema(z.object({ owgr: z.number().int().nullable() })) as JsonSchema;
    // PGAPlayer declares no required list at all, so the vendor requires none of its fields.
    expect(contractGaps(optionalElsewhere, spec.component('PGAPlayer'), 'PGAPlayer')).toEqual([
      'PGAPlayer.owgr: the adapter reads it as always present, but the vendor does not list it as required',
    ]);
    const shape = { ...spec.component('PGATournamentV2'), required: ['id'] };
    const ours = z.toJSONSchema(z.object({ season: z.number().int() })) as JsonSchema;
    expect(contractGaps(ours, shape, 'PGATournamentV2')).toEqual([
      'PGATournamentV2.season: the adapter reads it as always present, but the vendor does not list it as required',
    ]);
  });

  it('flags a date read in a format the vendor does not document', () => {
    const asDateTime = z.toJSONSchema(z.object({ start_date: z.iso.datetime() })) as JsonSchema;
    expect(contractGaps(asDateTime, spec.component('PGATournamentV2'), 'PGATournamentV2')).toEqual([
      'PGATournamentV2.start_date: the adapter reads format date-time; the vendor documents date',
    ]);
  });
});

describe('BALLDONTLIE PGA places', () => {
  const tournaments = pgaTournamentListSchema.parse(readBalldontlieFixture('pga', 'tournaments-2026.json')).data;
  // Each vendored results fixture beside the vendor's own numeric position for each golfer.
  const vendored = ([[41, 'tournament-results-41-live.json'], [40, 'tournament-results-40-final.json']] as const).flatMap(([tournamentId, file]) => {
    const tournament = tournaments.find((entry) => entry.id === tournamentId);
    if (!tournament) throw new Error(`no tournament ${String(tournamentId)} in the vendored list`);
    const raw = readBalldontlieFixture('pga', file);
    const numeric = z.object({ data: z.array(z.object({ position_numeric: z.number().nullable() })) }).parse(raw);
    return vendorListOf(pgaTournamentResultSchema).parse(raw).data.map((result, index) => ({
      position: result.position,
      positionNumeric: numeric.data[index].position_numeric,
      places: toGolfRoundUpdates(tournament, result, BALLDONTLIE_PATHS.pga.results).map((update) => update.place ?? null),
    }));
  });

  it('carries the place every vendored position states as the vendor\'s own numeric position, tied when it shows a "T", and none for CUT or WD', () => {
    expect(vendored.map(({ position, positionNumeric, places }) => [position, places[0], positionNumeric])).toEqual([
      ['1', { position: 1, tied: false }, 1],
      ['T2', { position: 2, tied: true }, 2],
      ['T2', { position: 2, tied: true }, 2],
      ['CUT', null, null],
      ['1', { position: 1, tied: false }, 1],
      ['WD', null, null],
    ]);
    for (const { positionNumeric, places } of vendored) {
      expect(places.every((place) => (place?.position ?? null) === positionNumeric)).toBe(true);
    }
  });
});
