import { displayString } from '@poolmaster/contract/display-strings';
import type { CupContestRowDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { useDisplayPreferences, SectionEmpty, SectionRows, EnumBadge } from '@/features/shared/ui';
import { ContestRow } from '@/features/contests/contest-row';
import { cupContestNote } from './cup-view';

/**
 * Every contest in a cup with its state and why: who won it, or why it doesn't count.
 * Each row opens where every contest list opens it (#1389). It is a section card's body.
 */
export function CupContestList({ contests, leagueCode }: { contests: CupContestRowDto[]; leagueCode: string }) {
  const { locale } = useDisplayPreferences();
  if (!contests.length) {
    return <SectionEmpty>{displayString('page.championships.cupContestNoContestsIn')}</SectionEmpty>;
  }

  return (
    <SectionRows testId="cup-contests">
      {contests.map((contest) => (
        <ContestRow
          completedAt={contest.completedAt}
          key={contest.id}
          name={contest.name}
          note={cupContestNote(contest, locale)}
          startsAt={contest.firstEventStartsAt}
          status={<EnumBadge enum="CupContestCount" value={contest.count} testId={`cup-contest-${contest.id}-status`} />}
          testId={`cup-contest-${contest.id}`}
          to={contest.contestId === null ? null : buildLeagueContestPath(leagueCode, contest.contestId)}
        />
      ))}
    </SectionRows>
  );
}
