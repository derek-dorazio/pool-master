/**
 * #192 — the named-component registry.
 *
 * These cover the registry's contract. The document-level invariants (that a
 * registered schema actually reaches `components.schemas` under its own name, and
 * that a route $refs it) live in openapi-named-components.test.ts, because those can
 * only be observed on the generated artifact.
 */
import { z } from 'zod';
import type * as RegistryModule from '../../../packages/shared/dto/schema-registry';

type Registry = typeof RegistryModule;

describe('#192: named OpenAPI component registry', () => {
  // The registry is process-wide module state, so each case loads its own copy of the module.
  let registerSchema: Registry['registerSchema'];
  let registeredSchemas: Registry['registeredSchemas'];
  let schemaRef: Registry['schemaRef'];
  let registerWireSchema: Registry['registerWireSchema'];
  beforeEach(() => {
    jest.isolateModules(() => {
      ({ registerSchema, registerWireSchema, registeredSchemas, schemaRef } = jest.requireActual<Registry>('../../../packages/shared/dto/schema-registry'));
    });
  });

  it('rule: returns the schema it was given, so registration composes inline', () => {
    const schema = z.object({ a: z.string() });
    expect(registerSchema('Thing', schema)).toBe(schema);
  });

  it('rule: publishes registered schemas for the components plugin', () => {
    const a = z.object({ a: z.string() });
    const b = z.object({ b: z.number() });
    registerSchema('A', a);
    registerSchema('B', b);
    expect(registeredSchemas()).toEqual([
      { name: 'A', schema: a, side: 'ONLY' },
      { name: 'B', schema: b, side: 'ONLY' },
    ]);
  });

  it('rule: a schema registered for its wire side is published with that side, and the same name on the other side is refused', () => {
    const wire = z.object({ at: z.string() });
    expect(registerWireSchema('Wire', wire)).toBe(wire);
    expect(registeredSchemas()).toEqual([{ name: 'Wire', schema: wire, side: 'WIRE' }]);
    expect(() => registerSchema('Wire', wire)).toThrow('Duplicate OpenAPI component name "Wire"');
  });

  it('rule: re-registering the SAME schema under one name is a no-op', () => {
    // Module import order can register a schema more than once; that is benign.
    const schema = z.object({ a: z.string() });
    registerSchema('Thing', schema);
    registerSchema('Thing', schema);
    expect(registeredSchemas()).toHaveLength(1);
  });

  it('rule: two DIFFERENT schemas under one name throws at registration', () => {
    // This is the drift #192 exists to remove. It must fail at startup rather than
    // letting the last registration silently win and publish the wrong shape.
    registerSchema('Thing', z.object({ a: z.string() }));
    expect(() => registerSchema('Thing', z.object({ b: z.number() })))
      .toThrow(/Duplicate OpenAPI component name "Thing"/);
  });

  it('rule: schemaRef emits Fastify $id syntax, not an OpenAPI document pointer', () => {
    // Fastify resolves route $refs against addSchema($id); it knows nothing about
    // components.schemas. Using '#/components/schemas/X' here fails at boot with
    // `Cannot find reference`, which is how the mechanism was settled.
    registerSchema('Thing', z.object({ a: z.string() }));
    expect(schemaRef('Thing')).toEqual({ $ref: 'Thing#' });
  });

  it('rule: referencing an unregistered component throws with a usable message', () => {
    expect(() => schemaRef('Missing'))
      .toThrow(/No registered OpenAPI component named "Missing"/);
  });
});
