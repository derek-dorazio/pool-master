import { queryOptions, useQuery } from '@tanstack/react-query';
import { getInvitationPreviewOptions } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';

/** A league invitation's preview by its code: the one read the join page and sign-in share. No code reads nothing. */
export function invitationPreviewQueryOptions(inviteCode: string | null | undefined) {
  return queryOptions({
    ...readWhenKnown(getInvitationPreviewOptions, inviteCode ? { path: { inviteCode } } : null),
    select: (answer) => answer.invitation,
    retry: false,
  });
}

export function useInvitationPreviewQuery(inviteCode: string | null | undefined) {
  return useQuery(invitationPreviewQueryOptions(inviteCode));
}
