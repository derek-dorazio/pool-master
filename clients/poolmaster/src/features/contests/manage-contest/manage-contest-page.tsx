import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { Trophy } from 'lucide-react';
import { useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { ContestExpansionSection } from '@/features/billing/contest-expansion-section';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { Icon, Page, PageByRead, refusalOf, type StatedRefusal } from '@/features/shared/ui';
import type { ContestDetailDto, ContestManagementDetailDto, LeagueDto, SportEventDto } from '@/lib/api';
import type { AsOf } from '@/lib/timed-read';
import { eventOfFirstSlot } from '../contest-events';
import { contestQueryOptions, useLiveContestQuery } from '../use-contest-query';
import { sportEventQueryOptions } from '../use-contest-schedule';
import { managedContestQueryOptions, managedContestReads } from '../use-managed-contest-query';
import { ManageContestCoversSection } from './manage-contest-covers-section';
import { ManageContestDangerSection } from './manage-contest-danger-section';
import { ManageContestSettingsSection } from './manage-contest-settings-section';
import { ManageContestStatusSection } from './manage-contest-status-section';
import { ManageContestTiersSection } from './manage-contest-tiers-section';

/** One contest, by both its reads and its first event. */
type Managed = { contest: ContestDetailDto; event: SportEventDto; managed: ContestManagementDetailDto };

/**
 * Commissioner tools › Contests › one contest: its status and next step first, then its settings
 * as rows with one Edit while the API says they can change, its tiers, and Delete contest in the
 * danger zone.
 */
export function ManageContestPage() {
  const { leagueCode = '', contestId = '' } = useParams<{ leagueCode: string; contestId: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { changeRefusal, league, viewer } = useLeagueContext(leagueCode);
  // Checked again when the API says to, so the status card's next step changes at the contest's lock on an open page.
  const { asOf } = useLiveContestQuery(contestId, () => managedContestReads(contestId));
  if (!league) return null;

  const contestGone = {
    back: { label: displayString('page.contests.manageAllContests'), to: pathTo('manageContests', { leagueCode }) },
    notFound: { title: displayString('page.contests.manageNotInLeague'), body: displayString('page.contests.manageMaybeDeleted') },
  };
  const waiting = { failed: displayString('page.contests.manageLoadFailed'), loading: displayString('page.contests.manageLoading'), testId: 'manage-contest' };
  return (
    <PageByRead
      {...waiting}
      reads={{ contest: contestQueryOptions(contestId), managed: managedContestQueryOptions(league.id, contestId) }}
      wayBack={{ contest: contestGone, managed: contestGone }}
    >
      {({ contest, managed }) => (
        // The first event names the page, and its field and tiers are what the contest is picked from. A
        // season contest's first slot can wait for its event, and every contest is made on at least one.
        <PageByRead {...waiting} reads={sportEventQueryOptions((eventOfFirstSlot(contest) ?? managed.sportEvents.at(0))?.sportEventId ?? '')} wayBack={contestGone}>
          {(event) => <OneContest asOf={asOf} canGrant={viewer.isRootAdmin} changeRefusal={refusalOf('LeagueChangeRefusal', changeRefusal)} contest={contest} event={event} league={league} managed={managed} />}
        </PageByRead>
      )}
    </PageByRead>
  );
}

/** The page once all it shows is read. `changeRefusal` is why the league takes no change now, the API's, which every control that changes the contest is given. */
function OneContest({ asOf, canGrant, changeRefusal, contest, event, league, managed }: Managed & {
  asOf: AsOf | null;
  /** Root admins give entry expansions free. */
  canGrant: boolean;
  changeRefusal: StatedRefusal | null;
  league: LeagueDto;
}) {
  return (
    <Page
      header={{
        facts: [{ kind: 'text', text: eventNameLabel(event) }, { kind: 'labelledDate', label: displayString('page.contests.manageStarts'), value: event.startDate }],
        icon: <Icon icon={Trophy} size={22} />,
        // The stage the lifecycle panel's track shows as current.
        status: { kind: 'status', enumName: 'ContestStatus', value: contest.status },
        title: contest.name,
      }}
      testId="manage-contest-page"
    >
      <ManageContestStatusSection
        asOf={asOf}
        changeRefusal={changeRefusal}
        configuration={managed.configuration}
        contest={contest}
        event={event}
        leagueCode={league.leagueCode}
        nobodyHasEntered={managed.nobodyHasEntered}
        openBlockedBy={managed.openBlockedBy}
        previewRefusal={managed.previewRefusal}
        squadsYetToEnter={managed.squadsYetToEnter}
        tiebreaker={managed.tiebreaker}
      />
      <ManageContestSettingsSection changeRefusal={changeRefusal} contest={contest} event={event} leagueCode={league.leagueCode} managed={managed} />
      <ManageContestCoversSection contest={contest} />
      <ContestExpansionSection canGrant={canGrant} contestId={contest.id} isLeagueActive={changeRefusal === null} leagueId={league.id} />
      <ManageContestTiersSection contest={contest} event={event} managed={managed} />
      {contest.canDelete ? <ManageContestDangerSection changeRefusal={changeRefusal} contest={contest} leagueCode={league.leagueCode} /> : null}
    </Page>
  );
}
