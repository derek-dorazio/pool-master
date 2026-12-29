import type { ReactNode } from 'react';
import { ContestStatus } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ContestEntryPlaceDto, ContestSummaryDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import {
  DateDisplay,
  LinkButton,
  SectionEmpty,
  SectionRow,
  SectionRows,
  formatNumber,
  formatPlace,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { describeContestNextStep, type ContestNextStep } from './my-contest-entry';
import { firstEntryAction } from './start-entry-action';
import { StartEntryButton } from './start-entry-button';
import { myContestEntriesOf, type MyContestEntries } from './use-contest-entries';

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
            facts={<ContestStatusLine contest={contest} myEntryCount={mine.length} step={step} testId={`${testId}-status`} />}
            isHighlighted={contest.id === focusContestId}
            key={contest.id}
            name={contest.name}
            note={step.kind === 'note' ? <span data-testid={`${testId}-note`}>{step.note}</span> : undefined}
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
          <LinkButton data-action="edit-picks" data-testid={`${testId}-edit-picks`} size="sm" to={step.edit.to}>{step.edit.label}</LinkButton>
          {step.canAddEntry ? (
            <StartEntryButton action="add-entry" contest={contest} label={displayString('page.contests.currentAddEntry')} leagueCode={leagueCode} size="sm" testId={`${testId}-add-entry`} variant="secondary" />
          ) : null}
        </>
      );
    case 'standing':
      // A live contest picked week by week still asks for the week taking picks now (#2641).
      return step.picks ? <LinkButton data-action="week-picks" data-testid={`${testId}-week-picks`} size="sm" to={step.picks.to}>{step.picks.label}</LinkButton> : undefined;
    case 'none':
    case 'note':
      return undefined;
  }
}

/**
 * The muted line under a contest's name: its status, then what matters at that status. Open:
 * when it closes. Live: the viewer's place when they are in it. Set up: when it starts. "Your 2
 * entries" when they have more than one. How many have entered is on the contest's own page,
 * which lists them (#3980).
 */
function ContestStatusLine({
  contest,
  myEntryCount,
  step,
  testId,
}: {
  contest: ContestSummaryDto;
  myEntryCount: number;
  step: ContestNextStep;
  testId: string;
}) {
  const { locale } = useDisplayPreferences();
  const parts: { key: string; node: ReactNode }[] = [{ key: 'status', node: enumLabel('ContestStatus', contest.status) }];
  if (contest.status === ContestStatus.OPEN) {
    if (contest.locksAt && step.kind !== 'none') {
      parts.push({ key: 'closes', node: <>{displayString('page.contests.currentCloses')} <DateDisplay timeStyle={null} tone="inherit" value={contest.locksAt} /></> });
    }
  } else if (contest.status === ContestStatus.ACTIVE) {
    if (step.kind === 'standing' && step.place) {
      parts.push({ key: 'place', node: describePlace(step.place) });
    }
  } else if (contest.startsAt) {
    parts.push({ key: 'starts', node: <>{displayString('page.contests.currentStarts')} <DateDisplay timeStyle={null} tone="inherit" value={contest.startsAt} /></> });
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

/** "you're 3rd": the place of the viewer's best entry, as the contest's leaderboard stands. */
function describePlace(place: ContestEntryPlaceDto): string {
  return displayString('page.contests.currentPlace', { place: formatPlace(place) });
}
