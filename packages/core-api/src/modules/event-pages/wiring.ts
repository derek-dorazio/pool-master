/**
 * The one construction of EventPageService (#1007).
 */
import { contestOpening, type ContestOpeningReader } from '../contest-management/contest-opening';
import { EventPageService, type EventPageServiceDeps } from './service';

export interface EventPageServiceWiring extends Omit<EventPageServiceDeps, 'openings'> {
  /** A reader for one page read (#1316): asked for once per read, so that read's events are read together. */
  openingReader: () => ContestOpeningReader;
}

export function createEventPageService({ openingReader, ...deps }: EventPageServiceWiring): EventPageService {
  return new EventPageService({
    ...deps,
    openings: () => {
      const reader = openingReader();
      return (sportEventId, setup, now) => contestOpening(reader, sportEventId, setup, now);
    },
  });
}
