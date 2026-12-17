/**
 * No domain item picked by its position when the model gives it a meaning (#2115;
 * rules/domain-model-conventions-rules.md §17 *Rules Live In The Model, Not In Code*).
 *
 * `rounds.at(-1)` as the final, `games[0]` as game 1 and `events.at(0)` as the contest's event
 * all assume an order the model never promised. The model names each one: a slot kind, a round
 * or game number, a phase, the covered slot. Read that field instead.
 *
 * Reported, on a member or variable named `rounds`, `slots`, `phases`, `events`, `games`,
 * `matches`, `sides`, `seasons`, `regions` or `fieldRows`: an index with a literal (`[0]`),
 * `.at(n)` with a literal, and `[x.length - 1]`. Iterating, mapping and destructuring are not.
 *
 * Where the order is the meaning, the read says so through a named pick that checks it
 * (`packages/shared/domain/list-picks.ts`, #3153): the ends by a declared order
 * (`firstAndLastBy`), the one item (`onlyOne`, `soleItem`), the one row a `take: 1` read holds
 * (`atMostOne`). There is no marker: no pick is excused.
 *
 * Rule: rules/domain-model-conventions-rules.md §17 *Identify by key, never by position*
 * Why lint: `noUncheckedIndexedAccess` (#3153) makes `list[0]` possibly undefined, but whether a
 * position is being used as identity (which round, which slot) is a meaning the compiler cannot
 * see, and `rounds[0] ?? fallback` satisfies the type.
 */

const DOMAIN_LISTS = new Set(['rounds', 'slots', 'phases', 'events', 'games', 'matches', 'sides', 'seasons', 'regions', 'fieldRows']);

/** The name a list is read through: `rounds` in `rounds[0]` and in `league.rounds[0]`. */
function listName(node) {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') return node.property.name;
  return null;
}

function isNumberLiteral(node) {
  if (node.type === 'Literal' && typeof node.value === 'number') return true;
  return node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'Literal' && typeof node.argument.value === 'number';
}

function isLastIndex(node) {
  return node.type === 'BinaryExpression' && node.operator === '-' && node.left.type === 'MemberExpression'
    && !node.left.computed && node.left.property.type === 'Identifier' && node.left.property.name === 'length';
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'No domain item picked by array position: read the field the model gives it (slot kind, round or game number, phase).' },
    schema: [],
    messages: {
      positionalPick:
        '{{pick}} picks a {{list}} item by its position. Read the field the model gives it (a slot kind, a round or game number, a phase, the covered slot) instead (rules/domain-model-conventions-rules.md §17). Where the order is the meaning, read through a pick in packages/shared/domain/list-picks.ts that checks it.',
    },
  },
  create(context) {
    function hit(node, list) {
      context.report({ node, messageId: 'positionalPick', data: { list, pick: context.sourceCode.getText(node) } });
    }

    return {
      MemberExpression(node) {
        if (!node.computed) return;
        const list = listName(node.object);
        if (!list || !DOMAIN_LISTS.has(list)) return;
        if (isNumberLiteral(node.property) || isLastIndex(node.property)) hit(node, list);
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier' || callee.property.name !== 'at') return;
        const list = listName(callee.object);
        if (!list || !DOMAIN_LISTS.has(list) || node.arguments.length !== 1 || !isNumberLiteral(node.arguments[0])) return;
        hit(node, list);
      },
    };
  },
};
