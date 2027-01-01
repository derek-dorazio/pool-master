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
 * Rule: rules/react-ui-rules.md §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never
 * Built In Place*
 * Why lint: a raw element is an intrinsic element JSX always allows, and a type cannot refuse it
 * in some files and allow it in others without a compiler project for each.
 */
const BARE_CONTROLS = new Set(['button', 'input', 'textarea']);

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Use a shared UI primitive rather than a bare button, input, textarea or table, or any raw element in a finished page folder.',
    },
    schema: [
      {
        type: 'object',
        properties: { elements: { enum: ['controls', 'all'] } },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ elements: 'controls' }],
    messages: {
      bareControl:
        'Use the shared UI {{control}} primitive, or add/extend one in features/shared/ui.',
      bareTable:
        'Build the table from SimpleTable and its parts (or DataGrid for search and sorting), or extend them in features/shared/ui.',
      rawElement:
        'A page is made of components only, so <{{element}}> has no place in it. Use the shared piece for the job (npm run gallery:inventory). Where none covers it, stop on that point and raise one of three things: an enhancement to a shared component, a new shared component, or an exception to do it in the page (rules/react-ui-rules.md §5, A Page Is Made Of Shared Pieces).',
    },
  },
  create(context) {
    const [{ elements }] = context.options;
    return {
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
