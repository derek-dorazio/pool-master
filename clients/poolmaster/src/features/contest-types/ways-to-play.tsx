import { displayString, sportWord } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { ComingUpRow } from '@/features/event-pages/coming-up-row';
import { useLeaguesQuery } from '@/features/leagues/use-leagues-query';
import { formatNumber, Grid, SectionCard, useDisplayPreferences } from '@/features/shared/ui';
import { SportLeagueChooser, sportLeagueChoiceObject, useSportLeagueChoice } from '@/features/sport-leagues/components';
import type { HowToPlayCatalog } from './contest-catalog';
import { HowItWorksStrip } from './components';
import { WayToPlayTile } from './way-to-play-tile';

/**
 * How to Play's ways to play beside every sport and league: all of them as the API lists them, or a
 * chosen sport's or league's own. One opens at a time, and a contest page's "How to play this
 * contest" link opens the one its `?format=` names (#1392).
 */
export function WaysToPlay({ catalog }: { catalog: HowToPlayCatalog }) {
  const { locale } = useDisplayPreferences();
  const { isAuthenticated } = useAuth();
  const [searchParams] = useSearchParams();
  const choice = useSportLeagueChoice(catalog.sports);
  const [openType, setOpenType] = useState(searchParams.get('format'));
  // The active leagues the viewer runs, as the API answers them (#3169): Create contest is for whoever has one.
  const { runningLeagues = [] } = useLeaguesQuery({ enabled: isAuthenticated });

  const chosenTiles = choice.league?.tiles ?? choice.sport?.tiles;
  const ways = chosenTiles ?? catalog.waysToPlay;
  const playing = sportLeagueChoiceObject(choice);
  const count = { count: ways.length, n: formatNumber(ways.length, locale) };

  return (
    <SportLeagueChooser choice={choice} onPick={() => setOpenType(null)} sports={catalog.sports} testId="how-to-play-leagues">
      <SectionCard
        bare
        help={choice.sport ? sportWord(choice.sport.sport, 'blurb') : displayString('page.contestTypes.howToTapOneTo')}
        testId="how-to-play-formats"
        title={playing ? displayString('page.contestTypes.howToPlayWaysIn', { ...count, playing }) : displayString('page.contestTypes.howToPlayWays', count)}
      >
        <Grid columns={3} onPhone="two">
          {ways.map((way) => (
            <WayToPlayTile
              createLeagues={runningLeagues}
              isOpen={openType === way.contestType}
              key={way.contestType}
              onToggle={() => setOpenType((open) => (open === way.contestType ? null : way.contestType))}
              way={way}
            />
          ))}
        </Grid>
      </SectionCard>
      <HowItWorksStrip shownOn="phone" testId="how-to-play-steps-phone" />
      <ComingUpRow key={choice.sport?.sport ?? 'all'} sport={choice.sport?.sport} testId="how-to-play-coming-up" />
    </SportLeagueChooser>
  );
}
