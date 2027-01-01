import type { ContestTypeDefinitionReader } from '@poolmaster/shared/db';
import type { ContestTypeDefinition } from '@poolmaster/shared/domain';

/**
 * What each contest type is (#4419), for the read that returns the set. It holds only codes, so
 * it asks the reader, as any service that has a contest type without a contest does.
 */
export class ContestTypeDefinitionService {
  constructor(private readonly contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>) {}

  /**
   * Every contest type's definition, in the contest types' declared order: what
   * `listContestTypeDefinitions` answers.
   * Returns: each definition whole; no read of a table is made.
   * Don't use for: a contest's or a setup's own type, which it carries (`typeDefinition`).
   */
  listContestTypeDefinitions(): readonly ContestTypeDefinition[] {
    return this.contestTypeDefinitions.allDefinitions();
  }
}
