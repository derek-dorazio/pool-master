/**
 * Every case of a background job payload is queued by production code (rules/testing-rules.md §9C
 * *Every case has a production caller*, #3016).
 *
 * A job payload names the job's cases with a typed discriminator (`z.discriminatedUnion('of', ...)`,
 * #3014) and may carry an enum value (`z.enum(ProviderCode)`). A case no production code queues is
 * dead: it keeps a branch of the job's runner, and a test of it, alive for no caller. So over every
 * `<Name>JobPayloadSchema` in core-api source, and every same-file `const` schema it names, each
 * value of a discriminator and each value of an enum field is sent by at least one object literal
 * in core-api source that TypeScript types as that payload (its fields resolve to the schema's).
 *
 * The value a producer sends is read from its type: a literal (`EventSyncOf.OWN_RUN`) or a union
 * of literals (each arm of a conditional) sends those values; any wider value (a row's provider
 * code, a payload passed on) sends every value, so the check is a floor. A field written in a
 * schema's own declaration is not a producer. Fails at zero; there is no baseline.
 *
 * Usage: `node scripts/check-job-cases.mjs` (`--list` prints each case with its producers).
 */
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

import { createProgram } from './query-call-sites.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PAYLOAD_SCHEMA = /JobPayloadSchema$/;

/** `z.<name>(...)` at the root of a chain such as `z.enum(E).describe(...)`: the root call, or null. */
function zodRootCall(node) {
  let current = node;
  while (current && ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
    const { expression, name } = current.expression;
    if (ts.isIdentifier(expression) && expression.text === 'z') return { name: name.text, call: current };
    current = expression;
  }
  return null;
}

/** The literal values of a type: each arm of a union of literals, or null for a wider type. */
export function literalValues(type) {
  const arms = type.isUnion() ? type.types : [type];
  const values = [];
  for (const arm of arms) {
    if (arm.isStringLiteral() || arm.isNumberLiteral()) values.push(String(arm.value));
    else return null;
  }
  return values;
}

/** The values a `z.enum(<arg>)` admits: an array's elements, or an enum object's member values. */
function enumValues(checker, argument) {
  if (!argument) return [];
  if (ts.isArrayLiteralExpression(argument)) {
    return argument.elements.flatMap((element) => literalValues(checker.getTypeAtLocation(element)) ?? []);
  }
  const type = checker.getTypeAtLocation(argument);
  return checker.getPropertiesOfType(type).flatMap((property) => literalValues(checker.getTypeOfSymbolAtLocation(property, argument)) ?? []);
}

/** Same-file `const` declarations by name, for schemas a payload schema names. */
function constsOf(source) {
  const consts = new Map();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) consts.set(declaration.name.text, declaration);
    }
  }
  return consts;
}

/**
 * The cases of every job payload schema in `sources`: `[{ schema, field, file, line, values,
 * nodes }]`, `nodes` the property assignments that declare the field (one per discriminated arm),
 * plus `schemaNodes`, every schema initializer (whose own fields are not producers).
 */
export function findJobCases(checker, sources) {
  const cases = new Map();
  const schemaNodes = [];
  const add = (schema, field, node, values) => {
    const key = `${schema}.${field}`;
    const source = node.getSourceFile();
    const entry = cases.get(key) ?? {
      schema, field, file: relative(repoRoot, source.fileName), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, values: new Set(), nodes: [],
    };
    for (const value of values) entry.values.add(value);
    entry.nodes.push(node);
    cases.set(key, entry);
  };
  for (const source of sources) {
    const consts = constsOf(source);
    for (const [name, declaration] of consts) {
      if (!PAYLOAD_SCHEMA.test(name)) continue;
      const seen = new Set([name]);
      const visitSchema = (initializer) => {
        schemaNodes.push(initializer);
        const walk = (node) => {
          if (ts.isIdentifier(node) && consts.has(node.text) && !seen.has(node.text)) {
            seen.add(node.text);
            const named = consts.get(node.text);
            if (zodRootCall(named.initializer) || ts.isCallExpression(named.initializer)) visitSchema(named.initializer);
          }
          const root = ts.isCallExpression(node) ? zodRootCall(node) : null;
          if (root?.name === 'discriminatedUnion' && root.call === node) {
            const [discriminator, arms] = node.arguments;
            if (discriminator && ts.isStringLiteral(discriminator) && arms && ts.isArrayLiteralExpression(arms)) {
              for (const arm of arms.elements) {
                const shape = ts.isCallExpression(arm) ? arm.arguments[0] : undefined;
                if (!shape || !ts.isObjectLiteralExpression(shape)) continue;
                const property = shape.properties.find((each) => ts.isPropertyAssignment(each) && each.name.getText() === discriminator.text);
                const literal = property && zodRootCall(property.initializer);
                if (literal?.name === 'literal') add(name, discriminator.text, property, literalValues(checker.getTypeAtLocation(literal.call.arguments[0])) ?? []);
              }
            }
          }
          if (ts.isPropertyAssignment(node)) {
            const root = zodRootCall(node.initializer);
            if (root?.name === 'enum') add(name, node.name.getText(), node, enumValues(checker, root.call.arguments[0]));
          }
          ts.forEachChild(node, walk);
        };
        walk(initializer);
      };
      visitSchema(declaration.initializer);
    }
  }
  return { cases: [...cases.values()], schemaNodes };
}

function skipParentheses(node) {
  return ts.isParenthesizedExpression(node) ? skipParentheses(node.expression) : node;
}

