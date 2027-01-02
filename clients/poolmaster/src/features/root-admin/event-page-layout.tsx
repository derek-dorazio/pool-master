import { displayString, enumLabel, eventNameLabel } from '@poolmaster/contract/display-strings';
import { Outlet, useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { sportEventQueryOptions } from '@/features/contests/use-contest-schedule';
import { actionOf, HelpTip, Page, type FactByKind } from '@/features/shared/ui';
import { getEventOverviewOptions, type GetEventOverviewResponse, type SportEventDto, type SportEventOverviewDto } from '@/lib/api';
import type { EventPageContext } from './event-page-context';
import { IssuesSection } from './issues-section';
import { SPORTS_PATH } from './manage-navigation';

/** The way out of an event that is not there: Sports, where every league is listed. */
const TO_SPORTS = { back: { label: displayString('page.pageNames.manageSportsInMenu'), to: SPORTS_PATH } };

/**
 * /manage/sports/:sport/events/:eventId, an event's own page (#1890): its header with its status,
 * dates, venue and sync health, what needs a root admin, then the open view.
 */
export function EventPageLayout() {
  const { eventId = '' } = useParams<{ eventId: string }>();
  return (
    <Page
      failed={displayString('page.rootAdmin.eventFailed')}
      header={({ event, overview }) => ({
        title: eventNameLabel(event),
        titleAside: (
          <HelpTip label={displayString('page.rootAdmin.eventHelpLabel')} testId="root-admin-event-help">
            {displayString('page.rootAdmin.eventHelp')}
          </HelpTip>
        ),
        status: { kind: 'status', enumName: 'SportEventStatus', value: event.status },
        facts: eventFacts(event, overview),
        // The API sends the ready checks only while the event can still be released.
        actions: event.releaseChecks === null
          ? []
          : [actionOf.goes({ label: displayString('page.rootAdmin.eventReleaseChecks'), to: settingsPathOf(event), testId: 'root-admin-event-release' })],
      })}
      loading={displayString('page.rootAdmin.eventLoading')}
      reads={{
        // Every visit reads the event again: its slots move it while a root admin looks at it.
        event: { ...sportEventQueryOptions(eventId), staleTime: 0 },
        overview: { ...getEventOverviewOptions({ path: { eventId } }), select: (answer: GetEventOverviewResponse) => answer.overview },
      }}
      testId="root-admin-event-page"
      wayBack={{ event: TO_SPORTS, overview: TO_SPORTS }}
    >
      {({ event, overview }) => (
        <>
          <IssuesSection
            issues={overview.issues}
            releasePath={() => settingsPathOf(event)}
            sportLeagueId={event.sportLeagueId}
            testId="root-admin-event-issues"
          />
          <Outlet context={{ event, overview, isSynced: event.providerName !== null } satisfies EventPageContext} />
        </>
      )}
    </Page>
  );
}

/** The event's Settings view, whose first section releases it. */
function settingsPathOf(event: Pick<SportEventDto, 'id' | 'sportUrlSegment'>): string {
  return pathTo('manageEventSettings', { sport: event.sportUrlSegment, eventId: event.id });
}

function eventFacts(event: SportEventDto, overview: SportEventOverviewDto): FactByKind[] {
  return [
    { kind: 'dateRange', value: { start: event.startDate, end: event.endDate ?? event.startDate } },
    ...(event.venue ? [{ kind: 'text' as const, text: event.venue }] : []),
    { kind: 'text', text: displayString('page.rootAdmin.syncHealth', { health: enumLabel('SportLeagueSyncHealth', overview.syncHealth) }) },
  ];
}
