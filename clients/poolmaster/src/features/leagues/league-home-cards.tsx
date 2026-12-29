import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDto, ContestResultSummaryDto } from '@/lib/api';
import { CurrentContestList } from '@/features/contests/current-contest-list';
import type { MyContestEntries } from '@/features/contests/use-contest-entries';
import { SectionCard, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { buildLeagueContestPath } from './league-routing';
import { describeRecentlyFinal } from './recently-final';

/**
 * League Home's More contests (#1763): every current contest that is not a hero, entered or not,
 * each with the viewer's next step, in the shared row that shows every state, then the contests
 * gone final in the last few days with the viewer's finish. Titled Contests, with one italic
 * line, when there are no heroes and nothing else to list.
 */
export function MoreContestsCard({
  canExpand,
  contests,
  finals,
  focusContestId,
  hasHeroes,
  hasTeam,
  leagueCode,
  myEntries,
}: {
  canExpand: boolean;
  contests: readonly ContestDto[];
  /** Contests gone final in the last few days, newest first. */
  finals: readonly ContestResultSummaryDto[];
  focusContestId: string | null;
  hasHeroes: boolean;
  hasTeam: boolean;
  leagueCode: string;
  myEntries: MyContestEntries;
}) {
  const { locale } = useDisplayPreferences();
  return (
    <SectionCard testId="league-home-more-contests" title={hasHeroes ? displayString('page.leagues.homeCardsMoreContests') : displayString('page.leagues.homeCardsContests')}>
      {contests.length || !finals.length ? (
        <CurrentContestList
        canExpand={canExpand}
        contests={contests}
        emptyBody={displayString('page.leagues.homeCardsNoOpenOr')}
        focusContestId={focusContestId}
        hasTeam={hasTeam}
        leagueCode={leagueCode}
        myEntries={myEntries}
        testIdPrefix="league-home-contest"
        />
      ) : null}
      {finals.length ? (
        <SectionRows>
          {finals.map((contest) => (
            <SectionRow
              facts={describeRecentlyFinal(contest, locale)}
              isHighlighted={contest.contestId !== null && contest.contestId === focusContestId}
              key={contest.id}
              name={contest.name}
              testId={`league-home-final-${contest.id}`}
              to={contest.contestId === null ? undefined : buildLeagueContestPath(leagueCode, contest.contestId)}
            />
          ))}
        </SectionRows>
      ) : null}
    </SectionCard>
  );
}
