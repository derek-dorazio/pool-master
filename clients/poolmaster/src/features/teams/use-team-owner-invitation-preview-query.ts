import { useQuery } from '@tanstack/react-query';
import { fetchTeamOwnerInvitationPreview, getTeamOwnerInvitationPreviewQueryKey } from './team-owner-invitation-preview';

/** A co-owner invitation's preview by its code: the one read the join page and sign-in share. No code reads nothing. */
export function useTeamOwnerInvitationPreviewQuery(inviteCode: string | null | undefined) {
  return useQuery({
    queryKey: getTeamOwnerInvitationPreviewQueryKey(inviteCode ?? ''),
    queryFn: () => fetchTeamOwnerInvitationPreview(inviteCode ?? ''),
    enabled: Boolean(inviteCode),
    retry: false,
  });
}
