import { displayString } from '@poolmaster/contract/display-strings';
import { zUpdateParticipantRequest } from '@poolmaster/contract/sdk/schemas';
import { useQuery } from '@tanstack/react-query';
import { FormDialog } from '@/features/shared/ui';
import { listSportLeagueParticipantOverviewsOptions, updateParticipantMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { leagueParticipantOverviewReads } from './use-sport-league-page';

const saveParticipantWrite = apiWrite(updateParticipantMutation, {
  invalidates: () => leagueParticipantOverviewReads(),
  refused: { fallback: displayString('page.rootAdmin.leagueParticipantNotSaved') },
  log: { feature: 'root-admin-league-page', action: 'leaguePage.participant.save' },
});

const participantSchema = zUpdateParticipantRequest
  .pick({ name: true, shortName: true, nationality: true, ranking: true, note: true })
  .required({ name: true });

/**
 * Edits one participant on a league's Participants list: name, short name, country and rank.
 * The API writes a hand-added participant's values as sent, and holds a changed name or country of
 * a fed one as a correction, which it refuses without the note. The note field is drawn only where
 * the row says a correction takes one. Only changed values are sent, so a save never overwrites
 * what a sync wrote since the dialog opened.
 */
export function LeagueParticipantDialog({ onClose, participantId, sportLeagueId }: { onClose: () => void; participantId: string; sportLeagueId: string }) {
  const { data: participant } = useQuery({
    ...listSportLeagueParticipantOverviewsOptions({ path: { sportLeagueId } }),
    select: ({ participants }) => participants.find(({ id }) => id === participantId),
    // The list already holds it, so opening a row does not read the whole list again.
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (participant === undefined) return null;
  return (
    <FormDialog
      fields={(field) => [
        field.text('name', { label: displayString('page.rootAdmin.leagueParticipantName') }),
        field.text('shortName', { label: displayString('page.rootAdmin.leagueParticipantsShortName') }),
        field.text('nationality', { label: displayString('page.rootAdmin.leagueParticipantsCountry') }),
        field.number('ranking', { label: displayString('page.rootAdmin.leagueParticipantsRank') }),
        // A note is kept only on a correction, which the row says it takes.
        ...(participant.correctionTakesNote ? [field.longText('note', {
          label: displayString('page.rootAdmin.leagueParticipantNote'),
          helperText: displayString('page.rootAdmin.leagueParticipantNoteHelp'),
        })] : []),
      ]}
      onClose={onClose}
      open
      // An emptied text box comes through as absent, so a value that was there and is gone is sent as empty.
      request={({ name, note, ranking = null, nationality = '', shortName = '' }) => ({
        path: { id: participant.id },
        body: {
          ...(name !== participant.name && { name }),
          ...(shortName !== (participant.shortName ?? '') && { shortName }),
          ...(nationality !== (participant.nationality ?? '') && { nationality }),
          ...(ranking !== participant.ranking && { ranking }),
          ...(note ? { note } : {}),
        },
      })}
      schema={participantSchema}
      testId="root-admin-league-participant"
      title={participant.name}
      values={{
        name: participant.name,
        shortName: participant.shortName ?? '',
        nationality: participant.nationality ?? '',
        ranking: participant.ranking ?? '',
        note: '',
      }}
      write={saveParticipantWrite}
    />
  );
}
