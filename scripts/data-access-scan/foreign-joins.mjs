/**
 * Every place a query reaches a table another owner holds: an adapter class whose queries start
 * on the tables of more than one owner, and a query whose `include`, `select` or `_count` follows
 * a relation into another owner's model. The owner of each model is read from the one table,
 * `ModelOwners` (`packages/shared/db/model-owners.ts`); this file keeps no list of
 * its own. Relations are read from the Prisma schema.
 *
 * What it shows: a fact asked of a table by going around its owner's named functions
 * (`rules/architecture-rules.md` §5 *Every data call says what it is for*). The types stop an
 * adapter built for one owner from querying another owner's table directly; they do not stop a
 * relation followed from an owned model, nor an adapter still built on the whole client. A
 * `where`, an order or a count on another owner's table is not listed: its owner exports the ones on
 * its facts by name, which review holds. Once an owner's tables are
 * behind its named functions, nothing here should name them; a place that does is a finding
 * against that hold.
 *
 * A tool of the `wide-scan` skill and nothing else. It is no check: it is in no gate, it exits
 * zero whatever it finds, and its output is never committed or compared with an earlier run.
 *
 * Limits: an `include` or `select` built by a function call, or spread from a value this cannot
 * resolve to an object literal, is listed as not followed.
 *
 * Usage: `node scripts/data-access-scan/foreign-joins.mjs`
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import { createProgram, findQueryCallSites } from '../query-call-sites.mjs';
import { repoRoot } from './program.mjs';

const OWNERS_FILE = 'packages/shared/db/model-owners.ts';
const SCHEMA_FILE = 'packages/core-api/prisma/schema.prisma';

/** Model name to owner, read from the `ModelOwners` interface. */
export function readModelOwners(sourceText) {
  const source = ts.createSourceFile('model-owners.ts', sourceText, ts.ScriptTarget.Latest, true);
  const owners = new Map();
  const visit = (node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === 'ModelOwners') {
      const collect = (inner) => {
        if (ts.isPropertySignature(inner) && inner.type && ts.isLiteralTypeNode(inner.type) && ts.isStringLiteral(inner.type.literal)) owners.set(inner.name.getText(), inner.type.literal.text);
        ts.forEachChild(inner, collect);
      };
      collect(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return owners;
}

/** Model name to its relation fields and the model each reaches, read from the Prisma schema. */
export function readRelations(schemaText) {
  const models = new Map();
  for (const match of schemaText.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) models.set(match[1], match[2]);
  const relations = new Map();
  for (const [model, body] of models) {
    const fields = new Map();
    for (const line of body.split('\n')) {
      const field = /^\s+(\w+)\s+(\w+)(\[\]|\?)?(\s|$)/.exec(line);
      if (field && models.has(field[2])) fields.set(field[1], field[2]);
    }
    relations.set(model, fields);
  }
  return relations;
}

const unwrap = (node) => {
  let current = node;
  while (current && (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current))) current = current.expression;
  return current;
};

/** The object literal an expression is, through a `const` it names; null when it is built some other way. */
function objectLiteralOf(checker, node, depth = 0) {
  const expression = unwrap(node);
  if (!expression || depth > 6) return null;
  if (ts.isObjectLiteralExpression(expression)) return expression;
  if (ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression)) {
    let symbol = checker.getSymbolAtLocation(ts.isIdentifier(expression) ? expression : expression.name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.declarations?.[0];
    const initializer = declaration && (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration) || ts.isPropertyDeclaration(declaration)) ? declaration.initializer : null;
    return initializer ? objectLiteralOf(checker, initializer, depth + 1) : null;
  }
  return null;
}

/** The properties of an object literal with its resolvable spreads laid in; `unresolved` counts what could not be read. */
function propertiesOf(checker, literal, state) {
  const properties = [];
  for (const property of literal.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = objectLiteralOf(checker, property.expression);
      if (spread) properties.push(...propertiesOf(checker, spread, state));
      else state.unresolved += 1;
    } else if (ts.isPropertyAssignment(property)) properties.push([property.name.getText(), property.initializer]);
    else if (ts.isShorthandPropertyAssignment(property)) properties.push([property.name.getText(), property.name]);
  }
  return properties;
}

