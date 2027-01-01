import type { ContestTypeDefinitionListResponse } from '@poolmaster/shared/dto';
import { toContestTypeDefinitionListResponse } from '../../mappers/contest-type-definitions.mapper';
import type { ContestTypeDefinitionService } from './service';

export function createContestTypeDefinitionHandlers(service: Pick<ContestTypeDefinitionService, 'listContestTypeDefinitions'>) {
  return {
    /** Every contest type's definition, the same answer for every viewer. */
    listContestTypeDefinitions: (): ContestTypeDefinitionListResponse => toContestTypeDefinitionListResponse(service.listContestTypeDefinitions()),
  };
}
