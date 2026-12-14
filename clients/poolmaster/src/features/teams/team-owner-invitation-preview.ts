import { type TeamOwnerInvitationPreviewResponse, getTeamOwnerInvitationPreview } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

export type TeamOwnerInvitationPreview = TeamOwnerInvitationPreviewResponse['invitation'];

export function getTeamOwnerInvitationPreviewQueryKey(inviteCode: string) {
  return QueryKeys.invitations.teamOwnerPreview(inviteCode);
}

export async function fetchTeamOwnerInvitationPreview(
  inviteCode: string,
): Promise<TeamOwnerInvitationPreview> {
  const response = await getTeamOwnerInvitationPreview({ path: { inviteCode } });
  return response.data.invitation;
}
