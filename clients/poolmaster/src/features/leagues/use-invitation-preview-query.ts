import { useQuery } from '@tanstack/react-query';
import { fetchInvitationPreview, getInvitationPreviewQueryKey } from './invitation-preview';

/** A league invitation's preview by its code: the one read the join page and sign-in share. No code reads nothing. */
export function useInvitationPreviewQuery(inviteCode: string | null | undefined) {
  return useQuery({
    queryKey: getInvitationPreviewQueryKey(inviteCode ?? ''),
    queryFn: () => fetchInvitationPreview(inviteCode ?? ''),
    enabled: Boolean(inviteCode),
    retry: false,
  });
}
