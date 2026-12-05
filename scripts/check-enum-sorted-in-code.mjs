/**
 * #1846 — no SQL `ORDER BY` on a column whose database enum is in another order than the shared one.
 *
 * Postgres sorts an enum column by the order its values were declared. Where a database enum's
 * order differs from the shared `<Name>Order` (reordering a Postgres enum's values takes a
 * migration with a type swap), the read must sort in code with `compareByEnumOrder`
 * (rules/domain-model-conventions-rules.md §2 *Every enum declares its order*). Those enums are
 * listed in `scripts/enums-sorted-in-code.json`, which `tests/unit/shared/enum-order.test.ts`
 * keeps exact. This check refuses a Prisma `orderBy` on any of their columns.
 *
 * HOW IT READS A QUERY. Every `orderBy` in core-api source is read with the TypeScript parser. Its
 * model comes from the call it sits in (`db.<model>.findMany({ ... })`, through any `include` or
 * `select` of a relation) or from a constant's type (`Prisma.<Model>OrderByWithRelationInput`).
 * A key that names a relation is followed into the related model. An order given by a constant is
 * read from that constant's declaration in any scanned file. When the model cannot be told, every
 * listed column name counts, whatever the model. A spread is read through to what it spreads. An
 * order the check cannot read at all (a call's result) is a finding, not a skip: rewrite it as a literal or a constant.
 */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

import { parseRuleCheckArgs, reportFindings, walkFiles } from './rule-check-utils.mjs';

export const SORTED_IN_CODE_FILE = 'scripts/enums-sorted-in-code.json';
const SCHEMA_FILE = 'packages/core-api/prisma/schema.prisma';
const SOURCE_ROOTS = ['packages/core-api/src', 'packages/core-api/scripts'];
const NESTING_KEYS = new Set(['include', 'select']);
const UNREADABLE = '(unreadable order)';

/**
 * The models in a schema, each a map of field name to its type, and the columns typed with one of
 * `listedEnums`: `{ models: Map<model, Map<field, type>>, listed: Set<'Model.field'>, listedNames: Set<field> }`.
 */
export function readSchema(schemaText, listedEnums) {
  const models = new Map();
  for (const match of schemaText.matchAll(/^model (\w+) \{([^}]*)\}/gm)) {
    const fields = new Map();
    for (const line of match[2].split('\n')) {
      const field = line.trim().match(/^(\w+)\s+(\w+)/);
      if (field) fields.set(field[1], field[2]);
    }
    models.set(match[1], fields);
  }
  const enums = new Set(listedEnums);
  const listed = new Set();
  const listedNames = new Set();
  for (const [model, fields] of models) {
    for (const [field, type] of fields) {
      if (enums.has(type)) {
        listed.add(`${model}.${field}`);
        listedNames.add(field);
      }
    }
  }
  return { models, listed, listedNames };
}

const lowerFirst = (name) => name.charAt(0).toLowerCase() + name.slice(1);

function propertyName(node) {
  return node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) ? node.name.text : undefined;
}

function unwrap(node) {
  let current = node;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current) || ts.isTypeAssertionExpression(current)) {
    current = current.expression;
  }
  return current;
}

/** The model a `Prisma.<Model>OrderByWithRelationInput` type names, or undefined. */
function modelOfOrderType(typeNode, schema) {
  if (!typeNode) return undefined;
  const match = typeNode.getText().match(/(\w+?)OrderBy(?:WithRelation|WithAggregation)?Input/);
  return match && schema.models.has(match[1]) ? match[1] : undefined;
}

/**
 * Every `orderBy` in the given files that sorts in SQL by a listed column:
 * `{ path, line, model, field }` for each, with `model` undefined where it could not be told.
 */
