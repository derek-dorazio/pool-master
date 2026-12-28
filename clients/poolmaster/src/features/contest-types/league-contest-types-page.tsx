import { displayString, sportWord } from '@poolmaster/contract/display-strings';
import { useEffect, useMemo } from 'react';
import { useParams } from 'react-router';
import { useLeagueContextGuard } from '@/features/leagues/league-context-guard';
import {
  buildLeagueAdminContestCreateFromTemplatePath,
} from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { Heading, PageHeader, QueryState, SectionCard, Text } from '@/features/shared/ui';
import { getLogger } from '@/lib/logger';
import { contestTypeCount, useContestTypesCatalogQuery, type ContestCatalogSetup } from './contest-catalog';
import { ContestTypeTileCard } from './contest-type-tile';
import { EveryLeagueCard } from './every-league-card';
import { SportChipRow } from './sport-chip-row';
import { useSportLeagueChoice } from './sport-league-choice';
import { SportLeagueColumn } from './sport-league-column';

/** The contest types' anchor, which a league picked further down the page scrolls back to. */
const CONTEST_TYPES_ANCHOR = 'contest-types';

/** Back up to the contest types, from a league picked below them on a phone. */
function scrollToTypes() {
  document.getElementById(CONTEST_TYPES_ANCHOR)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/**
 * Contest types (#803, #3977): every contest the league could run all year, by sport and sport
 * league, as the contest types catalog sends it. Each setup links to Create contest on it in its
 * sport league, all year: the page does not hide a type whose events are further off, and Create
 * contest says when the next one is. The sport switch, a column of every sport and league on a
 * computer and chips on a phone as on How to Play (#1701), narrows it to one sport or league, and
 * the choice is kept in the link.
 */
export function LeagueContestTypesPage() {
  const logger = useMemo(() => getLogger().child({ feature: 'league-contest-types-page' }), []);
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { query: leagueQuery, league } = useLeagueContext(leagueCode);
  // Commissioner tools admits only commissioners and root admins, so every type links to Create;
  // whether the league takes a new contest is the API's (an inactive league refuses it, #2692).

  const catalogQuery = useContestTypesCatalogQuery();
  // The switch offers each sport's leagues (#1701), and counts the contest types the sport lists (#1716).
  const filterable = useMemo(() => (catalogQuery.data ?? []).map((sport) => ({
    ...sport,
    count: contestTypeCount(sport.leagues),
    leagues: sport.leagues.map(({ urlSegment, name }) => ({ urlSegment, name })),
    sections: sport.leagues,
  })), [catalogQuery.data]);
  const choice = useSportLeagueChoice(filterable);
  const shownSports = choice.sport
    ? [{ ...choice.sport, sections: choice.sport.sections.filter((section) => choice.league === null || choice.league.urlSegment === section.urlSegment) }]
    : filterable;

  const isError = catalogQuery.isError;
  useEffect(() => {
    if (isError) {
      logger.warn({ action: 'contestTypes.load.failed', data: { leagueCode } }, 'Contest types page failed to load the contest types');
    }
  }, [isError, leagueCode, logger]);

  const leagueContext = useLeagueContextGuard(leagueQuery, { loadingBody: displayString('page.contestTypes.contestTypesLoading') });
  if (leagueContext.state === 'blocked' || !league) {
    return leagueContext.element;
  }

  // Create opens on the section's sport league (#1716), whatever its events' dates (#3977).
  const createPathFor = (sportLeagueId: string) => (setup: ContestCatalogSetup) =>
    buildLeagueAdminContestCreateFromTemplatePath(league.leagueCode, setup.id, sportLeagueId);

  return (
    <section className="space-y-8" data-testid="league-contest-types-page">
      <PageHeader testId="contest-types-header" title={displayString('page.contestTypes.contestTypesContestTypes')} />

      <QueryState
        error={displayString('page.contestTypes.howToWeCouldnT')}
        loading={displayString('page.contestTypes.contestTypesLoadingContestTypes')}
        query={catalogQuery}
        size="tile"
        testId="contest-types-catalog"
      >
        {() => (
        <div className="md:grid md:grid-cols-[200px_minmax(0,1fr)] md:items-start md:gap-6">
          <SportLeagueColumn choice={choice} className="sticky top-4 max-md:hidden" sports={filterable} testId="contest-types-leagues-column" />
          <div className="min-w-0 space-y-6">
            <Text as="p" data-testid="contest-types-full-set" variant="meta">{displayString('page.contestTypes.contestTypesFullSet')}</Text>
            <SportChipRow choice={choice} className="md:hidden" sports={filterable} testId="contest-types-sport-chips" />
            <div className="scroll-mt-4 space-y-10" id={CONTEST_TYPES_ANCHOR}>
              {shownSports.map((sport) => (
                <SectionCard bare help={sportWord(sport.sport, 'blurb')} key={sport.sport} testId={`contest-types-sport-${sport.sport}`} title={sport.name}>
                  {sport.sections.map((section) => (
                    <div className="space-y-3" key={section.sportLeagueId}>
                      <Heading level={4} variant="eyebrow">{section.name}</Heading>
                      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                        {section.tiles.map((tile) => (
                          <ContestTypeTileCard createPathFor={createPathFor(section.sportLeagueId)} key={tile.contestType} testId={`contest-type-${section.urlSegment}`} tile={tile} />
                        ))}
                      </div>
                    </div>
                  ))}
                </SectionCard>
              ))}
            </div>
            <EveryLeagueCard className="md:hidden" onPick={scrollToTypes} sports={filterable} testId="contest-types-every-league" />
          </div>
        </div>
        )}
      </QueryState>
    </section>
  );
}
