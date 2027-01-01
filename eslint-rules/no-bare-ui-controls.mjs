/**
 * Replaces scripts/check-shared-ui-controls.mjs.
 *
 * Feature code uses the shared primitives in features/shared/ui so that focus
 * handling, disabled semantics, sizing and theme tokens stay consistent. A bare
 * `<button>` looks fine in isolation and diverges everywhere it matters.
 *
 * Strictly more precise than the scanner, which was a raw-text regex and so
 * flagged `<button>` inside comments and strings. The opposite direction from
 * slice 1's `typeof fetch` case, where the ported rule was less precise.
 *
 * A bare `<table>` is the same problem at a larger size: each one picked its own
 * header fill, padding and row rules, so feature code builds tables from
 * `SimpleTable` (or `DataGrid` when it needs search and sorting).
 *
 * `{ elements: 'all' }` (#4374) refuses every raw element, for a page folder whose page group is
 * finished: its pages are made of components only, so a change of look cannot land in one.
 *
 * `{ logic: 'none' }` (#4399) refuses, in the same finished folders, the three ways a page works out
 * what the API's answer should say: a comparison with a contract enum member, an enum member passed
 * to `refusalOf` in place of the API's value, and a `refetchInterval`. It sees only a named member;
 * two variables compared, or what a `Record` or `switch` decides, is for review.
 *
 * Rule: rules/react-ui-rules.md §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never
 * Built In Place* and §3 *The web never reworks an API answer*
 * Why lint: a raw element is an intrinsic element JSX always allows, and a type cannot refuse it
 * in some files and allow it in others without a compiler project for each. An operator and a
 * library's own option are the same: no type refuses them in one folder only.
 */
import { contractEnumValues } from './no-enum-string-literals.mjs';

const BARE_CONTROLS = new Set(['button', 'input', 'textarea']);

const COMPARISON = new Set(['===', '!==', '==', '!=']);

const TYPE_WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression']);

function unwrapped(node) {
  return TYPE_WRAPPERS.has(node.type) ? unwrapped(node.expression) : node;
}

/** The values an expression can come out as: both sides of a `?:`, `??`, `||` or `&&`. */
function outcomes(node) {
  const inner = unwrapped(node);
  if (inner.type === 'ConditionalExpression') return [...outcomes(inner.consequent), ...outcomes(inner.alternate)];
  if (inner.type === 'LogicalExpression') return [...outcomes(inner.left), ...outcomes(inner.right)];
  return [inner];
}

/** The name of a property or a member, written plainly or as a string; null when it is computed. */
function staticName(key, computed) {
  if (!computed && key.type === 'Identifier') return key.name;
  return key.type === 'Literal' && typeof key.value === 'string' ? key.value : null;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Use a shared UI primitive rather than a bare button, input, textarea or table, or any raw element, or logic on an API answer, in a finished page folder.',
    },
    schema: [
      {
        type: 'object',
        properties: { elements: { enum: ['controls', 'all'] }, logic: { enum: ['any', 'none'] } },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ elements: 'controls', logic: 'any' }],
    messages: {
      bareControl:
        'Use the shared UI {{control}} primitive, or add/extend one in features/shared/ui.',
      bareTable:
        'Build the table from SimpleTable and its parts (or DataGrid for search and sorting), or extend them in features/shared/ui.',
      rawElement:
        'A page is made of components only, so <{{element}}> has no place in it. Use the shared piece for the job (npm run gallery:inventory). Where none covers it, stop on that point and raise one of three things: an enhancement to a shared component, a new shared component, or an exception to do it in the page (rules/react-ui-rules.md §5, A Page Is Made Of Shared Pieces).',
      enumComparison:
        'A page works out no status or rule, so it compares nothing with {{member}}. Words or a look for one value come from EnumBadge, enumLabel or an exhaustive Record, and a union is narrowed by a switch ending in assertNever. Whether an action, field, link, read or row is there is a field of the API answer; where it is missing, raise it (rules/react-ui-rules.md §3, The web never reworks an API answer).',
      writtenRefusal:
        'A refusal is the value the API sent, never {{member}} written here. Pass the answer\'s refusal field to refusalOf; where there is none, raise it (rules/react-ui-rules.md §3, The web never reworks an API answer).',
      ownTimer:
        'A page sets no timer of its own. The answer says when to read it again, in checkAgainAt; where it does not, raise it (rules/react-ui-rules.md §3, The web never reworks an API answer).',
    },
  },
  create(context) {
    const [{ elements, logic }] = context.options;
    const importedAs = new Map();

    /** `ContestStatus.OPEN` when the node is that member of a contract enum, otherwise null. */
    function enumMember(node) {
      const inner = unwrapped(node);
      if (inner.type !== 'MemberExpression' || inner.object.type !== 'Identifier') return null;
      const member = staticName(inner.property, inner.computed);
      const enumName = importedAs.get(inner.object.name) ?? inner.object.name;
      return contractEnumValues(context.cwd).get(member)?.includes(enumName) ? `${enumName}.${member}` : null;
    }

    const logicChecks = {
      ImportSpecifier(node) {
        importedAs.set(node.local.name, node.imported.name);
      },
      BinaryExpression(node) {
        if (!COMPARISON.has(node.operator)) return;
        const member = enumMember(node.left) ?? enumMember(node.right);
        if (member !== null) context.report({ node, messageId: 'enumComparison', data: { member } });
      },
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || (importedAs.get(node.callee.name) ?? node.callee.name) !== 'refusalOf') return;
        if (node.arguments.length < 2) return;
        for (const outcome of outcomes(node.arguments[1])) {
          const member = enumMember(outcome);
          if (member !== null) context.report({ node: outcome, messageId: 'writtenRefusal', data: { member } });
        }
      },
      'ObjectExpression > Property'(node) {
        if (staticName(node.key, node.computed) === 'refetchInterval') context.report({ node: node.key, messageId: 'ownTimer' });
      },
    };

    return {
      ...(logic === 'none' ? logicChecks : {}),
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        if (elements === 'all') {
          // JSX itself tells the two apart: a lower-case name is an element, any other a component.
          if (/^[a-z]/.test(node.name.name)) {
            context.report({ node: node.name, messageId: 'rawElement', data: { element: node.name.name } });
          }
          return;
        }
        if (node.name.name === 'table') {
          context.report({ node: node.name, messageId: 'bareTable' });
          return;
        }
        if (!BARE_CONTROLS.has(node.name.name)) return;
        context.report({
          node: node.name,
          messageId: 'bareControl',
          data: { control: node.name.name },
        });
      },
    };
  },
};
