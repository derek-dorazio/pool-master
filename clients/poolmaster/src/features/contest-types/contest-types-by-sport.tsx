import { displayString, sportWord } from '@poolmaster/contract/display-strings';
import { buildLeagueAdminContestCreateFromTemplatePath } from '@/features/leagues/league-routing';
import { Grid, Heading, SectionCard, Stack, Text } from '@/features/shared/ui';
import { SportLeagueChooser, useSportLeagueChoice } from '@/features/sport-leagues/components';
import type { ContestTypesCatalog } from './contest-catalog';
import { ContestTypeTileCard } from './contest-type-tile';

/**
 * Contest types' list beside every sport and league: one section per sport and one group per league,
 * or only the chosen sport's or league's. The choice is kept in the link.
 */
export function ContestTypesBySport({ leagueCode, sports }: { leagueCode: string; sports: ContestTypesCatalog }) {
  const choice = useSportLeagueChoice(sports);
  const shownSports = choice.sport ? [choice.sport] : sports;

  return (
    <SportLeagueChooser
      choice={choice}
      lead={<Text as="p" data-testid="contest-types-full-set" variant="meta">{displayString('page.contestTypes.contestTypesFullSet')}</Text>}
      sports={sports}
      testId="contest-types-leagues"
    >
      <Stack gap="section">
        {shownSports.map((sport) => (
          <SectionCard bare help={sportWord(sport.sport, 'blurb')} key={sport.sport} testId={`contest-types-sport-${sport.sport}`} title={sport.name}>
            {(choice.league ? [choice.league] : sport.leagues).map((league) => (
              <Stack gap="tight" key={league.sportLeagueId}>
                <Heading level={3} variant="eyebrow">{league.name}</Heading>
                <Grid columns={3}>
                  {league.tiles.map((tile) => (
                    <ContestTypeTileCard
                      // Create opens on the group's sport league (#1716), whatever its events' dates (#3977).
                      createPathFor={(setup) => buildLeagueAdminContestCreateFromTemplatePath(leagueCode, setup.id, league.sportLeagueId)}
                      key={tile.contestType}
                      testId={`contest-type-${league.urlSegment}`}
                      tile={tile}
                    />
                  ))}
                </Grid>
              </Stack>
            ))}
          </SectionCard>
        ))}
      </Stack>
    </SportLeagueChooser>
  );
}
