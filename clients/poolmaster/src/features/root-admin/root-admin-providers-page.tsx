import { LinkButton } from '@/features/shared/ui';
import { LOAD_DOCUMENT_PATH } from './manage-navigation';
import { providersCountLine } from './provider-facts';
import { ProviderLeaguesSection } from './provider-leagues-section';
import { ProvidersSection } from './providers-section';
import { SyncSchedulesSection } from './sync-schedules-section';
import { useHealthyProviderCount } from './use-providers-query';
import { ManagePageHeader } from './manage-page-header';

/**
 * /manage/providers (#1873): the sports data providers with their health from their sync runs and their settings,
 * their own leagues (#1997), and the one sync schedule every sport league follows, with Load a document in the header
 * (#3282), for a provider that takes documents. Findings is its own top menu item (#3308). Root admin, desktop only.
 */
export function RootAdminProvidersPage() {
  const healthyProviderCount = useHealthyProviderCount();
  return (
    <section className="space-y-6" data-testid="root-admin-providers-page">
      <ManagePageHeader
        help="The sports data providers, the provider leagues each one offers, and the schedule every sync runs on. Findings lists what the syncs found that needs a root admin."
        helpLabel="About providers"
        actions={(
          <LinkButton data-testid="root-admin-open-load-document-page" to={LOAD_DOCUMENT_PATH} variant="secondary">
            Load a document
          </LinkButton>
        )}
        meta={healthyProviderCount === undefined
          ? undefined
          : <span data-testid="root-admin-providers-counts">{providersCountLine(healthyProviderCount)}</span>}
        testId="root-admin-providers-header"
        title="Providers"
      />
      <ProvidersSection />
      <ProviderLeaguesSection />
      <SyncSchedulesSection />
    </section>
  );
}
