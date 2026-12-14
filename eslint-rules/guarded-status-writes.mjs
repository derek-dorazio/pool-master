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
 * updateMany } } })`). Another adapter that must create or change such rows calls a function the
 * owner file exports. Outside the owner file the delegate is only called directly to read or
 * delete: keeping it in a variable, taking it out of the client by destructuring, passing it on or
 * reaching it by a computed key is refused, and so is any key the rule cannot read (`tx[key]`,
 * `const { [key]: d } = tx`, `const { ...rest } = tx`), which may name a tabled model.
 * There is no marker and no exception.
 *
 * **Data the rule cannot read** (#3223 review). A `create`, `update` or `upsert` of any model
 * whose relations lead to a tabled model, in any file, owner files included, passes an object
 * literal argument whose `data` (or `create` and `update`) is an object literal with literal
 * spreads only, and so does every nested relation write that leads on to one; otherwise no one
 * can see whether it writes a tabled model. A value that is not a literal is accepted when its
 * type (with type information, as `npm run lint` runs) holds none of those relations: a row of
 * columns, or a `*Many` input; never an index signature (`Record<string, any>`) or a type naming
 * no columns (`object`, `{}`), which can hold any key. `a ?? b` and `a || b` spreads are read on
 * both sides. The `*Many` writes take columns only, so their data is not read.
 * A relation is followed away from the model it was reached from, never back along itself, as
 * Prisma's nested writes are.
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
/** The top-level writes whose data may hold relation writes: the `*Many` forms take columns only. */
const NESTING_WRITES = new Set(['create', 'update', 'upsert']);
/** The calls on a tabled delegate any file may make: reads and deletes write no status. */
const DELEGATE_READS = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy', 'delete', 'deleteMany']);
/** Receivers taken for a Prisma client when no type information says so: `prisma`, `tx`, `db`, `this.prisma`, `getAppPrisma()`. */
const CLIENT_NAMES = new Set(['prisma', 'tx', 'db']);
const CLIENT_TYPES = new Set(['PrismaClient', 'TransactionClient', 'DefaultPrismaClient']);

let relationsOfModel = null;
/** Each model's relation fields, by delegate name: field name to the delegate name of the model it points at. */
function schemaRelations() {
  if (relationsOfModel !== null) return relationsOfModel;
  const text = fs.readFileSync(SCHEMA, 'utf8');
  const models = [...text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)];
  const names = new Set(models.map((match) => match[1]));
  const delegate = (name) => name.charAt(0).toLowerCase() + name.slice(1);
  relationsOfModel = new Map(models.map(([, name, body]) => [delegate(name), new Map(body.split('\n').flatMap((line) => {
    const field = /^\s+(\w+)\s+(\w+)(\[\])?\??(?:\s|$)/.exec(line);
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
        'The {{relation}} relation leads to {{model}}, which can reach a model with a status transition table, and its value here is not an object literal, so no one can see whether it writes one. Write the literal at the call, or write the tabled model through its owner\'s file (rules/architecture-rules.md §5).',
      unreadData:
        'This {{method}} on {{model}} takes data that is not an object literal (a variable, a call, or a spread of one), and {{model}} has relations that reach a model with a status transition table, so no one can see whether it writes one. Write the object literal at the call, spreading only object literals, or use a `*Many` write, which takes columns only (rules/architecture-rules.md §5).',
      aliasedDelegate:
        '{{model}} has a status transition table ({{table}}), so outside {{file}} its delegate is only called directly to read or delete (`tx.{{model}}.findMany(...)`), never kept in a variable, passed on or reached by a computed key (rules/architecture-rules.md §5).',
      computedDelegate:
        'A Prisma client reached by a key the rule cannot read (`tx[key]`, `const { [key]: d } = tx`, `...rest`) may name a model with a status transition table, which only its owner\'s file writes. Name the delegate directly (rules/architecture-rules.md §5).',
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
    const leads = new Map();
    /**
     * Whether a write of `model`, reached from `from` (null at the top), can write a model with a
     * transition table through its relations: it is tabled, or one of its relations other than the
     * one back to `from` leads to one. Prisma's nested write under a relation takes no write back
     * along it, so that edge is not followed.
     */
    function leadsToTabled(model, from) {
      const start = `${model}<${from}`;
      if (leads.has(start)) return leads.get(start);
      // A search over (model, the model it was reached from) pairs: each is visited once.
      const visited = new Set([start]);
      const queue = [[model, from]];
      let found = false;
      while (queue.length > 0 && !found) {
        const [current, cameFrom] = queue.shift();
        if (ownerOfModel.has(current)) {
          found = true;
          break;
        }
        for (const next of (schemaRelations().get(current) ?? new Map()).values()) {
          const state = `${next}<${current}`;
          if (next === cameFrom || visited.has(state)) continue;
          visited.add(state);
          queue.push([next, current]);
        }
      }
      leads.set(start, found);
      return found;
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

    /** The relation fields of `model` that lead, at any depth, to a model with a transition table. */
    function reachingRelations(model) {
      return new Set([...(schemaRelations().get(model) ?? new Map())].filter(([, target]) => leadsToTabled(target, model)).map(([field]) => field));
    }

    /** Types of a missing value, which writes no key when spread. */
    const NOTHING = new Set(['undefined', 'null', 'void']);

    /**
     * Whether a value the rule cannot read as a literal is typed so that it holds none of the
     * model's relations that reach a tabled model: a row of columns (`{ contestEntryId, ...standing }`
     * from a domain write, a `*CreateManyInput`). Needs type information; without it, no.
     */
    function typedWithoutRelations(node, model) {
      if (!checker) return false;
      const tsNode = services.esTreeNodeToTSNodeMap.get(node);
      if (!tsNode) return false;
      const relations = reachingRelations(model);
      const fits = (type) => {
        if (!type || checker.typeToString(type) === 'any' || checker.typeToString(type) === 'unknown') return false;
        if (checker.isArrayType(type)) return fits(checker.getTypeArguments(type)[0]);
        // A missing value (`undefined`, `null`) writes no key.
        if (type.isUnion()) return type.types.every((each) => NOTHING.has(checker.typeToString(each)) || fits(each));
        const apparent = checker.getApparentType(type);
        // An index signature (`Record<string, any>`) or a type naming no columns (`object`, `{}`, an
        // unconstrained type parameter) can hold any key, a relation among them.
        if (checker.getIndexInfosOfType(apparent).length > 0) return false;
        const properties = apparent.getProperties();
        if (properties.length === 0) return false;
        return properties.every((property) => !relations.has(property.getName()));
      };
      return fits(checker.getTypeAtLocation(tsNode));
    }

    /** Whether a spread's argument is made only of object literals the rule can read, or of values typed without the model's relations. */
    function readableSpread(argument, model) {
      if (argument.type === 'ObjectExpression') return readable(argument, model);
      // `a ?? b` and `a || b` spread either side; `a && b` spreads `b` or a falsy `a`, which writes nothing.
      if (argument.type === 'LogicalExpression') return (argument.operator === '&&' || readableSpread(argument.left, model)) && readableSpread(argument.right, model);
      if (argument.type === 'ConditionalExpression') return readableSpread(argument.consequent, model) && readableSpread(argument.alternate, model);
      return typedWithoutRelations(argument, model);
    }

    /**
     * Whether a write's data can be seen to hold no unread relation write of `model`: an object
     * literal (or a list of them) whose spreads are readable too, or a value typed without the
     * model's relations that reach a tabled model.
     */
    function readable(value, model) {
      if (value?.type === 'ArrayExpression') return value.elements.every((element) => element !== null && element.type !== 'SpreadElement' && readable(element, model));
      if (value?.type !== 'ObjectExpression') return value != null && typedWithoutRelations(value, model);
      return value.properties.every((property) => property.type !== 'SpreadElement' || readableSpread(property.argument, model));
    }

    /** Whether a top-level write's argument, and the data, create and update it carries, can be read. */
    function readableWrite(argument, method, model) {
      if (argument?.type !== 'ObjectExpression' || !argument.properties.every((property) => property.type !== 'SpreadElement')) return false;
      const names = method === 'upsert' ? ['create', 'update'] : ['data'];
      return names.every((name) => {
        const property = propertyOf(argument, name);
        return property === null || readable(property.value, model);
      });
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
          if (!readable(property.value, target)) {
            if (leadsToTabled(target, model)) context.report({ node: property, messageId: 'unreadNested', data: { relation, model: target } });
            continue;
          }
          for (const operation of propertiesOf(property.value)) {
            const name = keyName(operation);
            if (name === null || !NESTED_WRITES.has(name)) continue;
            if (owner !== undefined && !owns(owner)) {
              context.report({ node: operation, messageId: 'nestedNotOwner', data: { relation, model: target, table: owner.table, file: owner.file } });
              continue;
            }
            const operationReadable = readable(operation.value, target)
              && (operation.value.type !== 'ObjectExpression' || !['update', 'updateMany', 'upsert', 'connectOrCreate'].includes(name)
                || ['data', 'create', 'update'].every((key) => { const inner = propertyOf(operation.value, key); return inner === null || readable(inner.value, target); }));
            if (!operationReadable) {
              if (leadsToTabled(target, model)) context.report({ node: operation, messageId: 'unreadNested', data: { relation, model: target } });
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

    const services = context.sourceCode.parserServices;
    const checker = services?.program && services.esTreeNodeToTSNodeMap ? services.program.getTypeChecker() : null;

    /** Whether `receiver` is a Prisma client or transaction: by its type when known, else by its name. */
    function isClient(receiver) {
      if (checker) {
        const tsNode = services.esTreeNodeToTSNodeMap.get(receiver);
        const type = tsNode ? checker.getTypeAtLocation(tsNode) : null;
        const names = [type?.aliasSymbol?.getName(), type?.getSymbol()?.getName(), ...(type?.isUnionOrIntersection() ? type.types.map((each) => each.aliasSymbol?.getName() ?? each.getSymbol()?.getName()) : [])];
        if (names.some((name) => name !== undefined && CLIENT_TYPES.has(name))) return true;
      }
      if (receiver.type === 'Identifier') return CLIENT_NAMES.has(receiver.name);
      if (receiver.type === 'MemberExpression' && receiver.object.type === 'ThisExpression' && !receiver.computed) return receiver.property.name === 'prisma';
      if (receiver.type === 'CallExpression' && receiver.callee.type === 'Identifier') return /Prisma$/.test(receiver.callee.name);
      return false;
    }

    /** A key's name when the rule can read it: an identifier, or a string literal or plain template in brackets. */
    function readKey(key, computed) {
      if (!computed) return key.type === 'Identifier' ? key.name : null;
      if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
      if (key.type === 'TemplateLiteral' && key.expressions.length === 0) return key.quasis[0].value.cooked;
      return null;
    }

    /** The value an object pattern takes apart: `const { a } = tx`, `({ a } = tx)`. */
    function patternSource(pattern) {
      const { parent } = pattern;
      if (parent.type === 'VariableDeclarator' && parent.id === pattern) return parent.init;
      if (parent.type === 'AssignmentExpression' && parent.left === pattern) return parent.right;
      return null;
    }

    return {
      ObjectPattern(node) {
        const source = patternSource(node);
        // Without its source, a pattern is a parameter: known as a client only by its type.
        const client = source !== null ? isClient(source) : (checker !== null && isClient(node));
        if (!client) return;
        for (const property of node.properties) {
          if (property.type === 'RestElement') {
            if ([...ownerOfModel.values()].some((each) => !owns(each))) context.report({ node: property, messageId: 'computedDelegate' });
            continue;
          }
          const name = readKey(property.key, property.computed);
          if (name === null) {
            if ([...ownerOfModel.values()].some((each) => !owns(each))) context.report({ node: property, messageId: 'computedDelegate' });
            continue;
          }
          const owner = ownerOfModel.get(name);
          if (owner === undefined || owns(owner)) continue;
          context.report({ node: property, messageId: 'aliasedDelegate', data: { model: name, table: owner.table, file: owner.file } });
        }
      },
      MemberExpression(node) {
        const name = readKey(node.property, node.computed);
        if (name === null) {
          // A key the rule cannot read may name any model, a tabled one among them.
          if (node.computed && [...ownerOfModel.values()].some((each) => !owns(each)) && isClient(node.object)) {
            context.report({ node, messageId: 'computedDelegate' });
          }
          return;
        }
        const owner = ownerOfModel.get(name);
        if (owner === undefined || owns(owner) || !isClient(node.object)) return;
        const { parent } = node;
        const calledDirectly = !node.computed && parent.type === 'MemberExpression' && parent.object === node && !parent.computed
          && parent.property.type === 'Identifier' && parent.parent.type === 'CallExpression' && parent.parent.callee === parent;
        // A direct read or delete is any file's; a direct write is reported as notOwner.
        if (calledDirectly && (DELEGATE_READS.has(parent.property.name) || TABLED_WRITES.has(parent.property.name))) return;
        context.report({ node, messageId: 'aliasedDelegate', data: { model: name, table: owner.table, file: owner.file } });
      },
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
        if (NESTING_WRITES.has(method) && leadsToTabled(model, null) && !readableWrite(argument, method, model)) {
          context.report({ node, messageId: 'unreadData', data: { method, model } });
          return;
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
