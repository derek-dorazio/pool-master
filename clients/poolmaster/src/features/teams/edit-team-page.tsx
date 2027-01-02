import { displayString } from '@poolmaster/contract/display-strings';
import { zUpdateSquadRequest } from '@poolmaster/contract/sdk/schemas';
import { useNavigate } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { updateLeagueSquadMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { FormPage, Page, refusalOf, type WayBack } from '@/features/shared/ui';
import { teamFields } from './team-form';
import { teamReads } from './use-league-squads-query';
import { leagueSquadQueryOptions } from './use-league-squad-query';
import { leagueContextReadsOfEveryLeague } from '@/features/leagues/league-cache';
import { leagueContextQueryOptions, useLeagueContext } from '@/features/leagues/use-league-context';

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
 * Edit team, the page: a team's name and icon together, saved in one request. My team and
 * Commissioner tools each open it on their own team. Where the league or the team takes no
 * changes, it says why as the API answered and the form is held.
 */
export function EditTeamPage({
  isViewerOwn,
  leagueCode,
  returnTo,
  squadId,
  wayBack,
}: {
  /** Whether the viewer is editing their own squad, which the field labels speak to. */
  isViewerOwn: boolean;
  leagueCode: string;
  /** Where Cancel and a successful Save go. */
  returnTo: string;
  squadId: string | null;
  /** Where the page leads when the team is not there, or is not this viewer's to see. */
  wayBack: WayBack;
}) {
  const navigate = useNavigate();
  // The team's read is asked by the league's id, which the league context gives.
  const leagueId = useLeagueContext(leagueCode).league?.id ?? '';
  return (
    <Page
      header={() => ({ title: displayString('page.teams.editTeamTitle') })}
      reads={{ context: leagueContextQueryOptions(leagueCode), team: leagueSquadQueryOptions(leagueId, squadId) }}
      testId="edit-team-page"
      wayBack={{
        context: { back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } },
        team: wayBack,
      }}
    >
      {({ context, team }) => (
        <FormPage
          cancelTo={returnTo}
          fields={(field) => teamFields(field, { isViewerOwn })}
          help={displayString('page.teams.teamTheNameAnd')}
          inSection
          key={team.id}
          // With both inactive, the league's reason first: the league is activated before the team can change.
          refusal={refusalOf('LeagueChangeRefusal', context.changeRefusal) ?? refusalOf('SquadChangeRefusal', team.changeRefusal)}
          request={(values) => ({ path: { id: context.league.id, squadId: team.id }, body: values })}
          schema={editTeamSchema}
          testId="edit-team"
          then={() => void navigate(returnTo)}
          title={displayString('page.teams.editTeamNameAndIcon')}
          values={{ name: team.name, iconKey: team.iconKey }}
          write={editTeamWrite}
        />
      )}
    </Page>
  );
}
