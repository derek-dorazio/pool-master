import { useQuery } from '@tanstack/react-query';
import { listLeagueInvitations, type LeagueMembershipDto, type ListLeagueInvitationsResponse } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import { InvitesPageInvitePeopleSection } from './invites-page-invite-people-section';
import { InvitesPageWaitingInvitesSection } from './invites-page-waiting-invites-section';

/**
 * League invitations, on Commissioner tools › Invites: "Invite people" (by email, or the join link)
 * and the invites still waiting on an answer. Commissioner only, like the endpoints behind it.
 *
 * An invite is pending until it is accepted or cancelled. An email invite past its expiry is still
 * listed, under Expired, so the commissioner can resend it; a resend issues a new link and the old
 * one stops working. A join link can only be cancelled.
 *
 * Every row's "⋯" can copy its own link (#476). With the invite email switched off, a resend sends
 * nothing, so copying the new link is how the commissioner gets it to the invitee. Each email
 * invite says where its email stands (#844): it is sent a moment after the invite is made.
 */
type LeagueInvitationsProps = {
  isInactiveLeague: boolean;
  leagueId: string;
  membersByUserId: Map<string, LeagueMembershipDto>;
};

export function LeagueInvitations({ isInactiveLeague, leagueId, membersByUserId }: LeagueInvitationsProps) {
  const invitationsKey = QueryKeys.leagueInvitations.byLeague(leagueId);

  const invitationsQuery = useQuery({
    queryKey: invitationsKey,
    queryFn: async (): Promise<ListLeagueInvitationsResponse> => {
      const response = await listLeagueInvitations({ path: { id: leagueId } });
      if (!response.data?.invitations) {
        throwApiError(response.error, 'League invitation list response is missing data.');
      }
      return response.data;
    },
    enabled: Boolean(leagueId),
    retry: false,
  });

  // The invitations arrive newest first, and the API names the join link to share (#3140).
  const invitations = invitationsQuery.data?.invitations;
  const joinLinkId = invitationsQuery.data?.joinLinkId ?? null;
  const joinLink = invitations?.find((invitation) => invitation.id === joinLinkId);

  return (
    <div className="space-y-8" data-testid="league-invitations">
      <InvitesPageInvitePeopleSection
        invitationsKey={invitationsKey}
        isInactiveLeague={isInactiveLeague}
        joinLink={joinLink}
        leagueId={leagueId}
      />
      <InvitesPageWaitingInvitesSection
        invitations={invitations}
        invitationsKey={invitationsKey}
        isError={invitationsQuery.isError}
        isInactiveLeague={isInactiveLeague}
        isLoading={invitationsQuery.isLoading}
        leagueId={leagueId}
        membersByUserId={membersByUserId}
        onRetry={() => void invitationsQuery.refetch()}
      />
    </div>
  );
}
