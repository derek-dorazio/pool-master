import { useQuery, type QueryKey } from '@tanstack/react-query';
import { listContestConfigTemplatesOptions, listContestConfigTemplatesQueryKey, type ContestConfigTemplateListResponse } from '@/lib/api';

/** Every template read, however asked: what a write to any contest template makes stale. */
export function contestTemplateReads(): QueryKey[] {
  // Asked with nothing, the key is a part every template read's key holds.
  return [listContestConfigTemplatesQueryKey()];
}

/**
 * Every active contest template, of every sport and league (#803): what the contest types pages
 * show, and where Create contest finds a template chosen on one. Anyone may read them, signed in
 * or not.
 */
export function useActiveContestTemplatesQuery({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    ...listContestConfigTemplatesOptions({ query: { active: true } }),
    select: (answer: ContestConfigTemplateListResponse) => answer.templates,
    enabled,
    retry: false,
  });
}
