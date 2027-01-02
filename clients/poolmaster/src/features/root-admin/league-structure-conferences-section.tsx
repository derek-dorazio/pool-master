import { displayString } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { ListSection, PlainList, ReadOnlyDetailModal, type DataGridColumns } from '@/features/shared/ui';
import { listSportLeagueConferencesOptions, type ListSportLeagueConferencesResponse, type SportLeagueConferenceDivisionDto, type SportLeagueConferenceDto } from '@/lib/api';
import { providerCodeText } from './league-structure-rows';

/** Each provider code of a conference or division in one line; "No provider" where no feed names it. */
function providerCodesText(row: Pick<SportLeagueConferenceDto, 'providerCodes'>): string {
  return row.providerCodes.length === 0 ? displayString('page.rootAdmin.leagueNoProvider') : row.providerCodes.map(providerCodeText).join(', ');
}

/** A division in one line, with its code and each provider's code for it. */
function divisionText(division: SportLeagueConferenceDivisionDto): string {
  return `${division.name} (${division.code}) · ${providerCodesText(division)}`;
}

const COLUMNS: DataGridColumns<SportLeagueConferenceDto> = [
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.leagueConferencesName'),
    meta: { info: displayString('page.rootAdmin.leagueConferencesNameInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'code',
    header: displayString('page.rootAdmin.leagueConferencesCode'),
    meta: { info: displayString('page.rootAdmin.leagueConferencesCodeInfo'), type: { kind: 'text' } },
  },
  {
    id: 'divisions',
    accessorFn: ({ divisions }) => divisions.map((division) => division.name).join(', '),
    header: displayString('page.rootAdmin.leagueConferencesDivisions'),
    meta: { info: displayString('page.rootAdmin.leagueConferencesDivisionsInfo'), type: { kind: 'text' } },
  },
  {
    id: 'providerCodes',
    accessorFn: ({ providerCodes }) => providerCodes.map(providerCodeText).join(', '),
    header: displayString('page.rootAdmin.leagueProviderCodes'),
    meta: { info: displayString('page.rootAdmin.leagueConferencesCodesInfo'), type: { kind: 'text' } },
  },
];

function conferencesOf(sportLeagueId: string) {
  return listSportLeagueConferencesOptions({ path: { sportLeagueId } });
}

/**
 * The Definitions tab's Conferences section (#2052): the league's conferences by display order, set
 * by migration; a row opens one to read with its description and its divisions' provider codes.
 */
export function LeagueStructureConferencesSection({ sportLeagueId }: { sportLeagueId: string }) {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.leagueConferencesNone')}
      failed={displayString('page.rootAdmin.leagueConferencesFailed')}
      loading={displayString('page.rootAdmin.leagueConferencesLoading')}
      read={{
        ...conferencesOf(sportLeagueId),
        select: ({ conferences }: ListSportLeagueConferencesResponse) => conferences,
      }}
      row={{ dialog: (conferenceId, close) => <ConferenceDialog conferenceId={conferenceId} key={conferenceId} onClose={close} sportLeagueId={sportLeagueId} /> }}
      rowNoun="page.shared.gridRowConference"
      testId="root-admin-league-structure-conferences"
      title={displayString('page.rootAdmin.leagueConferencesTitle')}
      urlKey="conferences"
    />
  );
}

/** A conference to read, with no Edit: migrations own these rows. */
function ConferenceDialog({ conferenceId, onClose, sportLeagueId }: { conferenceId: string; onClose: () => void; sportLeagueId: string }) {
  const { data: conference } = useQuery({
    ...conferencesOf(sportLeagueId),
    select: ({ conferences }) => conferences.find(({ id }) => id === conferenceId),
    // The list already holds it, so opening a row does not read the whole list again.
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (conference === undefined) return null;
  return (
    <ReadOnlyDetailModal
      detailContent={conference.divisions.length === 0
        ? undefined
        : <PlainList items={conference.divisions.map(divisionText)} marker="none" testId="root-admin-league-structure-conference-divisions" />}
      details={[
        { id: 'code', label: displayString('page.rootAdmin.leagueConferencesCode'), value: conference.code },
        { id: 'description', label: displayString('page.rootAdmin.leagueConferencesDescription'), value: conference.description },
        { id: 'provider-codes', label: displayString('page.rootAdmin.leagueProviderCodes'), value: providerCodesText(conference) },
      ]}
      onCancel={onClose}
      onOpenChange={(open) => (open ? undefined : onClose())}
      open
      size="sm"
      testId="root-admin-league-structure-conference"
      title={conference.name}
    />
  );
}
