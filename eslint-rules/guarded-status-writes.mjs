/**
 * Every write of a model with a status transition table sits in that model's owner adapter file,
 * and any other status column moves only through a guarded write (#3160, #3223, #2982;
 * rules/architecture-rules.md §5 *One function per question*).
 *
 * **A model with a transition table.** A lifecycle status has one table in
 * `packages/shared/domain` (`export const X_STATUS_MOVES = { ... } as const satisfies
 * StatusMoves<Status>`). Its repository port takes only a move derived from that table, and its
 * port create and update inputs leave the status out, so a service or job cannot name an
 * undeclared move or a status. Inside the adapters the Prisma client still accepts the column
 * anywhere, so this rule holds the last step without reading the data. In every file but the
 * owner's, it is an error to call `create`, `createMany`, `createManyAndReturn`, `update`,
 * `updateMany`, `updateManyAndReturn` or `upsert` on the model's delegate, whatever the data is,
 * so rows mapped, spread or built elsewhere are covered too. It is also an error to write the
 * model nested under a relation from another model's write (`parent.update({ data: { child: {
 * updateMany } } })`), and to give such a relation a value that is not an object literal, which
 * the rule cannot read. Another adapter that must create or change such rows calls a function the
 * owner file exports. There is no marker and no exception.
 *
 * The owners are this rule's `owners` option, keyed by the table's name. The rule reads the
 * tables from shared domain and the relations from the Prisma schema itself. It refuses to run
 * when a table has no owner, or when one model's tables name two different files.
 *
 * **A status with no table yet** (in transition: #3160 gives every status its table, then deletes
 * this half): an `update`, `updateMany`, `updateManyAndReturn` or an `upsert`'s `update` that sets
 * a status column (a key named `status` or ending in `Status`) says in its `where` which status it
 * moves from (the invitation revoke that overwrote an accept, #2981), or the enclosing function's
 * JSDoc says why not on a line starting `Unguarded:`. New code adds no `Unguarded:` line; it
 * gives the status a table.
 *
 * Rule: rules/architecture-rules.md §5 *One function per question*
 * Why lint: which file may write a model is not a type. A narrowed Prisma client type that leaves
 * the status column out of every write was tried first (2026-12-14) and failed: it needed casts at
 * the composition root and in the lock and job helpers, and it lost the `*AndReturn` result types.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHARED_DOMAIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'shared', 'domain');
const TABLE = /export const (\w+)\s*=\s*\{[^;]*?\}\s*as const satisfies StatusMoves</g;
const TABLED_WRITES = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert']);

const SCHEMA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'core-api', 'prisma', 'schema.prisma');
/** The write operations Prisma takes under a relation key of another model's write. */
const NESTED_WRITES = new Set(['create', 'createMany', 'connectOrCreate', 'update', 'updateMany', 'upsert']);

let relationsOfModel = null;
/** Each model's relation fields, by delegate name: field name to the delegate name of the model it points at. */
function schemaRelations() {
  if (relationsOfModel !== null) return relationsOfModel;
  const text = fs.readFileSync(SCHEMA, 'utf8');
  const models = [...text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)];
  const names = new Set(models.map((match) => match[1]));
  const delegate = (name) => name.charAt(0).toLowerCase() + name.slice(1);
  relationsOfModel = new Map(models.map(([, name, body]) => [delegate(name), new Map(body.split('\n').flatMap((line) => {
    const field = /^\s+(\w+)\s+(\w+)(\[\])?\??\s/.exec(line);
    return field && names.has(field[2]) ? [[field[1], delegate(field[2])]] : [];
  }))]));
  return relationsOfModel;
}

let tableNames = null;
/** The name of every transition table shared domain exports, read once per lint run. */
function sharedDomainTables() {
  tableNames ??= fs.readdirSync(SHARED_DOMAIN)
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) => [...fs.readFileSync(path.join(SHARED_DOMAIN, file), 'utf8').matchAll(TABLE)].map((match) => match[1]));
  return tableNames;
}

const WRITES = new Set(['update', 'updateMany', 'updateManyAndReturn', 'upsert']);
const STATUS_KEY = /^(status|[a-z]\w*Status)$/;

function keyName(property) {
  if (property.type !== 'Property' || property.computed) return null;
  if (property.key.type === 'Identifier') return property.key.name;
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') return property.key.value;
  return null;
}

