import { Outlet, useParams } from 'react-router';
import type { SportEventOverviewDto } from '@/lib/api';
import type { EventPageContext } from '../event-page-context';
import { sportEventOverviewFixture } from '../sport-test-fixtures';
import { useSportEventQuery } from '../use-sport-event';

/**
 * Test-only stand-in for `EventPageLayout`: reads the route's event and hands an Event page tab
 * the context the page would, without the header's other reads, so a tab's test mocks only what
 * the tab itself reads. Nothing renders until the event has loaded.
 */
export function EventTabOutlet({ isSynced = false, overview = sportEventOverviewFixture() }: { isSynced?: boolean; overview?: SportEventOverviewDto }) {
  const { eventId = '' } = useParams<{ eventId: string }>();
  const eventQuery = useSportEventQuery(eventId);
  if (eventQuery.data === undefined) return null;
  return <Outlet context={{ event: eventQuery.data, overview, isSynced } satisfies EventPageContext} />;
}
