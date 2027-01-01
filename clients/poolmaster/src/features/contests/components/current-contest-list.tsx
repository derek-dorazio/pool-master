import type { ReactNode } from 'react';
import { assertNever, ContestStatus } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ContestSummaryDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import {
  DateDisplay,
  LinkButton,
  SectionEmpty,
  SectionRow,
  SectionRows,
  formatNumber,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { describeContestNextStep, type ContestNextStep } from '../my-contest-entry';
import { myContestEntriesOf, type MyContestEntries } from '../use-contest-entries';
import { firstEntryAction } from './start-entry-action';
import { StartEntryButton } from './start-entry-button';

/**
 * League Home's More contests (#1763): current contests, entered or not, one row shape for every
 * state, in the order given (Open, Live, then Set up for commissioners). Each row is the contest's
 * name, a muted status line, and the viewer's next step as a button: Make your picks, Edit picks
 * and Add entry. A tap anywhere else on the row opens the contest page. Drawn as a
 * section card's body; `focusContestId` tints and scrolls to the contest the viewer came from.
 */
export function CurrentContestList({
  contests,
  emptyBody,
  focusContestId = null,
  hasTeam,
  leagueCode,
  myEntries,
  testIdPrefix,
}: {
  /** The contests in the order they show, as `splitHomeContests` lists them. */
  contests: readonly ContestSummaryDto[];
  emptyBody: string;
  focusContestId?: string | null;
  hasTeam: boolean;
  leagueCode: string;
  myEntries: Pick<MyContestEntries, 'entries' | 'state'>;
  testIdPrefix: string;
}) {
  if (!contests.length) {
    return <SectionEmpty testId={`${testIdPrefix}-empty`}>{emptyBody}</SectionEmpty>;
  }

  return (
    <SectionRows testId={`${testIdPrefix}-list`}>
      {contests.map((contest) => {
        const testId = `${testIdPrefix}-${contest.id}`;
        const mine = myContestEntriesOf(myEntries.entries, contest.id);
        const step = describeContestNextStep({
          contest,
          entriesState: myEntries.state,
          hasTeam,
          leagueCode,
          mine,
        });
        return (
          <SectionRow
            actions={renderActions(step, contest, leagueCode, testId)}
            facts={<ContestStatusLine contest={contest} myEntryCount={mine.length} testId={`${testId}-status`} />}
            isHighlighted={contest.id === focusContestId}
            key={contest.id}
            name={contest.name}
            note={step.kind === 'note' ? step.note : undefined}
            testId={testId}
            to={buildLeagueContestPath(leagueCode, contest.id)}
          />
        );
      })}
    </SectionRows>
  );
}

/** The row's buttons for its next step, or nothing when the row itself is the way in. */
function renderActions(step: ContestNextStep, contest: ContestSummaryDto, leagueCode: string, testId: string) {
  switch (step.kind) {
    case 'start':
      return <StartEntryButton action={firstEntryAction(contest.membersPick)} contest={contest} label={contest.membersPick ? displayString('page.contests.currentMakePicks') : displayString('page.contests.currentJoinTheDraw')} leagueCode={leagueCode} size="sm" testId={`${testId}-make-picks`} />;
    case 'entered':
      return (
        <>
          {step.edit ? <LinkButton data-action="edit-picks" data-testid={`${testId}-edit-picks`} size="sm" to={step.edit.to}>{step.edit.label}</LinkButton> : null}
          {step.offersAddEntry ? (
            <StartEntryButton action="add-entry" contest={contest} label={displayString('page.contests.currentAddEntry')} leagueCode={leagueCode} size="sm" testId={`${testId}-add-entry`} variant="secondary" />
          ) : null}
        </>
      );
    case 'live':
      // A live contest picked week by week still asks for the week taking picks now (#2641).
      return step.picks ? <LinkButton data-action="week-picks" data-testid={`${testId}-week-picks`} size="sm" to={step.picks.to}>{step.picks.label}</LinkButton> : undefined;
    case 'none':
    case 'note':
      return undefined;
  }
}

/** The one date a contest's status line says beside its status; null where the status has none to say. */
function dateAtStatus({ entriesOpen, locksAt, startsAt, status }: ContestSummaryDto): { at: string | null; label: string } | null {
  switch (status) {
    case ContestStatus.DRAFT:
      return { at: startsAt, label: displayString('page.contests.currentStarts') };
    case ContestStatus.OPEN:
      // Whether entries are still taken is the API's answer: a contest closed and not yet live says no close.
      return entriesOpen ? { at: locksAt, label: displayString('page.contests.currentCloses') } : null;
    case ContestStatus.ACTIVE:
    case ContestStatus.COMPLETED:
      return null;
    default:
      return assertNever(status);
  }
}

/**
 * The muted line under a contest's name: its status, then what matters at that status. Open:
 * when it closes. Set up: when it starts. "Your 2 entries" when they have more than one. How many
 * have entered, and a live contest's places, are on the contest's own page (#3980, #4166).
 */
function ContestStatusLine({
  contest,
  myEntryCount,
  testId,
}: {
  contest: ContestSummaryDto;
  myEntryCount: number;
  testId: string;
}) {
  const { locale } = useDisplayPreferences();
  const parts: { key: string; node: ReactNode }[] = [{ key: 'status', node: enumLabel('ContestStatus', contest.status) }];
  const date = dateAtStatus(contest);
  if (date?.at) {
    parts.push({ key: 'date', node: <>{date.label} <DateDisplay timeStyle={null} tone="inherit" value={date.at} /></> });
  }
  if (myEntryCount > 1) {
    parts.push({ key: 'mine', node: displayString('page.contests.currentYourEntries', { n: formatNumber(myEntryCount, locale) }) });
  }

  return (
    <span className="flex flex-wrap items-center gap-x-1" data-testid={testId}>
      {parts.map(({ key, node }, index) => (
        <span className="inline-flex items-center gap-x-1" key={key}>
          {index > 0 ? <span aria-hidden="true">·</span> : null}
          {node}
        </span>
      ))}
    </span>
  );
}
