/**
 * No catch-all update in a repository port (#2982; rules/architecture-rules.md §5 *One function per
 * question*).
 *
 * A port method that takes `Partial<Entity>` (or `Partial<Omit<Entity, …>>`) accepts every column,
 * ids, foreign keys and create-only ones included, which the adapter then silently drops, and its
 * callers use the one method for different changes (rename, deactivate, accept, revoke). A port
 * names each change instead: `rename`, `inactivate`, `revokePending`. A typed edit that lists the
 * columns it may change is fine: `Partial<Pick<Entity, 'name' | 'iconKey'>>`.
 *
 * A port method named `update` or `patch` is refused too (#3023), whatever it takes: the name says
 * "some change" and invites every later change into it. Name the change (`edit`, `move`,
 * `setActive`, `rename`).
 *
 * Linted where ports are declared (`packages/shared/db/**ports.ts`), so a type alias declared
 * there is caught where it is written.
 *
 * Rule: rules/architecture-rules.md §5 *One function per question*
 * Why lint: a port may legally declare `Partial<Entity>`; the rule bans that one type shape in
 * ports, which no compiler setting can.
 */
function typeName(node) {
  if (node?.type !== 'TSTypeReference') return null;
  return node.typeName.type === 'Identifier' ? node.typeName.name : null;
}

function typeArguments(node) {
  return (node.typeArguments ?? node.typeParameters)?.params ?? [];
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A repository port names each change; no Partial<Entity> catch-all update.' },
    schema: [],
    messages: {
      catchAll:
        'Partial<{{inner}}> lets a caller write any column, ids and create-only ones included. Name the change as its own port method (rename, inactivate, revokePending), or list the columns it may change with Partial<Pick<{{inner}}, …>> (rules/architecture-rules.md §5 One function per question).',
      catchAllName:
        'A port method named "{{name}}" says only "some change", and every later change lands in it. Name the change it makes (edit, move, setActive, rename) (rules/architecture-rules.md §5 One function per question).',
    },
  },
  create(context) {
    const CATCH_ALL_NAMES = new Set(['update', 'patch']);
    const reportName = (node) => {
      if (node.parent?.type !== 'TSInterfaceBody' || node.computed || node.key.type !== 'Identifier') return;
      if (CATCH_ALL_NAMES.has(node.key.name)) context.report({ node: node.key, messageId: 'catchAllName', data: { name: node.key.name } });
    };
    return {
      TSMethodSignature: reportName,
      TSPropertySignature(node) {
        if (node.typeAnnotation?.typeAnnotation.type === 'TSFunctionType') reportName(node);
      },
      TSTypeReference(node) {
        if (typeName(node) !== 'Partial') return;
        const [inner] = typeArguments(node);
        if (!inner) return;
        const innerName = typeName(inner);
        // A Pick lists the columns; anything else (a whole type, an Omit of one) does not.
        if (innerName === 'Pick') return;
        context.report({ node, messageId: 'catchAll', data: { inner: context.sourceCode.getText(inner) } });
      },
    };
  },
};
