/**
 * Compiles each distinct response serializer once, against only the shared schemas it uses
 * (#808, #2555).
 *
 * Fastify builds a fast-json-stringify serializer for every route and status code, and hands each
 * build every schema registered with `addSchema`: all of the shared DTO components. Each build
 * adds and checks that whole set again, so boot time grew with serializers × components. On QA's
 * quarter-vCPU task that pushed startup past the load balancer's health-check window, and the
 * deploys failed.
 *
 * So this factory hands each build only the shared schemas its route schema reaches through
 * `$ref` (directly or through another shared schema), and keys each compiled serializer by its
 * schema and those shared schemas, reusing it across routes, status codes and encapsulated
 * plugins. A serializer is a pure function of its schema and the schemas it references, so
 * neither the narrowing nor the sharing changes any response.
 */
import type { FastifyServerOptions } from 'fastify';
import { SerializerSelector, type Serializer, type SerializerFactory } from '@fastify/fast-json-stringify-compiler';

type SchemaStore = Readonly<Record<string, unknown>>;

/** The id a `$ref` such as `Name#` or `Name#/properties/x` points into. */
function refId(ref: string): string {
  const hash = ref.indexOf('#');
  return hash === -1 ? ref : ref.slice(0, hash);
}

/** The shared schemas `schema` reaches through `$ref`, following references between them. */
function referencedSchemas(schema: unknown, store: SchemaStore): Record<string, unknown> {
  const reached: Record<string, unknown> = {};
  const pending: unknown[] = [schema];
  while (pending.length > 0) {
    const node = pending.pop();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
    } else if (node !== null && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === '$ref' && typeof value === 'string') {
          const id = refId(value);
          if (id !== '' && !(id in reached) && id in store) {
            reached[id] = store[id];
            pending.push(store[id]);
          }
        } else {
          pending.push(value);
        }
      }
    }
  }
  return reached;
}

export function cachedSerializerFactory(build: SerializerFactory = SerializerSelector()): SerializerFactory {
  // Fastify asks for a fresh compiler in every encapsulated plugin that adds a schema, so the
  // cache outlives one compiler.
  const cache = new Map<string, Serializer>();
  return (externalSchemas, options) => {
    const store = (externalSchemas ?? {}) as SchemaStore;
    const optionsKey = JSON.stringify(options ?? null);
    return (route) => {
      const schemas = referencedSchemas(route.schema, store);
      const key = JSON.stringify([optionsKey, route.schema, schemas]);
      let serializer = cache.get(key);
      if (serializer === undefined) {
        serializer = build(schemas, options)(route);
        cache.set(key, serializer);
      }
      return serializer;
    };
  };
}

/** The schema controller every core-api Fastify instance is built with. */
export const FASTIFY_SCHEMA_CONTROLLER: NonNullable<FastifyServerOptions['schemaController']> = {
  compilersFactory: { buildSerializer: cachedSerializerFactory() },
};
