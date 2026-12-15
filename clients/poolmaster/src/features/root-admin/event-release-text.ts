import { enumLabel } from '@poolmaster/contract/display-strings';
import type { EventReleaseConsequenceDto } from '@/lib/api';
import { plural } from '@/lib/plural';

/**
 * The words for a root admin's release of a draft event (#3300, rules/ux-rules.md §12 item 17):
 * the API sends what it will do as counts and codes (`releaseConsequence` on the event's root
 * admin read) and answers the same when it is done (`releaseEvent`); this file only words them.
 * It counts nothing and adds no clause the answer does not carry.
 */
export const EVENT_RELEASE_WORDS = {
  /** The button on the release checks that opens the confirm. */
  open: 'Release now',
  /** The confirm's title. */
  title: 'Release this event for contests?',
  /** The confirm's action button. */
  confirm: 'Release for contests',
  /** The confirm's action button while the request runs. */
  pending: 'Releasing...',
  /** The confirm's dismiss button. */
  dismiss: 'Keep as a draft',
  /** Why the confirm cannot be taken: the read no longer offers the release. */
  cannot: 'The event can no longer be released as it stands. Close and read its checks again.',
  /** Why the confirm cannot be taken: the event could not be read again, so what the release does is unknown. */
  readFailed: 'We could not read what releasing will do, so it cannot be confirmed.',
} as const;

/** One paragraph saying what the release will do, from the API's answer alone. */
export function eventReleaseText(consequence: EventReleaseConsequenceDto): string {
  return [
    consequence.slotsToStart === 0
      ? 'Commissioners can make contests on none of its slots: none is still to start.'
      : `Commissioners can make contests on its ${plural(consequence.slotsToStart, 'slot')} still to start.`,
    ...(consequence.slotsStarted === 0 ? [] : [`${plural(consequence.slotsStarted, 'slot')} already started and ${consequence.slotsStarted === 1 ? 'is' : 'are'} not served.`]),
    ...(consequence.locksTiers ? ['Its tiers and prices lock for good.'] : []),
    ...(consequence.locksSeeds ? ['Its seeds lock.'] : []),
    `The event becomes ${enumLabel('SportEventStatus', consequence.eventBecomes)}.`,
    consequence.undoable ? 'This can be undone.' : 'It cannot be returned to a draft.',
  ].join(' ');
}
