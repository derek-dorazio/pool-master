import { displayString } from '@poolmaster/contract/display-strings';
import { TeamIconKey, type LeagueChangeRefusal } from '@poolmaster/contract';
import { zCreateSquadRequest } from '@poolmaster/contract/sdk/schemas';
import { createLeagueSquadMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { FormPage, refusalOf } from '@/features/shared/ui';
import { teamFields } from './team-form';
import { teamReads } from './use-league-squads-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';

const createTeamWrite = apiWrite(createLeagueSquadMutation, {
  // The league context names the viewer's team, so My team then shows the new one.
  invalidates: (_answer, request) => [...teamReads(request.path.id), ...leagueContextReadsOfEveryLeague()],
  saved: () => ({ title: displayString('page.teams.createTeamSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.teams.createTeamWeCouldNot') },
  log: { feature: 'create-team-form', action: 'team.create' },
});

/**
 * Create team: for a member who has no team yet in this league (a commissioner who just created
 * the league). Saving refreshes the league context, which names the viewer's new team, so My team
 * then shows it. A blank name is the API's to choose, after the member.
 */
export function CreateTeamForm({
  changeRefusal,
  leagueCode,
  leagueId,
}: {
  /** Why the league takes no changes now, as the league context answers it. */
  changeRefusal: LeagueChangeRefusal | null;
  leagueCode: string;
  leagueId: string;
}) {
  return (
    <FormPage
      cancelTo={pathTo('leagueHome', { leagueCode })}
      creates={displayString('page.teams.createTeamCreate')}
      fields={(field) => teamFields(field, { isViewerOwn: true, nameHelperText: displayString('page.teams.createTeamNameBlank') })}
      help={displayString('page.teams.createTeamEveryMemberPlays')}
      refusal={refusalOf('LeagueChangeRefusal', changeRefusal)}
      request={(values) => ({ path: { id: leagueId }, body: values })}
      schema={zCreateSquadRequest}
      testId="create-team"
      title={displayString('page.teams.createTeamCreateYourTeam')}
      values={{ name: '', iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }}
      write={createTeamWrite}
    />
  );
}
