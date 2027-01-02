import type { QueryKey } from '@tanstack/react-query';
import {
  getContestTypesCatalogQueryKey,
  getHowToPlayCatalogQueryKey,
  listContestConfigTemplateChoicesOptions,
  listContestConfigTemplateChoicesQueryKey,
  listContestConfigTemplatesQueryKey,
  type ContestConfigTemplateChoiceListResponse,
  type SportEventDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/**
 * Every read a contest template's save makes stale: the root admin's lists by sport league,
 * Create contest's choices on an event, and both contest types pages' answers (#3977).
 */
export function contestTemplateReads(): QueryKey[] {
  return [readsOf(listContestConfigTemplatesQueryKey), readsOf(listContestConfigTemplateChoicesQueryKey), getHowToPlayCatalogQueryKey(), getContestTypesCatalogQueryKey()];
}

/**
 * One preset as Create contest's form starts from it, by its id among the event's own: those of its
 * sport league for the slots it plays (#2010). Null when the event no longer has it.
 */
export function contestTemplateChoiceQueryOptions({ slotDefinitionIds, sportLeagueId }: Pick<SportEventDto, 'slotDefinitionIds' | 'sportLeagueId'>, templateId: string) {
  return {
    ...listContestConfigTemplateChoicesOptions({ query: { slotDefinitionIds, sportLeagueId } }),
    retry: false,
    select: ({ templates }: ContestConfigTemplateChoiceListResponse) => templates.find(({ id }) => id === templateId) ?? null,
  };
}