function propertyOf(object, name) {
  return object.properties.find((property) => keyName(property) === name) ?? null;
}

/** The object literals a spread can put in: `...{ }`, `...(c && { })`, `...(c ? { } : { })`. */
function spreadObjects(argument) {
  if (argument.type === 'ObjectExpression') return [argument];
  if (argument.type === 'LogicalExpression') return spreadObjects(argument.right);
  if (argument.type === 'ConditionalExpression') return [...spreadObjects(argument.consequent), ...spreadObjects(argument.alternate)];
  return [];
}

function statusKeys(object) {
  return object.properties.flatMap((property) => {
    if (property.type === 'SpreadElement') return spreadObjects(property.argument).flatMap(statusKeys);
    const name = keyName(property);
    return name !== null && STATUS_KEY.test(name) ? [name] : [];
  });
}

/** The function or method the call sits in, the outermost node its JSDoc is attached to. */
function documentedNode(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'FunctionDeclaration' || current.type === 'FunctionExpression' || current.type === 'ArrowFunctionExpression') {
      const owner = current.parent;
      if (owner?.type === 'MethodDefinition' || owner?.type === 'Property') return owner;
      if (owner?.type === 'VariableDeclarator') return owner.parent?.parent?.type === 'ExportNamedDeclaration' ? owner.parent.parent : owner.parent;
      if (current.type === 'FunctionDeclaration' && owner?.type === 'ExportNamedDeclaration') return owner;
      if (current.type === 'FunctionDeclaration') return current;
      // A callback (a transaction's work, say): keep climbing to the method or function that owns it.
    }
  }
  return null;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A status column with a transition table is written only in its owner\'s adapter file; any other status write says in its where which status it moves from, or its JSDoc says why not.' },
    schema: [{
      type: 'object',
      properties: {
        owners: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              // One model, or every model whose column shares the status (a Match and its Games).
              model: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] },
              column: { type: 'string' },
              file: { type: 'string' },
            },
            required: ['model', 'column', 'file'],
            additionalProperties: false,
          },
        },
        tables: { type: 'array', items: { type: 'string' } },
      },
      required: ['owners'],
      additionalProperties: false,
    }],
    messages: {
      notOwner:
        '{{model}} has a status transition table ({{table}}), so only {{file}} writes its rows. Call a function that file exports instead of writing {{model}} here (rules/architecture-rules.md §5).',
      nestedNotOwner:
        '{{model}} has a status transition table ({{table}}), so only {{file}} writes its rows, nested writes included. Write it through a function that file exports, not under the {{relation}} relation here (rules/architecture-rules.md §5).',
      unreadNested:
        'The {{relation}} relation leads to {{model}}, which only {{file}} writes ({{table}}), and its value here is not an object literal, so no one can see whether it writes {{model}}. Write the literal at the call, or write {{model}} through {{file}} (rules/architecture-rules.md §5).',
      unguarded:
        'This {{method}} sets {{keys}} without the status it moves from in its where, so a request that read the row before another committed overwrites it. Add the current status to the where and answer whether the move won, or, where the status is not a state the row moves through, say why on an "Unguarded: <reason>" line in the method\'s JSDoc (rules/architecture-rules.md §5).',
      emptyReason: 'An "Unguarded:" line needs its reason.',
    },
  },
  create(context) {
    const { owners, tables = sharedDomainTables() } = context.options[0] ?? { owners: {} };
    const unowned = tables.filter((table) => !(table in owners));
    if (unowned.length > 0) {
      throw new Error(`poolmaster/guarded-status-writes: ${unowned.join(', ')} in packages/shared/domain has no owner. Name its Prisma model, status column and the one adapter file that writes it in the rule's "owners" option (eslint.config.js).`);
    }
    /** Each tabled model's owner: its table, its status column and the one file that writes it. */
    const ownerOfModel = new Map();
    for (const [table, owner] of Object.entries(owners)) {
      for (const model of [owner.model].flat()) {
        const known = ownerOfModel.get(model);
        if (known !== undefined && known.file !== owner.file) {
          throw new Error(`poolmaster/guarded-status-writes: ${model} has two transition tables (${known.table}, ${table}) owned by two files. One file writes a model: name the same file for both.`);
        }
        ownerOfModel.set(model, { table, model, column: owner.column, file: owner.file });
      }
    }
    const filename = context.filename.split(path.sep).join('/');
    const owns = (owner) => filename.endsWith(owner.file);

    /** The delegate name a write is called on (`tx.contest.update` answers `contest`), or null. */
    function delegateOf(callee) {
      const delegate = callee.object;
      if (delegate.type !== 'MemberExpression' || delegate.computed || delegate.property.type !== 'Identifier') return null;
      return delegate.property.name;
    }

    /** The object literals a write's data is made of: `data` (one or a list), or an upsert's `create` and `update`. */
    function writtenObjects(argument, method) {
      if (argument?.type !== 'ObjectExpression') return [];
      const names = method === 'upsert' ? ['create', 'update'] : ['data'];
      return names.flatMap((name) => literalsOf(propertyOf(argument, name)?.value));
    }

    function literalsOf(value) {
      if (value?.type === 'ObjectExpression') return [value];
      if (value?.type === 'ArrayExpression') return value.elements.filter((element) => element?.type === 'ObjectExpression');
      return [];
    }

    /** The properties of an object literal, with those of the literals spread into it. */
    function propertiesOf(object) {
      return object.properties.flatMap((property) => (property.type === 'SpreadElement' ? spreadObjects(property.argument).flatMap(propertiesOf) : [property]));
    }

    /** Reports, outside each owner's file, a write of a tabled model nested under a relation of `model`'s data. */
    function checkNested(model, objects) {
      const relations = schemaRelations().get(model);
      if (relations === undefined) return;
      for (const object of objects) {
        for (const property of propertiesOf(object)) {
          const relation = keyName(property);
          const target = relation === null ? undefined : relations.get(relation);
          if (target === undefined) continue;
          const owner = ownerOfModel.get(target);
          if (property.value.type !== 'ObjectExpression') {
            if (owner !== undefined && !owns(owner)) context.report({ node: property, messageId: 'unreadNested', data: { relation, model: target, table: owner.table, file: owner.file } });
            continue;
          }
          for (const operation of propertiesOf(property.value)) {
            const name = keyName(operation);
            if (name === null || !NESTED_WRITES.has(name)) continue;
            if (owner !== undefined && !owns(owner)) {
              context.report({ node: operation, messageId: 'nestedNotOwner', data: { relation, model: target, table: owner.table, file: owner.file } });
              continue;
            }
            // Deeper relations of the nested rows: a create's rows, an update's or upsert's data.
            const inner = operation.value.type === 'ObjectExpression' && ['update', 'updateMany', 'upsert', 'connectOrCreate'].includes(name)
              ? ['data', 'create', 'update'].flatMap((key) => literalsOf(propertyOf(operation.value, key)?.value))
              : literalsOf(operation.value);
            checkNested(target, inner);
          }
        }
      }
    }

    function unguardedReason(node) {
      const owner = documentedNode(node);
      if (!owner) return null;
      for (const comment of context.sourceCode.getCommentsBefore(owner)) {
        if (comment.type !== 'Block' || !comment.value.startsWith('*')) continue;
        const match = /^\s*\*?\s*Unguarded:(.*)$/m.exec(comment.value);
        if (match) return { comment, reason: match[1].trim() };
      }
      return null;
    }

    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return;
        const method = callee.property.name;
        if (!TABLED_WRITES.has(method)) return;
        const model = delegateOf(callee);
        if (model === null) return;
        const [argument] = node.arguments;
        // A tabled model is written by its owner's file alone, whatever the data is.
        const owner = ownerOfModel.get(model);
        if (owner !== undefined) {
          if (!owns(owner)) {
            context.report({ node, messageId: 'notOwner', data: { model, table: owner.table, file: owner.file } });
            return;
          }
        }
        checkNested(model, writtenObjects(argument, method));
        if (owner !== undefined || argument?.type !== 'ObjectExpression' || !WRITES.has(method)) return;
        const data = propertyOf(argument, method === 'upsert' ? 'update' : 'data');
        if (data?.value.type !== 'ObjectExpression') return;
        const keys = statusKeys(data.value);
        if (keys.length === 0) return;
        const where = propertyOf(argument, 'where');
        if (where?.value.type === 'ObjectExpression' && statusKeys(where.value).length > 0) return;
        const unguarded = unguardedReason(node);
        if (unguarded) {
          if (unguarded.reason === '') context.report({ loc: unguarded.comment.loc, messageId: 'emptyReason' });
          return;
        }
        context.report({ node, messageId: 'unguarded', data: { method, keys: keys.join(', ') } });
      },
    };
  },
};
