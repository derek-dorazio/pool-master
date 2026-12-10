import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { checkJobCases, readJobCases } from './check-job-cases.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '__virtual-job-cases__');

/** A program of virtual files beside the repo's node_modules, so `zod` resolves. */
function programOf(files) {
  const paths = Object.fromEntries(Object.entries(files).map(([name, text]) => [resolve(root, name), text]));
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => (name in paths ? ts.createSourceFile(name, paths[name], version, true) : getSourceFile(name, version));
  host.fileExists = ((exists) => (name) => name in paths || exists(name))(host.fileExists.bind(host));
  host.readFile = ((read) => (name) => paths[name] ?? read(name))(host.readFile.bind(host));
  host.directoryExists = ((exists) => (name) => name === root || (exists ? exists(name) : false))(host.directoryExists?.bind(host));
  return ts.createProgram(Object.keys(paths), options, host);
}

const SCHEMA = `
import { z } from 'zod';
export const KindOf = { A: 'A', B: 'B', C: 'C' } as const;
export const Color = { RED: 'RED', BLUE: 'BLUE' } as const;
export const ThingJobPayloadSchema = z.discriminatedUnion('of', [
  z.object({ of: z.literal(KindOf.A), id: z.string() }),
  z.object({ of: z.literal(KindOf.B), id: z.string() }),
  z.object({ of: z.literal(KindOf.C), id: z.string() }),
]);
export type ThingJobPayload = z.infer<typeof ThingJobPayloadSchema>;
export const PaintJobPayloadSchema = z.object({ color: z.enum(Color) });
export type PaintJobPayload = z.infer<typeof PaintJobPayloadSchema>;
export function queueThing(payload: ThingJobPayload): void { void payload; }
export function queuePaint(payload: PaintJobPayload): void { void payload; }
`;

function casesOf(producer) {
  const program = programOf({ 'schema.ts': SCHEMA, 'producer.ts': producer });
  return checkJobCases(readJobCases(program, (file) => file.startsWith(root))).map((line) => line.replace(/^.*?(\w+JobPayloadSchema)/, '$1'));
}

describe('check-job-cases', () => {
  it('fails a payload case no production code queues, and passes one queued by a typed literal', () => {
    assert.deepEqual(casesOf(`import { KindOf, queueThing, queuePaint, Color } from './schema';
      queueThing({ of: KindOf.A, id: 'x' }); queueThing({ of: KindOf.B, id: 'y' }); queuePaint({ color: Color.RED }); queuePaint({ color: Color.BLUE });`),
    ['ThingJobPayloadSchema of: C']);
  });

  it('counts each arm of a conditional case, and does not count the schema\'s own declaration as a producer', () => {
    assert.deepEqual(casesOf(`import { KindOf, queueThing } from './schema';
      export function f(flag: boolean) { queueThing(flag ? { of: KindOf.A, id: 'x' } : { of: KindOf.C, id: 'x' }); }`),
    ['ThingJobPayloadSchema of: B', 'PaintJobPayloadSchema color: RED', 'PaintJobPayloadSchema color: BLUE']);
  });

  it('counts a value it cannot narrow (a row\'s enum value) as sending every value of an enum field', () => {
    assert.deepEqual(casesOf(`import { KindOf, queueThing, queuePaint, type PaintJobPayload } from './schema';
      export function f(row: { color: PaintJobPayload['color'] }, of: (typeof KindOf)[keyof typeof KindOf]) { queuePaint({ color: row.color }); queueThing({ of, id: 'x' }); }`),
    []);
  });
});
