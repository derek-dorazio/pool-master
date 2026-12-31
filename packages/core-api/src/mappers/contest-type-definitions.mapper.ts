import type { AssertTrue } from '@poolmaster/contract';
import type { ContestTypeDefinition } from '@poolmaster/shared/domain';
import type { ContestTypeDefinitionDto, ContestTypeDefinitionListResponse } from '@poolmaster/shared/dto';

/**
 * The read returns every fact the definition has (#4419): a field added to
 * `ContestTypeDefinition` fails the typecheck here until the DTO and the mapper below carry it.
 */
export type EveryDefinitionFactIsReturned = AssertTrue<keyof ContestTypeDefinition extends keyof ContestTypeDefinitionDto ? true : false>;

/** One contest type's definition as the API sends it: each field picked by name, never spread. */
export function toContestTypeDefinitionDto(definition: ContestTypeDefinition): ContestTypeDefinitionDto {
  return {
    code: definition.code,
    description: definition.description,
    contestFormat: definition.contestFormat,
    board: definition.board,
    entryMethod: definition.entryMethod,
  };
}

/** `listContestTypeDefinitions`' answer: every definition, in the order it was read. */
export function toContestTypeDefinitionListResponse(definitions: readonly ContestTypeDefinition[]): ContestTypeDefinitionListResponse {
  return { contestTypeDefinitions: definitions.map(toContestTypeDefinitionDto) };
}
