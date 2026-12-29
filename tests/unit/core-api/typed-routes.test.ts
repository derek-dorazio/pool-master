/**
 * The typed form of a module's route declarations (#4085, `packages/core-api/src/core/typed-routes.ts`):
 * a `list...` operation accepts only a `listResponse` envelope as its 200, and its description is
 * written from that envelope. The compile-time cases are checked when the tests are type-checked
 * (`npm run typecheck:tests`); removing a `@ts-expect-error` line makes that check fail.
 */
import type { FastifySchema } from 'fastify';
import { z } from 'zod';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { listResponse, listResponseRef, summarySchema } from '@poolmaster/shared/dto/summary-detail';
import { typedRoutes } from '../../../packages/core-api/src/core/typed-routes';
import { bareTestFastify } from '../../support/test-fastify';

const WidgetSummary = summarySchema('WidgetSummaryDto', { id: z.string(), name: z.string() }, {}, { what: 'A widget', holds: 'its id and its name', leavesOut: 'parts', detail: 'WidgetDetailDto' });
const WidgetList = listResponse('WidgetListResponse', 'widgets', WidgetSummary, { purpose: 'The widgets of a shelf, for the shelf page.', detail: 'getWidget', dontUseFor: [] });
const handler = () => ({ widgets: [] });

/** The schemas Fastify was given, by operation id. */
function declared(declare: (routes: ReturnType<typeof typedRoutes>) => void): Map<string, FastifySchema> {
  const fastify = bareTestFastify();
  const schemas = new Map<string, FastifySchema>();
  fastify.addHook('onRoute', (route) => {
    if (route.schema?.operationId !== undefined) schemas.set(route.schema.operationId, route.schema);
  });
  declare(typedRoutes(fastify));
  return schemas;
}

describe('typedRoutes', () => {
  it('writes a list route\'s description from its envelope, followed by what the route itself says', () => {
    const schemas = declared((routes) => {
      routes.get('/widgets', { schema: { operationId: 'listWidgets', description: 'By name. Members of the shelf.', response: { 200: listResponseRef(WidgetList) } }, handler });
      routes.get('/bare-widgets', { schema: { operationId: 'listBareWidgets', response: { 200: listResponseRef(WidgetList) } }, handler });
    });
    expect(schemas.get('listWidgets')?.description).toBe(
      'Purpose: The widgets of a shelf, for the shelf page. Returns: `WidgetSummaryDto` rows: its id and its name. No parts. Detail: `getWidget`.'
      + ' Don\'t use for: one row\'s parts (use `getWidget`). By name. Members of the shelf.',
    );
    expect(schemas.get('listBareWidgets')?.description).toBe(
      'Purpose: The widgets of a shelf, for the shelf page. Returns: `WidgetSummaryDto` rows: its id and its name. No parts. Detail: `getWidget`.'
      + ' Don\'t use for: one row\'s parts (use `getWidget`).',
    );
  });

  it('passes a route that is not a list to Fastify as given, on each method', () => {
    const schemas = declared((routes) => {
      routes.get('/widgets/:id', { schema: { operationId: 'getWidget', description: 'One widget.', response: { 200: schemaRef('WidgetSummaryDto') } }, handler });
      routes.post('/widgets', { schema: { operationId: 'createWidget', description: 'Makes one.' }, handler });
      routes.put('/widgets/:id', { schema: { operationId: 'replaceWidget', description: 'Replaces one.' }, handler });
      routes.patch('/widgets/:id', { schema: { operationId: 'updateWidget', description: 'Changes one.' }, handler });
      routes.delete('/widgets/:id', { schema: { operationId: 'deleteWidget', description: 'Removes one.' }, handler });
    });
    expect([...schemas].map(([operationId, schema]) => [operationId, schema.description])).toEqual([
      ['getWidget', 'One widget.'],
      ['createWidget', 'Makes one.'],
      ['replaceWidget', 'Replaces one.'],
      ['updateWidget', 'Changes one.'],
      ['deleteWidget', 'Removes one.'],
    ]);
  });

  it('refuses at compile time a list operation whose 200 is a plain schema reference, an inline schema, or missing', () => {
    const refused = (routes: ReturnType<typeof typedRoutes>) => {
      // @ts-expect-error A list's 200 is the reference listResponseRef makes, not a plain schemaRef.
      routes.get('/widgets', { schema: { operationId: 'listWidgets', response: { 200: schemaRef('WidgetListResponse') } }, handler });
      // @ts-expect-error Nor an envelope written in place.
      routes.get('/widgets', { schema: { operationId: 'listWidgets', response: { 200: { type: 'object' } } }, handler });
      // @ts-expect-error Nor no 200 at all.
      routes.get('/widgets', { schema: { operationId: 'listWidgets' }, handler });
    };
    expect(refused).toBeInstanceOf(Function);
  });

  it('refuses at compile time a route whose operation id is not a literal, so a list cannot leave the hold through a constant or a type argument', () => {
    const refused = (routes: ReturnType<typeof typedRoutes>) => {
      const held = { operationId: 'listWidgets', response: { 200: schemaRef('WidgetListResponse') } };
      // @ts-expect-error A schema in a plain constant widens its operation id to string.
      routes.get('/widgets', { schema: held, handler });
      // @ts-expect-error An explicit type argument stops the schema being inferred, so its operation id is string.
      routes.get<{ Querystring: { name: string } }>('/widgets', { schema: { operationId: 'listWidgets', response: { 200: { type: 'object' } } }, handler });
      // @ts-expect-error A route with no operation id is refused too.
      routes.get('/widgets', { schema: { description: 'No id.' }, handler });
      const literal = { operationId: 'getWidget', description: 'One widget.' } as const;
      routes.get('/widgets/:id', { schema: literal, handler });
    };
    expect(refused).toBeInstanceOf(Function);
  });
});
