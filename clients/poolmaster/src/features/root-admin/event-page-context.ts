import { useOutletContext } from 'react-router';
import type { SportEventDto, SportEventOverviewDto } from '@/lib/api';

/** What every view of the Event page is about: the event and its overview. */
export type EventPageContext = {
  event: SportEventDto;
  overview: SportEventOverviewDto;
  /** Whether a provider syncs the event: the API names the provider of one it does. */
  isSynced: boolean;
};

/** The Event page context, for a view under `EventPageLayout`. */
export function useEventPage(): EventPageContext {
  return useOutletContext<EventPageContext>();
}
