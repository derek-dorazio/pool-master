import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { ListSection, useDisplayPreferences } from '@/features/shared/ui';
import { listSportLeagueParticipantOverviewsOptions, type ListSportLeagueParticipantOverviewsResponse } from '@/lib/api';
import { leagueParticipantColumnIds, leagueParticipantColumns } from './league-participant-columns';
import { LeagueParticipantDialog } from './league-participant-dialog';
import { useLeaguePage } from './league-page-context';

/** One read of a league's participants, as the API orders them. */
function participantsOf(sportLeagueId: string) {
  return {
    ...listSportLeagueParticipantOverviewsOptions({ path: { sportLeagueId } }),
    select: ({ participants }: ListSportLeagueParticipantOverviewsResponse) => participants,
  };
}

/**
 * The League page's Participants tab (#1866): every participant of the league in one list, its
 * columns fitting the league's kind; a row opens the form that changes it.
 */
export function LeagueParticipantsTab() {
  const { sportLeague } = useLeaguePage();
  const { locale } = useDisplayPreferences();
  const read = participantsOf(sportLeague.id);
  // The same read the list draws, asked here only to know which columns have anything in them.
  const { data: participants } = useQuery(read);
  const columns = useMemo(
    () => leagueParticipantColumns(leagueParticipantColumnIds(participants ?? []), locale),
    [participants, locale],
  );

  return (
    <ListSection
      columns={columns}
      empty={displayString('page.rootAdmin.leagueParticipantsNone')}
      failed={displayString('page.rootAdmin.leagueParticipantsFailed')}
      loading={displayString('page.rootAdmin.leagueParticipantsLoading')}
      read={read}
      row={{ dialog: (participantId, close) => <LeagueParticipantDialog key={participantId} onClose={close} participantId={participantId} sportLeagueId={sportLeague.id} /> }}
      rowNoun="page.shared.gridRowParticipant"
      testId="root-admin-league-participants"
      title={displayString('page.rootAdmin.leagueParticipantsTitle')}
      urlKey="participants"
    />
  );
}
