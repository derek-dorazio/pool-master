import { ContestResultCount } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestResultSummaryDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { EnumBadge, formatCupPoints, formatPlace, SectionEmpty, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { ContestRow } from '@/features/contests/contest-row';
import { describeContestResult } from './championship-view';

/**
 * A championship year's final contests (#837), newest first: its sports league and date, who won
 * and how many entries, and whether it counted. A row that carries a squad's finish shows it:
 * place and points, or the place alone (`withPoints` false). Every contest here is final, so a row opens it where a final
 * contest opens (#1389): its leaderboard. `focusContestId` tints and scrolls to the contest the
 * viewer came from (#1392). It is a section card's body.
 */
export function ChampionshipContestList({
  contests,
  emptyBody,
  focusContestId = null,
  isInChampionship = true,
  leagueCode,
  testIdPrefix = 'championship-contest',
  withPoints = true,
}: {
  contests: ContestResultSummaryDto[];
  emptyBody: string;
  /** The contest the viewer came from, from the page's `?focus=`. */
  focusContestId?: string | null;
  /** False where the league has no championship (#4122): no row says whether it counted, or its championship points. */
  isInChampionship?: boolean;
  leagueCode: string;
  testIdPrefix?: string;
  /** A row's finish shows its points beside its place (the Championship page), or the place alone (the Past tab, #1570). */
  withPoints?: boolean;
}) {
  const { locale } = useDisplayPreferences();
  if (!contests.length) {
    return <SectionEmpty testId={`${testIdPrefix}s-empty`}>{emptyBody}</SectionEmpty>;
  }

  return (
    <SectionRows testId={`${testIdPrefix}s`}>
      {contests.map((contest) => {
        const state = describeContestResult(contest, locale);
        const badge = isInChampionship || contest.count === ContestResultCount.NO_RESULT ? state.badge : null;
        return (
          <ContestRow
            completedAt={contest.completedAt}
            details={contest.sportLeagueName}
            isHighlighted={contest.contestId !== null && contest.contestId === focusContestId}
            key={contest.id}
            name={contest.name}
            note={state.note}
            startsAt={null}
            status={badge ? <EnumBadge enum="ContestResultCount" value={badge} /> : null}
            testId={`${testIdPrefix}-${contest.id}`}
            to={contest.contestId === null ? null : buildLeagueContestPath(leagueCode, contest.contestId)}
            trailing={contest.squadFinish ? describeSquadFinish(contest.squadFinish, withPoints && isInChampionship, locale) : null}
          />
        );
      })}
    </SectionRows>
  );
}

function describeSquadFinish(finish: NonNullable<ContestResultSummaryDto['squadFinish']>, withPoints: boolean, locale: string): string {
  if (!withPoints) {
    return formatPlace({ position: finish.place, tied: finish.tied });
  }
  return displayString('page.championships.contestFinishPoints', { place: finish.displayPlace, points: formatCupPoints(finish.points, locale) });
}
