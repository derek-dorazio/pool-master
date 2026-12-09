/**
 * core-api builds each distinct response serializer once, against only the shared schemas its
 * route references (#808, #2555).
 *
 * Every serializer build adds and checks the shared DTO schemas it is handed, so building one per
 * route and status code against all of them made boot time grow with serializers × components
 * until QA's task missed its health-check window. These tests count builds, and the shared
 * schemas each build is handed, through the factory the cache wraps.
 */
import { expect } from '@jest/globals';
import Fastify from 'fastify';
import { SerializerSelector, type SerializerFactory } from '@fastify/fast-json-stringify-compiler';
import { FASTIFY_AJV_OPTIONS } from '../../../packages/core-api/src/plugins/string-transforms';
import { cachedSerializerFactory } from '../../../packages/core-api/src/plugins/serializer-cache';

const ERROR_BODY = { type: 'object', properties: { error: { type: 'string' } } } as const;
const ITEM_BODY = { type: 'object', properties: { id: { type: 'string' }, total: { type: 'number' } } } as const;

/** The default fast-json-stringify factory, counting the serializers it compiles. */
function countingFactory(): { factory: SerializerFactory; builds: () => number; handed: () => string[][] } {
  let builds = 0;
  const handed: string[][] = [];
  const real = SerializerSelector();
  const factory: SerializerFactory = (externalSchemas, options) => {
    const compile = real(externalSchemas, options);
    return (route) => {
      builds += 1;
      handed.push(typeof externalSchemas === 'object' && externalSchemas !== null ? Object.keys(externalSchemas).sort() : []);
      return compile(route);
    };
  };
  return { factory, builds: () => builds, handed: () => handed };
}

async function appWithRoutes(buildSerializer: SerializerFactory) {
  const app = Fastify({ logger: false, ajv: FASTIFY_AJV_OPTIONS, schemaController: { compilersFactory: { buildSerializer } } });
  for (const path of ['/a', '/b', '/c']) {
    app.get(path, {
      schema: { response: { 200: ITEM_BODY, 400: ERROR_BODY, 404: ERROR_BODY } },
      handler: (request, reply) => (request.headers['x-fail'] === 'yes'
        ? reply.code(404).send({ error: 'not found', secret: 'dropped' })
        : { id: path, total: 3, secret: 'dropped' }),
    });
  }
  await app.ready();
  return app;
}

describe('cachedSerializerFactory', () => {
  it('compiles each distinct response schema once, however many routes and status codes share it', async () => {
    const counter = countingFactory();
    const app = await appWithRoutes(cachedSerializerFactory(counter.factory));

    expect(counter.builds()).toBe(2);
    await app.close();
  });

  it('shares compiled serializers across encapsulated plugins that reference the same shared schema', async () => {
    const counter = countingFactory();
    const app = Fastify({
      logger: false,
      ajv: FASTIFY_AJV_OPTIONS,
      schemaController: { compilersFactory: { buildSerializer: cachedSerializerFactory(counter.factory) } },
    });
    app.addSchema({ $id: 'Item', ...ITEM_BODY });
    for (const path of ['/a', '/b', '/c']) {
      app.register((child, _options, done) => {
        child.get(path, { schema: { response: { 200: { $ref: 'Item#' } } }, handler: () => ({ id: path, total: 1 }) });
        done();
      });
    }
    await app.ready();

    expect(counter.builds()).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/c' })).body).toBe('{"id":"/c","total":1}');
    await app.close();
  });

  it('still serializes each route by its own schema, dropping fields the schema does not declare', async () => {
    const app = await appWithRoutes(cachedSerializerFactory(countingFactory().factory));

    const ok = await app.inject({ method: 'GET', url: '/b' });
    const missing = await app.inject({ method: 'GET', url: '/c', headers: { 'x-fail': 'yes' } });

    expect(ok.body).toBe('{"id":"/b","total":3}');
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toBe('{"error":"not found"}');
    await app.close();
  });

  it('hands each build only the shared schemas its route references, following references between them', async () => {
    const counter = countingFactory();
    const app = Fastify({
      logger: false,
      ajv: FASTIFY_AJV_OPTIONS,
      schemaController: { compilersFactory: { buildSerializer: cachedSerializerFactory(counter.factory) } },
    });
    app.addSchema({ $id: 'Item', ...ITEM_BODY });
    app.addSchema({ $id: 'Page', type: 'object', properties: { items: { type: 'array', items: { $ref: 'Item#' } } } });
    app.addSchema({ $id: 'Unused', ...ERROR_BODY });
    app.get('/page', { schema: { response: { 200: { $ref: 'Page#' } } }, handler: () => ({ items: [{ id: 'x', total: 2, secret: 'dropped' }] }) });
    await app.ready();

    expect(counter.handed()).toEqual([['Item', 'Page']]);
    expect((await app.inject({ method: 'GET', url: '/page' })).body).toBe('{"items":[{"id":"x","total":2}]}');
    await app.close();
  });

  it('reuses a serializer in a plugin that adds a shared schema its route does not use', async () => {
    const counter = countingFactory();
    const app = Fastify({
      logger: false,
      ajv: FASTIFY_AJV_OPTIONS,
      schemaController: { compilersFactory: { buildSerializer: cachedSerializerFactory(counter.factory) } },
    });
    app.addSchema({ $id: 'Item', ...ITEM_BODY });
    app.get('/a', { schema: { response: { 200: { $ref: 'Item#' } } }, handler: () => ({ id: 'a', total: 1 }) });
    app.register((child, _options, done) => {
      child.addSchema({ $id: 'ChildOnly', ...ERROR_BODY });
      child.get('/b', { schema: { response: { 200: { $ref: 'Item#' } } }, handler: () => ({ id: 'b', total: 1 }) });
      done();
    });
    await app.ready();

    expect(counter.builds()).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/b' })).body).toBe('{"id":"b","total":1}');
    await app.close();
  });
});
