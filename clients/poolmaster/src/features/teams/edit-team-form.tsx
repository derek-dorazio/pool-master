import { displayString } from '@poolmaster/contract/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { type SquadDto, updateLeagueSquadMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { FormPage } from '@/features/shared/ui';
import { formPageSave } from '@/lib/form-page-save';
import { TeamFormFields } from './team-form-fields';
import { teamFormSchema, type TeamFormValues } from './team-form-schema';
import { teamReads } from './use-league-squads-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';

const editTeamWrite = apiWrite(updateLeagueSquadMutation, {
  // The league context carries the viewer's team name, which the league menu shows.
  invalidates: (_answer, request) => [...teamReads(request.path.id), ...leagueContextReadsOfEveryLeague()],
  saved: () => ({ title: displayString('page.teams.teamSaved'), tone: 'success' }),
  log: { feature: 'edit-team-form', action: 'team.save' },
});

/**
 * Edit team: name and icon together, saved in one request. Mount it with `key={team.id}` so the
 * draft is built once per team and a background refetch never overwrites what is being typed
 * (rules/react-ui-rules.md §5 Server Data Form-State Hazard).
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
  const form = useForm<TeamFormValues>({
    resolver: zodResolver(teamFormSchema),
    defaultValues: { name: team.name, iconKey: team.iconKey },
  });

  const save = useWrite(editTeamWrite);

  return (
    <FormPage
      cancelTo={returnTo}
      help={displayString('page.teams.teamTheNameAnd')}
      {...formPageSave(form, save, {
        errorFallback: displayString('page.teams.teamWeCouldNot'),
        request: (values) => ({ path: { id: leagueId, squadId: team.id }, body: { name: values.name, iconKey: values.iconKey } }),
        then: () => void navigate(returnTo),
      })}
      pendingLabel={displayString('page.teams.teamSaving')}
      submitLabel={displayString('page.teams.createTeamSave')}
      submitTestId="edit-team-save"
      testId="edit-team-page"
      title={displayString('page.teams.teamEditNameAnd')}
    >
      <TeamFormFields disabled={save.isPending} form={form} idPrefix="edit-team" isViewerOwn={isViewerOwn} />
    </FormPage>
  );
}
