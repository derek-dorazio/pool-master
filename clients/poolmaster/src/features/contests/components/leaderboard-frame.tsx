import type { ReactNode } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestFormat, ContestStatus } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import { Chip, DetailsPeek, EnumBadge, PeekCard, WinnersBanner, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { ContestPageFrame } from '../contest-header';
import type { ScheduledEvent } from '../schedule-changes';
import { contestSchedule } from '../use-contest-schedule';

/** A board's entries as its winners banner reads them. */
export interface FinalStandings {
  /** Every entry on the board, as the API sent them. */
  entries: readonly ContestEntryStandingSummaryDto[];
  /** How many entries the board ranks, as the API counts them. */
  entryCount: number;
  /** An entry's total as the banner words it. */
  scoreOf: (totalText: string) => string;
}

function FinalWinners({ entries, entryCount, myFinishes, scoreOf }: FinalStandings & Pick<ContestDetailDto, 'myFinishes'>) {
  return (
    <WinnersBanner
      kind="contest"
      rows={entries.map(({ id, name, podiumPlace, totalText }) => ({
        id,
        name,
        podiumPlace,
        score: { kind: 'text', text: totalText === null ? '' : scoreOf(totalText) },
      }))}
      testId="contest-winners"
      yourFinish={{ rows: myFinishes.map((position) => ({ position })), entryCount }}
    />
  );
}

/**
 * A contest's page once it is live or final (#1739): the contest's frame, the board's own notes
 * under the title, and the board underneath. Once the contest is final its settled note sits in an
 * (i) beside the Final chip, and a board that ranks entries (`standings`) opens on the winners
 * banner (#1768). `Leaderboard` draws it around every ranked board; the squares page draws it
 * around its grid.
 */
export function LeaderboardFrame({
  children,
  contest,
  isUnscored = false,
  notes,
  rules,
  scheduledEvents,
  settledNote = displayString('page.contests.lbSettledNote'),
  standings,
}: {
  /** The board. */
  children: ReactNode;
  contest: ContestDetailDto;
  /** Whether nothing has been scored yet: the board lists every entry level at 0. */
  isUnscored?: boolean;
  /** The board's own lines under the title, such as how many entries are still in. */
  notes?: ReactNode;
  /** What the contest is played by, in one line of words under the title; none until the board says. */
  rules?: string | null;
  /** The contest's events as the board answers them, for the cancelled notice; the contest's own where the board lists none. */
  scheduledEvents?: readonly ScheduledEvent[];
  /** The settled words, unless the board has words of its own; null where a note of its own stands instead. */
  settledNote?: string | null;
  /** The board's entries, for the winners banner; none for squares, which has a winner per quarter, or where nobody was scored. */
  standings?: FinalStandings;
}) {
  const displayPreferences = useDisplayPreferences();
  const isFinal = contest.status === ContestStatus.COMPLETED;
  // #1768 — live before the first score, the board says when scoring starts rather than look broken.
  const firstStart = contest.status === ContestStatus.ACTIVE && isUnscored ? contestSchedule(contest)?.startsAt : undefined;
  const firstStartChip = firstStart ? (
    <Chip data-testid="contest-leaderboard-first-start" tone="info">
      {contest.contestFormat === ContestFormat.PREDICTION
        ? displayString('page.contests.lbFirstGame', { when: formatDateTimeDisplay(firstStart, displayPreferences) })
        : displayString('page.contests.lbScoringStarts', { when: formatDateTimeDisplay(firstStart, displayPreferences) })}
    </Chip>
  ) : null;
  return (
    <ContestPageFrame
      contest={contest}
      header={{
        description: firstStartChip || notes ? <>{firstStartChip}{notes}</> : undefined,
        facts: rules ? [{ kind: 'text', text: rules }] : undefined,
        status: isFinal && settledNote ? (
          <span className="inline-flex items-center gap-1">
            <EnumBadge enum="ContestStatus" value={contest.status} />
            <DetailsPeek label={displayString('page.contests.lbAboutFinal')} testId="contest-leaderboard-settled-note">
              <PeekCard subtitle={settledNote} facts={[]} testId="contest-leaderboard-settled-note-card" title={displayString('page.contests.lbFinalResult')} />
            </DetailsPeek>
          </span>
        ) : undefined,
      }}
      scheduledEvents={scheduledEvents}
      testId="contest-leaderboard"
    >
      {isFinal && standings ? <FinalWinners {...standings} myFinishes={contest.myFinishes} /> : null}
      {children}
    </ContestPageFrame>
  );
}
