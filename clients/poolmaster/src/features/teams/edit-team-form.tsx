import { displayString } from '@poolmaster/contract/display-strings';
import { zUpdateSquadRequest } from '@poolmaster/contract/sdk/schemas';
import { useNavigate } from 'react-router';
import { type SquadDto, updateLeagueSquadMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { FormPage } from '@/features/shared/ui';
import { teamFields } from './team-form';
import { teamReads } from './use-league-squads-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';

const editTeamWrite = apiWrite(updateLeagueSquadMutation, {
  // The league context carries the viewer's team name, which the league menu shows.
  invalidates: (_answer, request) => [...teamReads(request.path.id), ...leagueContextReadsOfEveryLeague()],
  saved: () => ({ title: displayString('page.teams.teamSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.teams.teamWeCouldNot') },
  log: { feature: 'edit-team-form', action: 'team.save' },
});

// The API reads an absent name as "leave it as it is"; this form always sends one, so it requires it.
const editTeamSchema = zUpdateSquadRequest.required({ name: true });

/**
 * Edit team: name and icon together, saved in one request. Mount it with `key={team.id}` so the
 * form starts again for another team.
 */
export function EditTeamForm({
  isViewerOwn,
  leagueId,
  returnTo,
  team,
}: {
  /** Whether the viewer is editing their own squad, which the field labels speak to. */
  isViewerOwn: boolean;
  leagueId: string;
  /** Where Cancel and a successful Save go. */
  returnTo: string;
  team: SquadDto;
}) {
  const navigate = useNavigate();
  return (
    <FormPage
      cancelTo={returnTo}
      fields={(field) => teamFields(field, { isViewerOwn })}
      help={displayString('page.teams.teamTheNameAnd')}
      request={(values) => ({ path: { id: leagueId, squadId: team.id }, body: values })}
      schema={editTeamSchema}
      testId="edit-team"
      then={() => void navigate(returnTo)}
      title={displayString('page.teams.teamEditNameAnd')}
      values={{ name: team.name, iconKey: team.iconKey }}
      write={editTeamWrite}
    />
  );
}
