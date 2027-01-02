import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { describeCountsToward } from '@/features/championships/championship-year';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { HelpTip, Page, refusalOf, useChosenCard, type StatedRefusal } from '@/features/shared/ui';
import type { CreateContestSetUpResponse, LeagueDto } from '@/lib/api';
import { createContestSetUpQueryOptions } from '../use-contest-offerings-query';
import { CreateContestFormatSection } from './create-contest-format-section';
import { CreateContestRulesSection } from './create-contest-rules-section';
import { FORMAT_PARAM, PRESET_PARAM, STARTING_SLOT_PARAM, formatCards, presetCards, presetOpensOn, startValues } from './set-up-choices';

/**
 * Commissioner tools › Contests › Create contest › an event's Set up (#3960): the page event
 * emails, event pages and the event list open, at `contests/new/:sportEventId`. The format, the
 * preset it starts from and where it starts are kept in the address, so a link opens on them, and
 * they decide the one form below: the rules, then the name. Create lands on the new contest's
 * page, where it can still change until it is opened. What can be set up, in what order, and why
 * not, is the API's (`getCreateContestSetUp`).
 */
export function CreateContestPage() {
  const { leagueCode = '', sportEventId = '' } = useParams<{ leagueCode: string; sportEventId: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { changeRefusal, league } = useLeagueContext(leagueCode);
  if (!league) return null;
  return (
    <Page
      failed={displayString('page.contests.createSetupLoadFailed')}
      header={({ event }) => ({
        breadcrumbs: [
          { href: pathTo('manageContests', { leagueCode }), label: displayString('page.contests.contestsTitle') },
          { href: pathTo('createContest', { leagueCode }), label: displayString('page.contests.createSubmit') },
          { label: eventNameLabel(event) },
        ],
        facts: [
          { kind: 'labelledDate', label: displayString('page.contests.manageStarts'), value: event.startDate },
          ...(event.hasStarted ? [{ kind: 'text' as const, text: underWayLabel(event.nextSlotName) }] : []),
          { kind: 'text', text: describeCountsToward(event.championshipYear) },
        ],
        title: eventNameLabel(event),
        titleAside: <HelpTip label={displayString('page.shared.formHowThisForm')} testId="create-contest-help">{displayString('page.contests.createHiddenHelp')}</HelpTip>,
      })}
      loading={displayString('page.contests.createLoadingEvents')}
      reads={createContestSetUpQueryOptions(league.id, sportEventId)}
      testId="create-contest-page"
      wayBack={{ back: { label: displayString('page.contests.createSubmit'), to: pathTo('createContest', { leagueCode }) } }}
    >
      {(setUp) => <SetUp changeRefusal={refusalOf('LeagueChangeRefusal', changeRefusal)} league={league} setUp={setUp} />}
    </Page>
  );
}

/** The cards, and the form the chosen ones decide. */
function SetUp({ changeRefusal, league, setUp }: { changeRefusal: StatedRefusal | null; league: LeagueDto; setUp: CreateContestSetUpResponse }) {
  const { contestTypes, event } = setUp;
  const [searchParams] = useSearchParams();
  const format = useChosenCard(FORMAT_PARAM, formatCards(setUp, league.leagueCode), 'nothing');
  const type = contestTypes.find(({ contestType }) => contestType === format);
  const presets = type?.presets ?? [];
  const presetId = useChosenCard(PRESET_PARAM, presetCards(presets), presetOpensOn(presets));
  const preset = presets.find(({ templateId }) => templateId === presetId);
  const starts = preset?.starts ?? [];
  const startingSlotId = useChosenCard(STARTING_SLOT_PARAM, startValues(starts));
  const start = starts.find((each) => each.startingSlotId === startingSlotId);

  // A link from an email or a contest types page names the preset alone: its format is the API's.
  const named = searchParams.get(FORMAT_PARAM) === null ? contestTypes.find((each) => each.presets.some(({ templateId }) => templateId === searchParams.get(PRESET_PARAM))) : undefined;
  if (named !== undefined) {
    return <Navigate replace to={{ search: new URLSearchParams([...searchParams, [FORMAT_PARAM, named.contestType]]).toString() }} />;
  }
  return (
    <>
      <CreateContestFormatSection leagueCode={league.leagueCode} leagueId={league.id} setUp={setUp} starts={starts} type={type} />
      {type === undefined || preset === undefined || start === undefined ? null : (
        // Another format, preset or start is another form: it starts again from that preset's rules.
        <CreateContestRulesSection
          changeRefusal={changeRefusal}
          key={`${type.contestType}:${preset.templateId}:${start.startingSlotId}`}
          league={league}
          sportEventId={event.sportEventId}
          start={start}
          templateId={preset.templateId}
          type={type}
        />
      )}
    </>
  );
}

/** An event under way, and its next slot still to start when the API names one: "Under way · Super Bowl next". */
function underWayLabel(nextSlotName: string | null) {
  return nextSlotName === null ? displayString('word.underWay') : displayString('word.underWayNext', { slot: nextSlotName });
}
