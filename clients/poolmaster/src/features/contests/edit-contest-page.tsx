import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { formatContestTypeName, sportVocabulary } from '@poolmaster/contract';
import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { FormPage, PageByRead, refusalOf, type StatedRefusal } from '@/features/shared/ui';
import type { ContestDetailDto, ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import { eventOfFirstSlot } from './contest-events';
import { contestNamePart, contestSetupPart } from './contest-form';
import { joinFormParts } from './contest-form-part';
import { saveContestSetupWrite } from './contest-setup-writes';
import { PickPreviewDialog } from './pick-preview-dialog';
import { contestQueryOptions } from './use-contest-query';
import { sportEventQueryOptions } from './use-contest-schedule';
import { managedContestQueryOptions } from './use-managed-contest-query';

/**
 * Commissioner tools › Contests › one contest › Edit: its name, rules and scoring, saved together
 * in one write (#2626). Only a contest the API says can be edited is: once open, this page goes
 * back to the contest's, which says its settings are locked.
 */
export function EditContestPage() {
  const { leagueCode = '', contestId = '' } = useParams<{ leagueCode: string; contestId: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { changeRefusal, league } = useLeagueContext(leagueCode);
  if (!league) return null;

  const contestGone = {
    back: { label: displayString('page.contests.manageAllContests'), to: pathTo('manageContests', { leagueCode }) },
    notFound: { title: displayString('page.contests.manageNotInLeague'), body: displayString('page.contests.manageMaybeDeleted') },
  };
  const waiting = { failed: displayString('page.contests.manageLoadFailed'), loading: displayString('page.contests.editLoading'), testId: 'edit-contest' };
  return (
    <PageByRead
      {...waiting}
      reads={{ contest: contestQueryOptions(contestId), managed: managedContestQueryOptions(league.id, contestId) }}
      wayBack={{ contest: contestGone, managed: contestGone }}
    >
      {({ contest, managed }) => (managed.canEditRules ? (
        // The first event names what the contest is on, and its words and prices are what its rules are typed against.
        <PageByRead {...waiting} reads={sportEventQueryOptions((eventOfFirstSlot(contest) ?? managed.sportEvents.at(0))?.sportEventId ?? '')} wayBack={contestGone}>
          {(event) => <EditContestForm changeRefusal={refusalOf('LeagueChangeRefusal', changeRefusal)} contest={contest} event={event} key={contest.id} leagueCode={leagueCode} managed={managed} />}
        </PageByRead>
      ) : <Navigate replace to={pathTo('manageContest', { leagueCode, contestId })} />)}
    </PageByRead>
  );
}

/** The form once all it starts from is read. */
function EditContestForm({ changeRefusal, contest, event, leagueCode, managed }: {
  /** Why the league takes no change now, the API's. */
  changeRefusal: StatedRefusal | null;
  contest: ContestDetailDto;
  event: SportEventDto;
  leagueCode: string;
  managed: ContestManagementDetailDto;
}) {
  const navigate = useNavigate();
  const [previewed, setPreviewed] = useState<Record<string, unknown> | null>(null);
  const contestPath = pathTo('manageContest', { leagueCode, contestId: contest.id });
  const vocabulary = sportVocabulary(event.sport);
  const setup = contestSetupPart({
    byeCountsAsWin: managed.byeCountsAsWin,
    configuration: managed.configuration,
    fixedEntryLimit: managed.fixedEntryLimit,
    games: managed.games,
    rules: {
      limits: managed.rulesLimits,
      participant: vocabulary.participant,
      salaryCap: managed.salaryCap,
      tierCount: managed.tierCount,
      tieredRosterChoices: managed.sportEvents.at(0)?.tieredRosterChoices ?? [],
    },
    scoring: { contestFormat: contest.contestFormat, vocabulary },
  });
  const name = contestNamePart(contest.name, setup);
  const form = joinFormParts(name, setup);
  const typed = previewed === null ? null : form.read(previewed);
  return (
    <>
      <FormPage
        cancelTo={contestPath}
        check={{ label: displayString('page.contests.previewOpen'), opens: setPreviewed, refusal: refusalOf('PickPreviewRefusal', managed.previewRefusal) }}
        facts={[
          { kind: 'text', text: formatContestTypeName(contest.contestType) },
          { kind: 'text', text: eventNameLabel(event) },
          { kind: 'labelledDate', label: displayString('page.contests.manageStarts'), value: event.startDate },
        ]}
        fields={(field) => [
          field.section({ title: displayString('page.contests.editName') }, name.fields(field)),
          field.section({ title: displayString('page.contests.editRules') }, setup.fields(field)),
        ]}
        help={displayString('page.contests.editEventHelp')}
        refusal={changeRefusal}
        request={(checked) => {
          const { configuration, name: called } = form.said(checked);
          return { path: { id: contest.leagueId, contestId: contest.id }, body: { ...configuration, name: called } };
        }}
        schema={z.object(form.shape)}
        testId="edit-contest"
        then={() => void navigate(contestPath)}
        title={displayString('page.contests.editTitle')}
        values={form.values}
        write={saveContestSetupWrite}
      />
      {typed === null ? null : (
        <PickPreviewDialog
          configuration={typed.rules}
          contestName={typed.name}
          event={event}
          leagueId={contest.leagueId}
          onClose={() => setPreviewed(null)}
          open
          scoring={typed.scoring}
          tiebreaker={managed.tiebreaker}
        />
      )}
    </>
  );
}
