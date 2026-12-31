import { displayString } from '@poolmaster/contract/display-strings';
import { TeamIconKey } from '@poolmaster/contract';
import { zCreateSquadRequest } from '@poolmaster/contract/sdk/schemas';
import { createLeagueSquadMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { buildLeaguePath } from '@/features/leagues/league-routing';
import { FormPage } from '@/features/shared/ui';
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
  isInactiveLeague,
  leagueCode,
  leagueId,
}: {
  isInactiveLeague: boolean;
  leagueCode: string;
  leagueId: string;
}) {
  return (
    <FormPage
      cancelTo={buildLeaguePath(leagueCode)}
      creates
      fields={(field) => teamFields(field, { isViewerOwn: true, nameHelperText: displayString('page.teams.createTeamNameBlank') })}
      help={displayString('page.teams.createTeamEveryMemberPlays')}
      request={(values) => ({ path: { id: leagueId }, body: values })}
      schema={zCreateSquadRequest}
      testId="create-team"
      title={displayString('page.teams.createTeamCreateYourTeam')}
      // The page says so in full above the form; the button points at the same sentence.
      unavailable={isInactiveLeague ? displayString('page.teams.myTeamThisLeagueIs') : undefined}
      values={{ name: '', iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD }}
      write={createTeamWrite}
    />
  );
}
