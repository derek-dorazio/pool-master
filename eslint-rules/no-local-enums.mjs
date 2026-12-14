/**
 * The web app declares no enums of its own (#2107; rules/domain-model-conventions-rules.md §17
 * *Rules Live In The Model, Not In Code*).
 *
 * The contract's enums are generated into the shared package, with their values, order and labels.
 * A local `enum`, or a `const` object whose every value is an upper-case code
 * (`{ INCLUDED: 'INCLUDED', LOCKED: 'LOCKED' }`), is a second set of codes the API never sees:
 * either it copies a shared enum, or it is a domain state the API should name. Use the shared
 * enum, or a field the API adds. A pure layout choice (which tab is open) is a union of
 * lower-case display keys, not codes; a yes/no fact is the API's boolean. There is no list of
 * excused files and no marker: every finding is fixed.
 *
 * Rule: rules/domain-model-conventions-rules.md §17 *The web app holds no domain values*
 * Why lint until #3162: once the web depends on the contract package alone (move D), it imports
 * the enum; until then a local union or const object with the same values is legal TypeScript.
 */
const CODE = /^[A-Z][A-Z0-9_]*$/;

function isCodeObject(init) {
  let node = init;
  while (node && (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression')) node = node.expression;
  if (!node || node.type !== 'ObjectExpression' || node.properties.length < 2) return false;
  // Computed keys (`[SportEventStatus.DRAFT]: 'DRAFT_LABEL'`) map a shared enum to keys; that is a lookup, not new codes.
  return node.properties.every(
    (property) => property.type === 'Property' && !property.computed && property.value.type === 'Literal' && typeof property.value.value === 'string' && CODE.test(property.value.value),
  );
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'No enum declared in the web app: use the shared enum or a field the API adds.' },
    schema: [],
    messages: {
      localEnum:
        '{{name}} declares codes of its own. The contract\'s enums come from the shared package: use the shared enum, or a field the API adds (rules/domain-model-conventions-rules.md §17).',
    },
  },
  create(context) {
    function report(node, name) {
      context.report({ node, messageId: 'localEnum', data: { name } });
    }

    return {
      TSEnumDeclaration(node) {
        report(node, node.id.name);
      },
      VariableDeclarator(node) {
        if (node.parent.kind !== 'const' || node.id.type !== 'Identifier' || !isCodeObject(node.init)) return;
        report(node, node.id.name);
      },
    };
  },
};
