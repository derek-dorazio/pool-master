import { displayString } from '@poolmaster/contract/display-strings';
import { useAuth } from '@/features/auth/auth-context';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { LandingSection } from '@/features/event-pages/components';
import { actionOf, CreateButton, Page, QueryState } from '@/features/shared/ui';
import { useHowToPlayCatalogQuery } from './contest-catalog';
import { HowItWorksStrip } from './components';
import { howToPlayClosingTitle } from './public-headlines';
import { WaysToPlay } from './ways-to-play';

/** Where a signed-out visitor makes an account: the landing page, opened on its register form. */
const registerLink = () => ({
  label: displayString('page.contestTypes.howToCreateYourAccount'),
  state: { authMode: 'register' },
  testId: 'how-to-play-register',
  to: pathTo('landing'),
});

/**
 * How to Play (#803, #878, #1701): every way to play, for every visitor, signed in or not. The ways
 * to play stand beside every sport and league, and choosing one narrows them; the choice is kept in
 * the link. A commissioner can start a contest from any of them.
 */
export function HowToPlayPage() {
  const { isAuthenticated } = useAuth();
  const catalogQuery = useHowToPlayCatalogQuery();
  const register = registerLink();

  return (
    <Page
      header={{
        actions: isAuthenticated
          ? actionOf.goes({ label: displayString('page.contestTypes.howToGoToYour'), testId: 'how-to-play-leagues', to: pathTo('welcome') })
          : actionOf.create(register),
        title: displayString('page.contestTypes.howToHowToPlay'),
      }}
      testId="how-to-play-page"
    >
      {/* On a computer the steps lead, slim; on a phone they follow the ways to play. */}
      <HowItWorksStrip shownOn="computer" testId="how-to-play-steps" />
      <QueryState
        error={displayString('page.contestTypes.howToWeCouldnT')}
        loading={displayString('page.contestTypes.howToLoadingTheWays')}
        query={catalogQuery}
        size="tile"
        testId="how-to-play-catalog"
      >
        {(catalog) => <WaysToPlay catalog={catalog} />}
      </QueryState>
      {isAuthenticated ? null : (
        <LandingSection testId="how-to-play-cta" title={howToPlayClosingTitle()}>
          <CreateButton data-testid={register.testId} label={register.label} state={register.state} to={register.to} />
        </LandingSection>
      )}
    </Page>
  );
}
