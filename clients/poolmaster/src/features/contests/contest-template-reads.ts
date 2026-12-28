import type { QueryKey } from '@tanstack/react-query';
import {
  getContestTypesCatalogQueryKey,
  getHowToPlayCatalogQueryKey,
  listContestConfigTemplateChoicesQueryKey,
  listContestConfigTemplatesQueryKey,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

/**
 * Every read a contest template's save makes stale: the root admin's lists by sport league,
 * Create contest's choices on an event, and both contest types pages' answers (#3977).
 */
export function contestTemplateReads(): QueryKey[] {
  return [readsOf(listContestConfigTemplatesQueryKey), readsOf(listContestConfigTemplateChoicesQueryKey), getHowToPlayCatalogQueryKey(), getContestTypesCatalogQueryKey()];
}