/** The relations a query's arguments follow from `model`, as paths (`sides.participant`) with the model each reaches. */
function reaches(checker, relations, argument, model, path, out, state) {
  const literal = objectLiteralOf(checker, argument);
  if (!literal) return void (state.unresolved += 1);
  for (const [key, value] of propertiesOf(checker, literal, state)) {
    if (key !== 'include' && key !== 'select') continue;
    const fields = objectLiteralOf(checker, value);
    if (!fields) {
      state.unresolved += 1;
      continue;
    }
    for (const [field, fieldValue] of propertiesOf(checker, fields, state)) {
      if (field === '_count') {
        const counted = objectLiteralOf(checker, fieldValue);
        const select = counted && propertiesOf(checker, counted, state).find(([name]) => name === 'select');
        const countFields = select ? objectLiteralOf(checker, select[1]) : null;
        for (const [counting] of countFields ? propertiesOf(checker, countFields, state) : []) {
          const target = relations.get(model)?.get(counting);
          if (target) out.push({ path: [...path, `_count.${counting}`].join('.'), model: target });
        }
        continue;
      }
      const target = relations.get(model)?.get(field);
      if (!target) continue;
      out.push({ path: [...path, field].join('.'), model: target });
      const inner = unwrap(fieldValue);
      if (inner.kind !== ts.SyntaxKind.TrueKeyword) reaches(checker, relations, fieldValue, target, [...path, field], out, state);
    }
  }
}

const modelNameOf = (delegate) => delegate.charAt(0).toUpperCase() + delegate.slice(1);

/** Each query site with the owner of its table and every relation it follows into another owner's model. */
export function findForeignJoins(checker, sites, owners, relations) {
  return sites.map((site) => {
    const model = modelNameOf(site.model);
    const owner = owners.get(model) ?? null;
    const state = { unresolved: 0 };
    const reached = [];
    if (site.call.arguments[0]) reaches(checker, relations, site.call.arguments[0], model, [], reached, state);
    const foreign = reached.map((reach) => ({ ...reach, owner: owners.get(reach.model) ?? null })).filter((reach) => reach.owner !== owner);
    return { key: site.key, file: site.file, line: site.line, enclosing: site.enclosing, model, owner, foreign, notFollowed: state.unresolved };
  });
}

/**
 * The models of the schema the owner table did not give an owner. The table names every model, so
 * any here means this script misread the table (its type was renamed or reshaped), and the lists
 * below it would look cleaner than the code is.
 */
export function modelsWithNoOwner(owners, relations) {
  return [...relations.keys()].filter((model) => !owners.has(model)).sort();
}

/** The scan's markdown: classes querying several owners' tables, then relations followed into another owner's model. */
export function foreignJoinsReport(joins, unowned = []) {
  const lines = ['## Queries that reach another owner\'s tables', '', 'Owners are read from `ModelOwners`. A `where`, an order or a count on another owner\'s table is not listed.', ''];
  if (unowned.length > 0) {
    lines.push(
      `### The owner table could not be read in full: ${unowned.length} model(s) of the schema have no owner here`,
      '',
      `The table names every model, so this script misread it (\`${OWNERS_FILE}\`, the \`ModelOwners\` type). Fix \`readModelOwners\` before reading the lists below: a relation between two models with no owner is not listed.`,
      '',
      unowned.join(', '),
      '',
    );
  }
  const byHolder = new Map();
  for (const join of joins) {
    const holder = `${join.file}#${join.enclosing.split('.')[0]}`;
    const entry = byHolder.get(holder) ?? new Map();
    entry.set(join.owner ?? '(no owner)', new Set([...(entry.get(join.owner ?? '(no owner)') ?? []), join.model]));
    byHolder.set(holder, entry);
  }
  const mixed = [...byHolder].filter(([, byOwner]) => byOwner.size > 1).sort((a, b) => b[1].size - a[1].size);
  lines.push(`### A class or file whose queries start on more than one owner's tables (${mixed.length})`, '');
  for (const [holder, byOwner] of mixed) lines.push(`- \`${holder}\`: ${[...byOwner].map(([owner, models]) => `${owner} (${[...models].sort().join(', ')})`).join('; ')}`);
  const foreign = joins.filter((join) => join.foreign.length > 0);
  lines.push('', `### A relation followed into another owner's model (${foreign.length} queries)`, '');
  for (const join of foreign) lines.push(`- \`${join.enclosing}\` (${join.file}:${join.line}), ${join.model} of ${join.owner ?? '(no owner)'}: ${join.foreign.map((reach) => `${reach.path} -> ${reach.model} of ${reach.owner ?? '(no owner)'}`).join('; ')}`);
  const notFollowed = joins.filter((join) => join.notFollowed > 0);
  lines.push('', `### Queries with an \`include\` or \`select\` this could not read (${notFollowed.length})`, '');
  for (const join of notFollowed) lines.push(`- \`${join.enclosing}\` (${join.file}:${join.line}), ${join.model}`);
  return lines.join('\n');
}

/** The report over the real tree, for `index.mjs` and the command line. */
export function scanForeignJoins(program = createProgram()) {
  const owners = readModelOwners(readFileSync(join(repoRoot, OWNERS_FILE), 'utf8'));
  const relations = readRelations(readFileSync(join(repoRoot, SCHEMA_FILE), 'utf8'));
  return foreignJoinsReport(findForeignJoins(program.getTypeChecker(), findQueryCallSites(program), owners, relations), modelsWithNoOwner(owners, relations));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(scanForeignJoins());