export function findSqlOrderingOnSortedInCodeEnums(files, schema) {
  const accessors = new Map([...schema.models.keys()].map((model) => [lowerFirst(model), model]));
  const parsed = files.map(({ path, text }) => ({ path, source: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true) }));

  const constants = new Map();
  for (const { source } of parsed) {
    const visit = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const declared = constants.get(node.name.text) ?? [];
        declared.push(node);
        constants.set(node.name.text, declared);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  const findings = [];
  const seen = new Set();
  const report = (path, node, model, field) => {
    const line = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
    const key = `${path}:${line}:${model}:${field}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ path, line, model, field });
  };

  /** Checks an order value against `model` (undefined: any model), reporting at `at`. */
  const checkOrder = (path, value, model, at, visiting = new Set()) => {
    const node = unwrap(value);
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) checkOrder(path, ts.isSpreadElement(element) ? element.expression : element, model, at, visiting);
      return;
    }
    if (ts.isIdentifier(node)) {
      const declarations = constants.get(node.text);
      if (!declarations || visiting.has(node.text)) {
        if (!declarations) report(path, at, model, UNREADABLE);
        return;
      }
      const next = new Set(visiting).add(node.text);
      for (const declaration of declarations) checkOrder(path, declaration.initializer, model ?? modelOfOrderType(declaration.type, schema), at, next);
      return;
    }
    if (!ts.isObjectLiteralExpression(node)) {
      if (!ts.isStringLiteral(node)) report(path, at, model, UNREADABLE);
      return;
    }
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        checkOrder(path, property.expression, model, at, visiting);
        continue;
      }
      if (!ts.isPropertyAssignment(property)) {
        report(path, at, model, UNREADABLE);
        continue;
      }
      const name = propertyName(property);
      if (name === undefined) {
        report(path, at, model, UNREADABLE);
        continue;
      }
      const fields = model ? schema.models.get(model) : undefined;
      if (model ? schema.listed.has(`${model}.${name}`) : schema.listedNames.has(name)) {
        report(path, at, model, name);
        continue;
      }
      const related = fields?.get(name);
      if (related && schema.models.has(related)) {
        checkOrder(path, property.initializer, related, at, visiting);
      } else if (!fields && ts.isObjectLiteralExpression(unwrap(property.initializer))) {
        checkOrder(path, property.initializer, undefined, at, visiting);
      }
    }
  };

  /** The model an `orderBy` property sorts: from its enclosing Prisma call and the relations between. */
  const modelAt = (orderBy) => {
    const path = [];
    let node = orderBy.parent;
    while (node) {
      if (ts.isPropertyAssignment(node)) path.unshift(propertyName(node));
      if (ts.isVariableDeclaration(node)) {
        const typed = modelOfOrderType(node.type, schema);
        return typed && path.length === 0 ? typed : resolvePath(typed, path);
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee) && ts.isPropertyAccessExpression(callee.expression)) {
          return resolvePath(accessors.get(callee.expression.name.text), path);
        }
        return undefined;
      }
      node = node.parent;
    }
    return undefined;
  };

  const resolvePath = (root, path) => {
    let model = root;
    for (const key of path) {
      if (model === undefined || key === undefined) return undefined;
      if (NESTING_KEYS.has(key)) continue;
      const related = schema.models.get(model)?.get(key);
      model = related && schema.models.has(related) ? related : undefined;
    }
    return model;
  };

  for (const { path, source } of parsed) {
    const visit = (node) => {
      if (ts.isPropertyAssignment(node) && propertyName(node) === 'orderBy') {
        checkOrder(path, node.initializer, modelAt(node), node);
      } else if (ts.isVariableDeclaration(node) && node.initializer && modelOfOrderType(node.type, schema)) {
        checkOrder(path, node.initializer, modelOfOrderType(node.type, schema), node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return findings;
}

function main() {
  const { warnOnly } = parseRuleCheckArgs();
  const repoRoot = new URL('..', import.meta.url).pathname;
  const listedEnums = Object.entries(JSON.parse(readFileSync(join(repoRoot, SORTED_IN_CODE_FILE), 'utf8')))
    .filter(([name]) => !name.startsWith('$'))
    .map(([, entry]) => entry.prismaEnum);
  const schema = readSchema(readFileSync(join(repoRoot, SCHEMA_FILE), 'utf8'), listedEnums);
  const files = walkFiles(SOURCE_ROOTS, { extensions: ['ts'], exclude: (path) => /\.(test|spec)\.ts$/.test(path) })
    .map((path) => ({ path: relative(repoRoot, path), text: readFileSync(path, 'utf8') }));
  const findings = findSqlOrderingOnSortedInCodeEnums(files, schema).map(({ path, line, model, field }) => ({
    location: `${path}:${line}`,
    message: field === UNREADABLE
      ? `an orderBy${model ? ` on ${model}` : ''} this check cannot read. Write it as a literal or a constant, so the check can see it never sorts by a column listed in ${SORTED_IN_CODE_FILE}.`
      : `orders ${model ?? 'a model'} by ${field} in SQL, but its database enum is in another order than the shared one. Sort in code with compareByEnumOrder (rules/domain-model-conventions-rules.md §2 *Every enum declares its order*).`,
  }));
  reportFindings({
    title: 'SQL ordering on enums sorted in code',
    findings,
    warnOnly,
    emptyMessage: `No orderBy sorts by a column of ${listedEnums.join(', ')}: ${files.length} files checked.`,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
