import { displayString } from '@poolmaster/contract/display-strings';
import { PRODUCT_NAME } from '@poolmaster/contract';
import { Navigate } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { useAuth } from '@/features/auth/auth-context';
import { ComingUpRow } from '@/features/event-pages/coming-up-row';
import { MANAGE_LANDING_PATH } from '@/features/root-admin/manage-navigation';
import { Page } from '@/features/shared/ui';
import { buildLeaguePath, resolveDefaultLeagueCode } from './league-routing';
import { offeredLeaguesQueryOptions } from './use-leagues-query';
import { WelcomeFirstRun } from './welcome-first-run';
import { WelcomeLeaguesSection } from './welcome-leagues-section';

/**
 * Where a signed-in member lands. One league to go to, they are sent there; several and none
 * remembered, they pick one (#2706); none, they are asked to join one or start one (#2705).
 */
export function WelcomePage() {
  const auth = useAuth();

  // A root admin's home is Manage (#658); the member landing below is for everyone else.
  if (auth.isRootAdmin) {
    return <Navigate replace to={MANAGE_LANDING_PATH} />;
  }

  return (
    <Page
      failed={displayString('page.leagues.leaguesWeCouldnT')}
      header={() => ({
        title: auth.user
          ? displayString('page.leagues.leaguesWelcomeNamed', { product: PRODUCT_NAME, name: auth.user.name })
          : displayString('page.leagues.leaguesWelcome', { product: PRODUCT_NAME }),
      })}
      loading={displayString('page.leagues.leaguesLoadingYourLeagues')}
      reads={offeredLeaguesQueryOptions()}
      testId="authenticated-landing"
      wayBack={{ back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } }}
    >
      {(leagues) => {
        if (leagues.length === 0) {
          return (
            <>
              <WelcomeFirstRun />
              <ComingUpRow testId="welcome-coming-up" />
            </>
          );
        }
        // Land only on a league the header selector offers, as the API lists them (#3169): an
        // inactive league is offered only to its commissioner, so no member is sent to one.
        const defaultLeagueCode = resolveDefaultLeagueCode(leagues);
        return defaultLeagueCode === null
          ? <WelcomeLeaguesSection leagues={leagues} />
          : <Navigate replace to={buildLeaguePath(defaultLeagueCode)} />;
      }}
    </Page>
  );
}
