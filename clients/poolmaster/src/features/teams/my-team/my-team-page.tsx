import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import { LeaveLeagueSection } from '@/features/leagues/leave-league-section';
import { buildLeagueTeamEditPath, buildLeagueTeamsPath } from '@/features/leagues/league-routing';
import { leagueContextQueryOptions, useLeagueContext } from '@/features/leagues/use-league-context';
import {
  EmptyState,
  LinkButton,
  Page,
  PageByRead,
  Stack,
  actionOf,
  refusalOf,
} from '@/features/shared/ui';
import { CreateTeamForm } from '../create-team-form';
import { TeamAvatar } from '../team-avatar';
import { TeamHistoryLink } from '../team-history-link';
import { TeamOwnersSection } from '../team-owners/team-owners-section';
import { leagueSquadQueryOptions } from '../use-league-squad-query';
import { PastContestsSection } from './past-contests-section';
import { YourEntriesSection } from './your-entries-section';

/**
 * Yours: the viewer's own team in this league, and nothing else: its name and icon with Edit team,
 * then its entries in the current contests and the contests it has finished (#1763), then the way
 * to its trophies and history under Championships (#4122), then its owners, and Leave league as the member's one
 * danger action. The league's all-years view lives on Championships, not here (#1544); every
 * current contest, entered or not, is on League Home. A member with no team yet creates one here.
 */
export function MyTeamPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { changeRefusal, league, viewer } = useLeagueContext(leagueCode);
  const back = { label: displayString('page.leagues.contextGuardBackToWelcome'), to: '/welcome' };

  // "No team" is the league context's answer, so it is known only once that has loaded.
  if (!viewer.mySquadId) {
    return (
      <PageByRead reads={leagueContextQueryOptions(leagueCode)} testId="my-team-page" wayBack={{ back }}>
        {() => (
          <Stack as="section" testId="my-team-page">
            {viewer.isMember && league ? (
              <CreateTeamForm changeRefusal={changeRefusal} leagueCode={leagueCode} leagueId={league.id} />
            ) : (
              <EmptyState
                action={<LinkButton to={buildLeagueTeamsPath(leagueCode)} variant="secondary">{displayString('page.teams.myTeamSeeEveryMember')}</LinkButton>}
                body={displayString('page.teams.myTeamOnlyLeagueMembers')}
                testId="my-team-none"
                title={displayString('page.teams.myTeamYouArenT')}
              />
            )}
          </Stack>
        )}
      </PageByRead>
    );
  }

  const leagueRefusal = refusalOf('LeagueChangeRefusal', changeRefusal);
  return (
    <Page
      header={({ team }) => ({
        actions: [actionOf.edit({
          label: displayString('page.teams.myTeamEditTeam'),
          refusal: leagueRefusal ?? refusalOf('SquadChangeRefusal', team.changeRefusal),
          testId: 'my-team-edit',
          to: buildLeagueTeamEditPath(leagueCode),
        })],
        avatar: <TeamAvatar iconKey={team.iconKey} label={displayString('page.teams.teamIcon', { team: team.name })} size="md" />,
        facts: [{
          kind: 'text',
          text: displayString('page.teams.myTeamIn', { league: league?.name ?? '', owners: displayString('page.teams.ownerCount', { count: team.memberCount }) }),
        }],
        title: team.name,
      })}
      reads={{ league: leagueContextQueryOptions(leagueCode), team: leagueSquadQueryOptions(league?.id ?? '', viewer.mySquadId) }}
      testId="my-team-page"
      wayBack={{ league: { back }, team: { back } }}
    >
      {({ team }) => league && (
        <>
          <YourEntriesSection leagueCode={leagueCode} leagueId={league.id} />
          <PastContestsSection leagueCode={leagueCode} leagueId={league.id} squadId={team.id} />
          <TeamHistoryLink leagueCode={leagueCode} teamId={team.id} />
          <TeamOwnersSection
            leagueId={league.id}
            leagueRefusal={leagueRefusal}
            managesLeague={viewer.managesLeague}
            team={team}
            teamRefusal={refusalOf('SquadChangeRefusal', team.changeRefusal)}
            testId="my-team-owners"
          />
          {viewer.isMember ? <LeaveLeagueSection league={league} /> : null}
        </>
      )}
    </Page>
  );
}
