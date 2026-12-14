import { getInvitationPreview, type InvitationPreviewResponse } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

export type InvitationPreview = InvitationPreviewResponse['invitation'];

export function getInvitationPreviewQueryKey(inviteCode: string) {
  return QueryKeys.invitations.leaguePreview(inviteCode);
}

export async function fetchInvitationPreview(inviteCode: string): Promise<InvitationPreview> {
  const response = await getInvitationPreview({ path: { inviteCode } });
  return response.data.invitation;
}
