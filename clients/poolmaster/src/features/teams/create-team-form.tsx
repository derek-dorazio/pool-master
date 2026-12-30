import { displayString } from '@poolmaster/contract/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { TeamIconKey } from '@poolmaster/contract';
import { useForm } from 'react-hook-form';
import { createLeagueSquadMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { buildLeaguePath } from '@/features/leagues/league-routing';
import { FormPage } from '@/features/shared/ui';
import { formPageSave } from '@/lib/form-page-save';
import { TeamFormFields } from './team-form-fields';
import { createTeamFormSchema, type TeamFormValues } from './team-form-schema';
import { teamReads } from './use-league-squads-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';

const createTeamWrite = apiWrite(createLeagueSquadMutation, {
  // The league context names the viewer's team, so My team then shows the new one.
  invalidates: (_answer, request) => [...teamReads(request.path.id), ...leagueContextReadsOfEveryLeague()],
  saved: () => ({ title: displayString('page.teams.createTeamSaved'), tone: 'success' }),
  log: { feature: 'create-team-form', action: 'team.create' },
});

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

  const create = useWrite(createTeamWrite);

  return (
    <FormPage
      cancelTo={buildLeaguePath(leagueCode)}
      help={displayString('page.teams.createTeamEveryMemberPlays')}
      {...formPageSave(form, create, {
        errorFallback: displayString('page.teams.createTeamWeCouldNot'),
        // A blank name is left out: the API names the team after the member.
        request: (values) => ({ path: { id: leagueId }, body: { ...(values.name === '' ? {} : { name: values.name }), iconKey: values.iconKey } }),
      })}
      isSubmitDisabled={isInactiveLeague}
      pendingLabel={displayString('page.teams.createTeamCreating')}
      submitLabel={displayString('page.teams.createTeamSave')}
      submitTestId="create-team-save"
      testId="create-team-page"
      title={displayString('page.teams.createTeamCreateYourTeam')}
    >
      <TeamFormFields
        disabled={isInactiveLeague || create.isPending}
        form={form}
        idPrefix="create-team"
        isViewerOwn
        nameHelperText={displayString('page.teams.createTeamNameBlank')}
      />
    </FormPage>
  );
}
