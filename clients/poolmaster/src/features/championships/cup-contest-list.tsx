import { displayString } from '@poolmaster/contract/display-strings';
import type { CupContestRowDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { SectionEmpty, SectionRows, StatusBadge } from '@/features/shared/ui';
import { ContestRow } from '@/features/contests/contest-row';
import { describeCupContest } from './cup-view';

/**
 * Every contest in a cup with its state and why: who won it, or why it doesn't count.
 * Each row opens where every contest list opens it (#1389). It is a section card's body.
 */
export function CupContestList({ contests, leagueCode }: { contests: CupContestRowDto[]; leagueCode: string }) {
  if (!contests.length) {
    return <SectionEmpty>{displayString('page.championships.cupContestNoContestsIn')}</SectionEmpty>;
  }

  return (
    <SectionRows testId="cup-contests">
      {contests.map((contest) => {
        const state = describeCupContest(contest);
        return (
          <ContestRow
            completedAt={contest.completedAt}
            key={contest.id}
            name={contest.name}
            note={state.note}
            startsAt={contest.firstEventStartsAt}
            status={<StatusBadge tone={state.tone}>{state.label}</StatusBadge>}
            testId={`cup-contest-${contest.id}`}
            to={contest.contestId === null ? null : buildLeagueContestPath(leagueCode, contest.contestId)}
          />
        );
      })}
    </SectionRows>
  );
}
