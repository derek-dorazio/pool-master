/**
 * The static adapter: a `DefinitionReader` that loads its definitions from a code package
 * instead of a database table (#4418; `rules/domain-model-conventions-rules.md` §17 *A fixed set
 * of facts is a definition, read through a port*). `Static…` names where it loads from, as
 * `Prisma…` does for a table. One function serves every set: there is no adapter class per set.
 *
 * - Use it for: a list in `packages/shared/domain/static-data/`, which holds facts about the
 *   members of a closed, product-defined set that are fixed between deployments.
 * - Not for: anything that can change while the app runs, or a fact about one row. Those are
 *   tables with a `Prisma…` adapter.
 * - To add a set: one line in `composition/definitions.ts`, handing this its list and its enum's
 *   declared order. Only the composition root calls this or imports a list's value.
 */
import { compareByEnumOrder, type EnumOrder } from '@poolmaster/contract';
import type { DefinitionOf, DefinitionReader } from '@poolmaster/shared/db';

/**
 * The reader of one set's definitions, built once from its exhaustive list. `order` is the
 * enum's declared order, which `allDefinitions()` answers in.
 */
export function staticDefinitionReader<Code extends string, Definition extends { readonly code: Code }>(
  // `& { code: Member }`: an entry filed under another member's code does not compile, also where
  // every member has one shape and `DefinitionOf` is the definition type itself.
  definitions: { readonly [Member in Code]: DefinitionOf<Definition, Member> & { readonly code: Member } },
  order: EnumOrder<Code>,
): DefinitionReader<Code, Definition> {
  const inOrder = compareByEnumOrder(order);
  const members: Readonly<Record<Code, Definition>> = definitions;
  const all: readonly Definition[] = Object.values<Definition>(members).sort((left, right) => inOrder(left.code, right.code));
  return {
    definitionOf: (code) => definitions[code],
    allDefinitions: () => all,
  };
}
