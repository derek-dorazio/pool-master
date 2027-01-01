import type { ContestType } from '@poolmaster/contract';
import { useQuery } from '@tanstack/react-query';
import { listContestTypeDefinitionsOptions, type ListContestTypeDefinitionsResponse } from '@/lib/api';

/**
 * What a contest type is (`ContestTypeDefinition`), for a screen that has a setup's contest type and
 * no contest to read the fact from, such as the pick preview. The facts are fixed between
 * deployments, so one read serves every screen. A contest's own answers send the facts its pages
 * need: read them there.
 */
export function useContestTypeDefinitionQuery(contestType: ContestType) {
  return useQuery({
    ...listContestTypeDefinitionsOptions(),
    select: (answer: ListContestTypeDefinitionsResponse) => definitionOf(answer, contestType),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The API answers every contest type, so one missing is a defect, shown as the read's error. */
function definitionOf({ contestTypeDefinitions }: ListContestTypeDefinitionsResponse, contestType: ContestType) {
  const definition = contestTypeDefinitions.find(({ code }) => code === contestType);
  if (definition === undefined) throw new Error(`The API answered no definition of the contest type ${contestType}.`);
  return definition;
}
