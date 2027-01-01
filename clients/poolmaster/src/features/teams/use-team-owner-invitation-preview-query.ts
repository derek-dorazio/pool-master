import { queryOptions, useQuery } from '@tanstack/react-query';
import { getTeamOwnerInvitationPreviewOptions } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';

/** A co-owner invitation's preview by its code: the one read the join page and sign-in share. No code reads nothing. */
export function teamOwnerInvitationPreviewQueryOptions(inviteCode: string | null | undefined) {
  return queryOptions({
    ...readWhenKnown(getTeamOwnerInvitationPreviewOptions, inviteCode ? { path: { inviteCode } } : null),
    select: (answer) => answer.invitation,
    retry: false,
  });
}

export function useTeamOwnerInvitationPreviewQuery(inviteCode: string | null | undefined) {
  return useQuery(teamOwnerInvitationPreviewQueryOptions(inviteCode));
}
