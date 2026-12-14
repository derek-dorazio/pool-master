/**
 * A read by a table's unique key uses `findUnique`, never `findFirst` (#2980;
 * rules/architecture-rules.md §5 *One function per question*).
 *
 * `findUnique` says by its type that one row at most answers, and Prisma batches concurrent
 * `findUnique` calls into one statement; `findFirst` on a key says neither, and reads as a search.
 * Conditions beside the key are allowed in a `findUnique` `where` (Prisma 5+), so a read of "this
 * id, if it is still open" is a `findUnique` too. `findFirst` stays for "does any row exist" reads.
 *
 * A `findFirst` / `findFirstOrThrow` call on a model delegate (`<client>.<model>.findFirst`) fails
 * when its `where` object names every field of one of the model's unique keys (its `@id`, an
 * `@unique` field, an `@@id` or `@@unique`) with a plain value, or names a compound key by its
 * Prisma name. The keys are read from the generated client's DMMF, so a new unique key is checked
 * without a change here. A key with a nullable field is left out: Prisma takes no null in a
 * findUnique key, so a read that may ask for the null row stays a `findFirst`. A field given a filter object (`{ in: [...] }`, `{ not: x }`) is not an
 * equality and does not count.
 *
 * Rule: rules/architecture-rules.md §5 *One function per question*
 * Why lint: which columns are unique is not in the Prisma types at the call, so `findFirst` on a
 * unique key type-checks.
 */
import { createRequire } from 'node:module';

const FIND_FIRST = new Set(['findFirst', 'findFirstOrThrow']);

let cachedKeys = null;

/** Each model delegate's unique keys: `Map<delegate, { keys: string[][], compoundNames: Set<string> }>`. */
export function uniqueKeysOf(models) {
  const byDelegate = new Map();
  for (const model of models) {
    const keys = [];
    const compoundNames = new Set();
    // A key with a nullable field cannot be a findUnique's key (Prisma takes no null in one), so
    // a read that may ask for the null row stays a findFirst.
    const required = new Set(model.fields.filter((field) => field.isRequired).map((field) => field.name));
    const add = (fields, compoundName) => {
      if (!fields.every((field) => required.has(field))) return;
      keys.push([...fields]);
      if (compoundName !== null) compoundNames.add(compoundName);
    };
    for (const field of model.fields) if (field.isId || field.isUnique) add([field.name], null);
    if (model.primaryKey) add(model.primaryKey.fields, model.primaryKey.name ?? model.primaryKey.fields.join('_'));
    for (const index of model.uniqueIndexes ?? []) add(index.fields, index.fields.length > 1 ? index.name ?? index.fields.join('_') : null);
    byDelegate.set(model.name.charAt(0).toLowerCase() + model.name.slice(1), { keys, compoundNames });
  }
  return byDelegate;
}

function loadKeys() {
  if (cachedKeys === null) {
    const require = createRequire(import.meta.url);
    const { Prisma } = require('@prisma/client');
    cachedKeys = uniqueKeysOf(Prisma.dmmf.datamodel.models);
  }
  return cachedKeys;
}

function propertyName(property) {
  if (property.type !== 'Property' || property.computed) return null;
  if (property.key.type === 'Identifier') return property.key.name;
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') return property.key.value;
  return null;
}

/** Whether a `where` value is a plain value (an equality), not a filter object such as `{ in: [...] }`. */
function isEquality(value) {
  return value.type !== 'ObjectExpression';
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A read by a unique key uses findUnique, never findFirst.' },
    schema: [{ type: 'object', properties: { models: { type: 'array' } }, additionalProperties: false }],
    messages: {
      byUniqueKey:
        '{{method}} reads {{model}} by its unique key ({{key}}): use findUnique{{orThrow}}, which says one row answers and is batched; other conditions may sit beside the key (rules/architecture-rules.md §5).',
    },
  },
  create(context) {
    const keysByDelegate = context.options[0]?.models ? uniqueKeysOf(context.options[0].models) : loadKeys();
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return;
        const method = callee.property.name;
        if (!FIND_FIRST.has(method)) return;
        const delegate = callee.object;
        if (delegate.type !== 'MemberExpression' || delegate.computed || delegate.property.type !== 'Identifier') return;
        const model = delegate.property.name;
        const unique = keysByDelegate.get(model);
        if (!unique) return;
        const [argument] = node.arguments;
        if (!argument || argument.type !== 'ObjectExpression') return;
        const whereProperty = argument.properties.find((property) => propertyName(property) === 'where');
        if (!whereProperty || whereProperty.value.type !== 'ObjectExpression') return;
        const equalities = new Set();
        let compound = null;
        for (const property of whereProperty.value.properties) {
          const name = propertyName(property);
          if (name === null) continue;
          if (unique.compoundNames.has(name)) compound = name;
          if (isEquality(property.value)) equalities.add(name);
        }
        const key = compound ?? unique.keys.find((fields) => fields.every((field) => equalities.has(field)))?.join(', ');
        if (!key) return;
        context.report({
          node: callee.property,
          messageId: 'byUniqueKey',
          data: { method, model, key, orThrow: method === 'findFirstOrThrow' ? 'OrThrow' : '' },
        });
      },
    };
  },
};
