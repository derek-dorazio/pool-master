import type { ReactNode } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestFormat, ContestStatus, PodiumPlace } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import { Chip, DetailsPeek, EnumBadge, PeekCard, WinnersBanner, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { ContestPageFrame } from '../contest-header';
import type { ScheduledEvent } from '../schedule-changes';
import { contestSchedule } from '../use-contest-schedule';

/** Reads a board's finishing place as the podium place, until the board's rows state it (#4386). */
const PODIUM_PLACES: Readonly<Record<number, PodiumPlace>> = { 1: PodiumPlace.FIRST, 2: PodiumPlace.SECOND, 3: PodiumPlace.THIRD };

/** A board's entries as its winners banner reads them. */
export interface FinalStandings {
  /** Every entry on the board, as the API sent them. */
  entries: readonly ContestEntryStandingSummaryDto[];
  isMine: (entry: ContestEntryStandingSummaryDto) => boolean;
  /** An entry's total as the banner words it. */
  scoreOf: (totalText: string) => string;
}

function FinalWinners({ entries, isMine, scoreOf }: FinalStandings) {
  return (
    <WinnersBanner
      kind="contest"
      rows={entries.map(({ id, name, position, totalText }) => ({
        id,
        name,
        podiumPlace: position === null ? null : PODIUM_PLACES[position] ?? null,
        score: { kind: 'text', text: totalText === null ? '' : scoreOf(totalText) },
      }))}
      testId="contest-winners"
      yourFinish={{ rows: entries.filter(isMine).map(({ position }) => ({ position })), entryCount: entries.length }}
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
  leagueCode,
  notes,
  scheduledEvents,
  settledNote = displayString('page.contests.lbSettledNote'),
  standings,
  summary,
}: {
  /** The board. */
  children: ReactNode;
  contest: ContestDetailDto;
  /** Whether nothing has been scored yet: the board lists every entry level at 0. */
  isUnscored?: boolean;
  leagueCode: string;
  /** The board's own lines under the title, such as how many entries are still in. */
  notes?: ReactNode;
  /** The contest's events as the board answers them, for the cancelled notice; the contest's own where the board lists none. */
  scheduledEvents?: readonly ScheduledEvent[];
  /** The settled words, unless the board has words of its own; null where a note of its own stands instead. */
  settledNote?: string | null;
  /** The board's entries, for the winners banner; none for squares, which has a winner per quarter, or where nobody was scored. */
  standings?: FinalStandings;
  /** The contest's rules in one line, under its name. */
  summary?: ReactNode;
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
      headerTestId="contest-leaderboard-header"
      leagueCode={leagueCode}
      notes={firstStartChip || notes ? <>{firstStartChip}{notes}</> : undefined}
      scheduledEvents={scheduledEvents}
      status={isFinal && settledNote ? (
        <span className="inline-flex items-center gap-1">
          <EnumBadge enum="ContestStatus" value={contest.status} />
          <DetailsPeek label={displayString('page.contests.lbAboutFinal')} testId="contest-leaderboard-settled-note">
            <PeekCard subtitle={settledNote} facts={[]} testId="contest-leaderboard-settled-note-card" title={displayString('page.contests.lbFinalResult')} />
          </DetailsPeek>
        </span>
      ) : undefined}
      summary={summary}
      testId="contest-leaderboard"
    >
      {isFinal && standings ? <FinalWinners {...standings} /> : null}
      {children}
    </ContestPageFrame>
  );
}
