/**
 * A status column with a transition table is written only in its owner's adapter file, and any
 * other status column moves only through a guarded write (#3160, #2982;
 * rules/architecture-rules.md §5 *One function per question*).
 *
 * **A status with a transition table.** A lifecycle status has one table in
 * `packages/shared/domain` (`export const X_STATUS_MOVES = { ... } as const satisfies
 * StatusMoves<Status>`), and its repository port takes only a move derived from that table, so a
 * service or job cannot name an undeclared move. Inside the adapters the Prisma client still
 * accepts the column anywhere, so this rule holds the last step: a Prisma `create`, `createMany`,
 * `createManyAndReturn`, `update`, `updateMany`, `updateManyAndReturn` or `upsert` on the table's
 * model whose data sets its status column is an error in every file but the owner's. There is no
 * marker and no exception: a second writer calls the owner.
 *
 * The owners are this rule's `owners` option, keyed by the table's name. The rule reads the
 * tables from shared domain itself and refuses to run when one has no owner, so a new table
 * cannot be added without naming the one file that writes its column.
 *
 * **A status with no table yet** (in transition, #3160 slice 3 gives every status its table and
 * deletes this half): an `update`, `updateMany`, `updateManyAndReturn` or an `upsert`'s `update`
 * that sets a status column (a key named `status` or ending in `Status`) says in its `where` which
 * status it moves from (the invitation revoke that overwrote an accept, #2981), or the enclosing
 * function's JSDoc says why not on a line starting `Unguarded:`. New code adds no `Unguarded:`
 * line; it gives the status a table.
 *
 * Syntactic: it reads the data written inline at the call, including keys spread in from an
 * object literal (`...(c && { status })`). Data built elsewhere, passed into a helper or nested
 * under a relation of another model's write is not seen, so review holds those shapes
 * (rules/review-triggers.md).
 *
 * Rule: rules/architecture-rules.md §5 *One function per question*
 * Why lint: which file may write a column is not a type. A narrowed Prisma client type that
 * leaves the status column out of every write was tried first (2026-12-14) and failed: it needed
 * casts at the composition root and in the lock and job helpers, and it lost the `*AndReturn`
 * result types.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHARED_DOMAIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'shared', 'domain');
const TABLE = /export const (\w+)\s*=\s*\{[^;]*?\}\s*as const satisfies StatusMoves</g;
const TABLED_WRITES = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert']);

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
        '{{model}}.{{column}} has a transition table ({{table}}), so only {{file}} writes it. Call that file\'s owner function or the repository\'s moveStatus with a declared move instead of writing the column here (rules/architecture-rules.md §5).',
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
    /** Each model's tabled status columns, with the table and the file that owns each. */
    const ownersOfModel = new Map();
    for (const [table, owner] of Object.entries(owners)) {
      for (const model of [owner.model].flat()) {
        ownersOfModel.set(model, [...(ownersOfModel.get(model) ?? []), { table, model, column: owner.column, file: owner.file }]);
      }
    }
    const filename = context.filename.split(path.sep).join('/');

    /** The object literals a tabled write's data is made of: `data` (one or a list), or an upsert's `create` and `update`. */
    function writtenObjects(argument, method) {
      const names = method === 'upsert' ? ['create', 'update'] : ['data'];
      return names.flatMap((name) => {
        const value = propertyOf(argument, name)?.value;
        if (value?.type === 'ObjectExpression') return [value];
        if (value?.type === 'ArrayExpression') return value.elements.filter((element) => element?.type === 'ObjectExpression');
        return [];
      });
    }

    /** Reports a write of a tabled status outside its owner's file; answers whether the call is on a tabled model. */
    function checkTabled(node, method, argument) {
      const delegate = node.callee.object;
      if (delegate.type !== 'MemberExpression' || delegate.computed || delegate.property.type !== 'Identifier') return false;
      const modelOwners = ownersOfModel.get(delegate.property.name);
      if (modelOwners === undefined) return false;
      const keys = writtenObjects(argument, method).flatMap(statusKeys);
      for (const owner of modelOwners) {
        if (keys.includes(owner.column) && !filename.endsWith(owner.file)) {
          context.report({ node, messageId: 'notOwner', data: { model: owner.model, column: owner.column, table: owner.table, file: owner.file } });
        }
      }
      // A status column of the model with no table yet still falls to the guard below.
      return modelOwners.length > 0 && keys.every((key) => modelOwners.some((owner) => owner.column === key));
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
        const [argument] = node.arguments;
        if (argument?.type !== 'ObjectExpression') return;
        // A tabled status is held by its owner's file alone; the guard below is for the rest.
        if (TABLED_WRITES.has(method) && checkTabled(node, method, argument)) return;
        if (!WRITES.has(method)) return;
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
