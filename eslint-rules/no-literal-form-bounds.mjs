/**
 * #3130: a web form's bounds come from the API's request schema, never from a number typed into
 * the web app. Sign-up once capped first and last name at 50 while `RegisterRequestSchema` took
 * 100, so the screen refused names the API accepts. A form schema reads its limits from the shared
 * request schema: reuse the field (`RegisterRequestSchema.shape.firstName`), `pick`/`extend` the
 * request schema, or read a bound through `requestMaxLength` / `requestWholeNumbers`
 * (`features/shared/ui/request-bounds.ts`).
 *
 * Flagged: `.min(N)`, `.max(N)`, `.length(N)`, `.gt(N)`, `.gte(N)`, `.lt(N)`, `.lte(N)`,
 * `.minLength(N)` and `.maxLength(N)` with a numeric literal N, on a chain that starts at zod's
 * `z` (`z.string().trim().max(50)`).
 *
 * Not flagged: `.min(1)`. It says the field must be filled in, a fact of the form rather than a
 * limit the API sets, and every required field writes it. A literal reached through a constant
 * (`const MAX = 50`) is still a literal; the rule follows a same-file `const` to its number.
 *
 * Rule text: rules/react-ui-rules.md §5 *Form State Discipline*.
 */
const BOUND_METHODS = new Set(['min', 'max', 'length', 'gt', 'gte', 'lt', 'lte', 'minLength', 'maxLength']);

/** The identifier a call chain starts from: `z` for `z.string().trim().max(5)`. */
function chainRoot(node) {
  let current = node;
  for (;;) {
    if (current.type === 'CallExpression') current = current.callee;
    else if (current.type === 'MemberExpression') current = current.object;
    else if (current.type === 'TSNonNullExpression' || current.type === 'TSAsExpression') current = current.expression;
    else return current;
  }
}

function literalNumber(node) {
  if (node.type === 'Literal' && typeof node.value === 'number') return node.value;
  if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'Literal'
    && typeof node.argument.value === 'number') {
    return -node.argument.value;
  }
  return null;
}

/** The number an argument stands for: a literal, or a same-file `const` initialised to one. */
function boundNumber(node, scope) {
  const literal = literalNumber(node);
  if (literal !== null) return literal;
  if (node.type !== 'Identifier') return null;
  let current = scope;
  while (current) {
    const variable = current.set.get(node.name);
    if (variable) {
      const definition = variable.defs[0];
      if (definition?.type === 'Variable' && definition.parent.kind === 'const' && definition.node.init) {
        return literalNumber(definition.node.init);
      }
      return null;
    }
    current = current.upper;
  }
  return null;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'A form bound is read from the API request schema, never typed as a number in the web app.',
    },
    schema: [],
    messages: {
      literalBound:
        '.{{method}}({{value}}) types a bound the API owns. Read it from the request schema '
        + '(reuse the field, pick/extend the schema, or requestMaxLength / requestWholeNumbers); '
        + 'see rules/react-ui-rules.md §5 Form State Discipline.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return;
        const method = callee.property.name;
        if (!BOUND_METHODS.has(method) || node.arguments.length === 0) return;
        const root = chainRoot(callee.object);
        if (root.type !== 'Identifier' || root.name !== 'z') return;
        const value = boundNumber(node.arguments[0], sourceCode.getScope(node));
        if (value === null) return;
        if (method === 'min' && value === 1) return;
        context.report({ node: node.arguments[0], messageId: 'literalBound', data: { method, value: String(value) } });
      },
    };
  },
};
