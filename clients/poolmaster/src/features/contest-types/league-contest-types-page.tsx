import { displayString } from '@poolmaster/contract/display-strings';
import { useParams } from 'react-router';
import { Page, QueryState } from '@/features/shared/ui';
import { useContestTypesCatalogQuery } from './contest-catalog';
import { ContestTypesBySport } from './contest-types-by-sport';

/**
 * Contest types (#803, #3977): every contest the league could run all year, by sport and sport
 * league, as the contest types catalog sends it. The page does not hide a type whose events are
 * further off: Create contest says when the next one is. Only commissioners and root admins reach
 * it, and whether the league takes a new contest is the API's (an inactive league refuses it, #2692).
 */
export function LeagueContestTypesPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const catalogQuery = useContestTypesCatalogQuery();

  return (
    <Page header={{ title: displayString('page.contestTypes.contestTypesContestTypes') }} testId="league-contest-types-page">
      <QueryState
        error={displayString('page.contestTypes.howToWeCouldnT')}
        loading={displayString('page.contestTypes.contestTypesLoadingContestTypes')}
        query={catalogQuery}
        size="tile"
        testId="contest-types-catalog"
      >
        {(sports) => <ContestTypesBySport leagueCode={leagueCode} sports={sports} />}
      </QueryState>
    </Page>
  );
}
