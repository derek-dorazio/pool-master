import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDto, ContestResultSummaryDto } from '@/lib/api';
import { CurrentContestList } from '@/features/contests/current-contest-list';
import type { MyContestEntries } from '@/features/contests/use-contest-entries';
import { SectionCard, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { cupsOnShow, describeCupCrowning, describeCupStanding } from '@/features/championships/cup-view';
import { CrownedCupBanners } from '@/features/championships/crowned-cup-banners';
import { useSeasonCupsQuery } from '@/features/championships/use-cups-query';
import { buildLeagueContestPath, buildLeaguePointsRacePath, buildLeagueTrophyCasePath } from './league-routing';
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

const HOME_CUPS = 3;

/**
 * The year's sports league cups (#841): who leads each and where the viewer stands, linking to its
 * Points race. Shown once a cup is on show in the Trophy case, which has them all.
 */
export function CupsCard({
  leagueCode,
  leagueId,
  mySquadId,
  year,
}: {
  leagueCode: string;
  leagueId: string;
  mySquadId: string | null;
  year: number;
}) {
  const cupsQuery = useSeasonCupsQuery(leagueId, year);
  const displayPreferences = useDisplayPreferences();
  const cups = cupsOnShow(cupsQuery.data ?? []);
  if (!cups.length) {
    return null;
  }

  return (
    <SectionCard
      footer={{ label: displayString('page.leagues.homeCardsTrophyCase'), testId: 'league-home-trophy-case', to: buildLeagueTrophyCasePath(leagueCode, year) }}
      testId="league-home-cups"
      title={displayString('page.leagues.homeCardsYearCups', { year: String(year) })}
    >
      <CrownedCupBanners cups={cups} />
      <SectionRows>
        {cups.slice(0, HOME_CUPS).map((cup) => {
          const crowning = describeCupCrowning(cup, displayPreferences);
          const standing = describeCupStanding(cup, { squadId: mySquadId, isViewer: true });
          return (
            <SectionRow
              facts={crowning ? `${standing} · ${crowning}` : standing}
              key={cup.id}
              name={cup.name}
              testId={`league-home-cup-${cup.id}`}
              to={buildLeaguePointsRacePath(leagueCode, year, cup.id)}
            />
          );
        })}
      </SectionRows>
    </SectionCard>
  );
}