/** The payload fields a property of an object literal fills, by its contextual type's declarations. */
function fieldDeclarations(checker, objectLiteral, name) {
  const context = checker.getContextualType(objectLiteral);
  if (!context) return [];
  const arms = context.isUnion() ? context.types : [context];
  return arms.flatMap((arm) => arm.getProperty(name)?.getDeclarations() ?? []);
}

/**
 * Each case with the values production code sends: `[{ schema, field, file, line, values: [{ value,
 * producers: string[] }] }]`, a producer named `file:line`.
 */
export function readJobCases(program, isProduction = (file) => file.startsWith(`${repoRoot}/packages/core-api/src/`)) {
  const checker = program.getTypeChecker();
  const sources = program.getSourceFiles().filter((source) => !source.isDeclarationFile && isProduction(source.fileName));
  const { cases, schemaNodes } = findJobCases(checker, sources);
  const byNode = new Map(cases.flatMap((entry) => entry.nodes.map((node) => [node, entry])));
  const sent = new Map(cases.map((entry) => [entry, new Map([...entry.values].map((value) => [value, []]))]));
  const inSchema = (node) => schemaNodes.some((schema) => schema.getSourceFile() === node.getSourceFile() && node.pos >= schema.pos && node.end <= schema.end);
  // A field whose schema holds cases further in (a sub-object's discriminator, written in place or
  // in a same-file const it names): a value not written out as an object literal may hold any.
  const nested = new Map();
  const nestedIn = (declaration) => {
    if (nested.has(declaration)) return nested.get(declaration);
    const found = new Set();
    const consts = constsOf(declaration.getSourceFile());
    const followed = new Set();
    const walk = (node) => {
      if (node !== declaration && byNode.has(node)) found.add(byNode.get(node));
      if (ts.isIdentifier(node) && consts.has(node.text) && !followed.has(node.text)) {
        followed.add(node.text);
        walk(consts.get(node.text).initializer);
      }
      ts.forEachChild(node, walk);
    };
    walk(declaration);
    nested.set(declaration, [...found]);
    return nested.get(declaration);
  };
  const fieldNames = new Set(cases.flatMap((entry) => entry.nodes.map((node) => node.name.getText())));
  schemaNodes.forEach(function collect(node) {
    if (ts.isPropertyAssignment(node)) fieldNames.add(node.name.getText());
    ts.forEachChild(node, collect);
  });
  const send = (at, name, objectLiteral, valueType, opaque) => {
    if (!fieldNames.has(name)) return;
    for (const declaration of fieldDeclarations(checker, objectLiteral, name)) {
      if (!inSchema(declaration)) continue;
      const entry = byNode.get(declaration);
      if (entry) for (const each of literalValues(valueType()) ?? entry.values) sent.get(entry).get(each)?.push(at);
      if (opaque) for (const inner of nestedIn(declaration)) for (const each of inner.values) sent.get(inner).get(each).push(at);
    }
  };
  for (const source of sources) {
    const visit = (node) => {
      if (ts.isObjectLiteralExpression(node) && !inSchema(node) && node.properties.some((property) => ts.isSpreadAssignment(property) || (property.name && fieldNames.has(property.name.getText())))) {
        for (const property of node.properties) {
          const at = `${relative(repoRoot, source.fileName)}:${source.getLineAndCharacterOfPosition(property.getStart()).line + 1}`;
          if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
            const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
            send(at, property.name.getText(), node, () => checker.getTypeAtLocation(value), !ts.isObjectLiteralExpression(skipParentheses(value)));
          } else if (ts.isSpreadAssignment(property)) {
            // A spread sends each field its value has (each object arm of a conditional spread).
            const type = checker.getTypeAtLocation(property.expression);
            for (const arm of type.isUnion() ? type.types : [type]) {
              if (!(arm.flags & ts.TypeFlags.Object)) continue;
              for (const field of checker.getPropertiesOfType(arm)) {
                if (fieldNames.has(field.getName())) send(at, field.getName(), node, () => checker.getTypeOfSymbolAtLocation(field, property.expression), true);
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return cases.map((entry) => ({
    schema: entry.schema, field: entry.field, file: entry.file, line: entry.line,
    values: [...sent.get(entry)].map(([value, producers]) => ({ value, producers: [...new Set(producers)] })),
  }));
}

/** The cases no production code queues, one line each. */
export function checkJobCases(entries) {
  return entries.flatMap((entry) => entry.values
    .filter((value) => value.producers.length === 0)
    .map((value) => `${entry.file}:${entry.line} ${entry.schema} ${entry.field}: ${value.value}`));
}

function main(argv) {
  const entries = readJobCases(createProgram());
  if (argv.includes('--list')) {
    for (const entry of entries) for (const value of entry.values) console.log(`${entry.schema}\t${entry.field}=${value.value}\t${value.producers.join(', ') || '(none)'}`);
    return 0;
  }
  const findings = checkJobCases(entries);
  const valueCount = entries.reduce((total, entry) => total + entry.values.length, 0);
  console.log(`Job cases: ${valueCount} values of ${entries.length} job payload cases and enum fields, each queued by production code.`);
  if (findings.length === 0) return 0;
  console.error(`\nJob payload cases no production code queues (${findings.length}):`);
  for (const line of findings) console.error(`  ${line}`);
  console.error('Delete the case, the branch of the job that runs it and its tests, or narrow the enum to the values queued (rules/testing-rules.md §9C *Every case has a production caller*).');
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
