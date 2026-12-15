import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useMemo } from 'react';
import { getLogger } from '@/lib/logger';
import { useAuth } from '@/features/auth/auth-context';
import { LinkButton, StatusPage } from '@/features/shared/ui';

export function NotFoundPage() {
  const logger = useMemo(() => getLogger().child({ feature: 'not-found-page' }), []);
  const { isAuthenticated } = useAuth();

  useEffect(() => {
    logger.info({ action: 'route.notFound.loaded' }, 'Rendered not-found route');
  }, [logger]);

  return (
    <StatusPage
      action={isAuthenticated ? (
        <LinkButton data-testid="not-found-action" to="/welcome">{displayString('page.appShell.notFoundGoToMy')}</LinkButton>
      ) : (
        <LinkButton data-testid="not-found-action" to="/">{displayString('page.appShell.notFoundSignIn')}</LinkButton>
      )}
      body={displayString('page.appShell.notFoundTheLinkMay')}
      kind="notFound"
      testId="not-found-page"
      title={displayString('page.appShell.notFoundPageNotFound')}
    />
  );
}
