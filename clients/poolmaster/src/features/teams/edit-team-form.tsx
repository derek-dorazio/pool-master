import { displayString } from '@poolmaster/shared/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { type SquadDto, updateLeagueSquad } from '@/lib/api';
import { FormPage } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { formPageSave } from '@/lib/form-page-save';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { TeamFormFields } from './team-form-fields';
import { teamFormSchema, type TeamFormValues } from './team-form-schema';

/**
 * Edit team: name and icon together, saved in one request. Mount it with `key={team.id}` so the
 * draft is built once per team and a background refetch never overwrites what is being typed
 * (rules/react-ui-rules.md §5 Server Data Form-State Hazard).
 */
export function EditTeamForm({
  isViewerOwn,
  leagueCode,
  leagueId,
  returnTo,
  team,
}: {
  /** Whether the viewer is editing their own squad, which the field labels speak to. */
  isViewerOwn: boolean;
  leagueCode: string;
  leagueId: string;
  /** Where Cancel and a successful Save go. */
  returnTo: string;
  team: SquadDto;
}) {
  const navigate = useNavigate();
  const form = useForm<TeamFormValues>({
    resolver: zodResolver(teamFormSchema),
    defaultValues: { name: team.name, iconKey: team.iconKey },
  });

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: TeamFormValues) => {
      const response = await updateLeagueSquad({
        path: { id: leagueId, squadId: team.id },
        body: { name: values.name, iconKey: values.iconKey },
      });
      if (!response.data?.squad) {
        throwApiError(response.error, 'Team update response is missing data.');
      }
      return response.data.squad;
    },
    onSuccess: () => {
      void navigate(returnTo);
    },
    // The league context carries the viewer's team name, which the league menu shows.
    invalidates: [QueryKeys.leagueTeams.byLeague(leagueId), QueryKeys.leagues.detail(leagueCode)],
  });

  return (
    <FormPage
      cancelTo={returnTo}
      help={displayString('page.teams.teamTheNameAnd')}
      {...formPageSave(form, saveMutation, displayString('page.teams.teamWeCouldNot'))}
      pendingLabel={displayString('page.teams.teamSaving')}
      submitLabel={displayString('page.teams.createTeamSave')}
      submitTestId="edit-team-save"
      testId="edit-team-page"
      title={displayString('page.teams.teamEditNameAnd')}
    >
      <TeamFormFields disabled={saveMutation.isPending} form={form} idPrefix="edit-team" isViewerOwn={isViewerOwn} />
    </FormPage>
  );
}
