/**
 * A status column moves only through a guarded write (#2982; rules/architecture-rules.md §5 *One
 * function per question*).
 *
 * A Prisma `update`, `updateMany` or `updateManyAndReturn` whose `data` sets a status column (a key
 * named `status` or ending in `Status`) must say in its `where` which status it moves from, so a
 * request that read the row before another committed matches nothing instead of overwriting it
 * (the invitation revoke that overwrote an accept, #2981). An `upsert`'s `update` is held the same
 * way. The question it answers is "did my move win?", and the method returns that.
 *
 * Where a status is not a state the row moves through (a feed's value replacing the last one, an
 * attribute an admin sets to anything) the enclosing function's JSDoc says so on a line starting
 * `Unguarded:` with the reason, and review holds the reason.
 *
 * Syntactic: it reads the `data` written inline at the call, including keys spread in from an
 * object literal (`...(c && { status })`). A `data` built elsewhere or passed into a helper is not
 * seen, so review holds that shape (rules/review-triggers.md).
 *
 * Rule: rules/architecture-rules.md §5 *One function per question*
 * Why lint: Prisma's update type accepts a status column, and no generated type can leave it
 * out (the narrowed-client spike failed). Move E narrows this rule to its lasting form, a status
 * column with a transition table written only in its owner's adapter file, and that form stays
 * lint: which file may write a column is not a type.
 */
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
    docs: { description: 'A write that sets a status column says in its where which status it moves from, or its JSDoc says why not.' },
    schema: [],
    messages: {
      unguarded:
        'This {{method}} sets {{keys}} without the status it moves from in its where, so a request that read the row before another committed overwrites it. Add the current status to the where and answer whether the move won, or, where the status is not a state the row moves through, say why on an "Unguarded: <reason>" line in the method\'s JSDoc (rules/architecture-rules.md §5).',
      emptyReason: 'An "Unguarded:" line needs its reason.',
    },
  },
  create(context) {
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
        if (!WRITES.has(method)) return;
        const [argument] = node.arguments;
        if (argument?.type !== 'ObjectExpression') return;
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
