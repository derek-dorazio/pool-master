import { useQuery } from '@tanstack/react-query';
import {
  getEventOverviewOptions,
  listEventContestsOptions,
  type ListEventContestsResponse,
  type GetEventOverviewResponse,
} from '@/lib/api';

/** The Event page's header and sync rows (#1890): its syncs, health, issues, release and tier order. */
export function useSportEventOverviewQuery(eventId: string) {
  return useQuery({
    ...getEventOverviewOptions({ path: { eventId } }),
    select: (answer: GetEventOverviewResponse) => answer.overview,
    retry: false,
  });
}

/** The Event page's Contests grid (#1890): every customer contest on the event, across leagues. */
export function useSportEventContestsQuery(eventId: string) {
  return useQuery({
    ...listEventContestsOptions({ path: { eventId } }),
    select: (answer: ListEventContestsResponse) => answer.contests,
    retry: false,
  });
}
