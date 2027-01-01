import type { ContestType } from '@poolmaster/contract';
import type { ContestTypeDefinition } from './contest-type-definition';

/**
 * The contest types whose contests pick players (`ContestTypeDefinition.picksPlayers`), for a query
 * that reads their rows by type. `definitions` is every contest type's (`allDefinitions()`).
 * Don't use for: whether one contest or template picks players, which its `typeDefinition` says.
 */
export function playerPickContestTypes(definitions: readonly Pick<ContestTypeDefinition, 'code' | 'picksPlayers'>[]): ContestType[] {
  return definitions.filter((definition) => definition.picksPlayers).map((definition) => definition.code);
}
