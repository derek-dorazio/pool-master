import { displayString } from '@poolmaster/shared/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { TeamIconKey } from '@poolmaster/shared/domain';
import { useForm } from 'react-hook-form';
import { createLeagueSquad } from '@/lib/api';
import { buildLeaguePath } from '@/features/leagues/league-routing';
import { FormPage } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { formPageSave } from '@/lib/form-page-save';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { TeamFormFields } from './team-form-fields';
import { createTeamFormSchema, type TeamFormValues } from './team-form-schema';

/**
 * Create team: for a member who has no team yet in this league (a commissioner who just created
 * the league). Saving refreshes the league context, which names the viewer's new team, so My team
 * then shows it.
 */
export function CreateTeamForm({
  isInactiveLeague,
  leagueCode,
  leagueId,
}: {
  isInactiveLeague: boolean;
  leagueCode: string;
  leagueId: string;
}) {
  const form = useForm<TeamFormValues>({
    resolver: zodResolver(createTeamFormSchema),
    defaultValues: {
      // Blank: the API names the team after the member, made unique in the league.
      name: '',
      iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
    },
  });

  const createMutation = useInvalidatingMutation({
    mutationFn: async (values: TeamFormValues) => {
      const response = await createLeagueSquad({
        path: { id: leagueId },
        body: { ...(values.name === '' ? {} : { name: values.name }), iconKey: values.iconKey },
      });
      if (!response.data?.squad) {
        throwApiError(response.error, 'Team creation response is missing data.');
      }
      return response.data.squad;
    },
    invalidates: [QueryKeys.leagueTeams.byLeague(leagueId), QueryKeys.leagues.detail(leagueCode)],
  });

  return (
    <FormPage
      cancelTo={buildLeaguePath(leagueCode)}
      help={displayString('page.teams.createTeamEveryMemberPlays')}
      {...formPageSave(form, createMutation, displayString('page.teams.createTeamWeCouldNot'))}
      isSubmitDisabled={isInactiveLeague}
      pendingLabel={displayString('page.teams.createTeamCreating')}
      submitLabel={displayString('page.teams.createTeamSave')}
      submitTestId="create-team-save"
      testId="create-team-page"
      title={displayString('page.teams.createTeamCreateYourTeam')}
    >
      <TeamFormFields
        disabled={isInactiveLeague || createMutation.isPending}
        form={form}
        idPrefix="create-team"
        isViewerOwn
        nameHelperText={displayString('page.teams.createTeamNameBlank')}
      />
    </FormPage>
  );
}
