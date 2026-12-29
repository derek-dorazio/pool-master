import type { ReactNode } from 'react';
import { ContestFormat, ContestStatus, ContestType } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, ContestEntryDetailDto } from '@/lib/api';
import { Notice, SectionCard } from '@/features/shared/ui';
import { errorCodeMessage } from '@/lib/errors';
import type { ContestCoveredSlot } from './contest-events';
import { ContestPageFrame } from './contest-header';
import { contestRosterParticipantNoun } from './contest-sport';
import { EntryLineupPicks } from './entry-lineup-picks';
import { EntryResultStandingSection } from './entry-result-standing-section';
import { MineMarker } from './mine-marker';
import { useContestLeagueCode } from './use-contest-league';

/**
 * Whether the slot's picks are read as its leaderboard has them: once it is revealed. Before that
 * no standing is answered for a lineup or a bracket, but a contest picked slot by slot answers its
 * viewer their own week at any time once it is live.
 */
function isReadFromStanding(contest: ContestDetailDto, slot: ContestCoveredSlot, isMine: boolean): boolean {
  if (slot.isRevealed) return true;
  const isPickedByWeek = contest.contestType === ContestType.PICK_EM || contest.contestType === ContestType.SURVIVOR;
  return isMine && isPickedByWeek && contest.status === ContestStatus.ACTIVE;
}

/**
 * An entry's page for a slot whose picks its viewer can no longer change (#4105), live and
 * settled, whatever the contest type: whose entry it is, then where it stands and its picks in
 * that slot, from the one read that opens any leaderboard row. Until the slot's picks are
 * revealed, another member's shows its name and team alone, with nothing read for it.
 */
export function EntryResultPage({ contest, entry, slot, switcher }: {
  contest: ContestDetailDto;
  entry: ContestEntryDetailDto;
  /** The slot shown; null only for a contest that covers none. */
  slot: ContestCoveredSlot | null;
  /** What turns the page to another of the contest's weeks or events. */
  switcher: ReactNode;
}) {
  const isMine = contest.myEntryIds.includes(entry.id);
  // The picks the entry's own read holds in the slot's event: a lineup's, dealt or picked.
  const savedPicks = entry.participants.filter((pick) => pick.sportEventId === slot?.sportEventId);
  // The API gives a slot no lock until its game times are set (`closesAt` null): with nothing picked, it has yet to open.
  const isYetToOpen = isMine && slot?.closesAt === null && savedPicks.length === 0;
  const standingSlot = slot !== null && !isYetToOpen && isReadFromStanding(contest, slot, isMine) ? slot : null;
  // Until the reveal the viewer's own lineup is the picks their entry read holds.
  const showsSavedLineup = slot !== null && !isYetToOpen && standingSlot === null && isMine && contest.contestFormat === ContestFormat.ROSTER;
  const leagueCode = useContestLeagueCode();
  return (
    <ContestPageFrame
      contest={contest}
      entryName={entry.name}
      headerTestId="entry-result-header"
      leagueCode={leagueCode}
      summary={<span data-testid="entry-result-team">{entry.squad.name}</span>}
      testId="entry-result-page"
      title={entry.name}
      titleAside={isMine ? <MineMarker /> : undefined}
    >
      {switcher}
      {isYetToOpen ? <Notice data-testid="entry-result-not-open">{displayString('word.opensOnceGameTimeSet')}</Notice> : null}
      {standingSlot === null && !showsSavedLineup && !isYetToOpen ? (
        <Notice data-testid="entry-result-hidden">
          {isMine ? errorCodeMessage('CONTEST_LEADERBOARD_PICKS_HIDDEN') : displayString('page.contests.rosterPicksHidden')}
        </Notice>
      ) : null}
      {showsSavedLineup ? (
        <SectionCard headingLevel={3} testId="entry-result-picks" title={displayString('page.contests.pickEmPicks')}>
          <EntryLineupPicks
            entryId={entry.id}
            lineupValue={entry.lineupValue}
            noun={contestRosterParticipantNoun(contest)}
            picks={savedPicks}
          />
        </SectionCard>
      ) : null}
      {standingSlot ? <EntryResultStandingSection contest={contest} entry={entry} isMine={isMine} slot={standingSlot} /> : null}
    </ContestPageFrame>
  );
}
