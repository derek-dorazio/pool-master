import { enumLabel } from '@poolmaster/contract/display-strings';
import type { ActivityJobDto } from '@/lib/api';

/**
 * Activity's job codes (#1879, #1887) in words. The words themselves are the codes' display
 * strings (`enumLabel`, rules/ux-rules.md §16 *Display Strings*); this file holds the lines built
 * from them.
 */

/** Who started it, in words: the trigger, and for an admin or a commissioner their name. */
export function startedByText(job: Pick<ActivityJobDto, 'trigger' | 'startedBy'>): string {
  const trigger = enumLabel('JobTrigger', job.trigger);
  return job.startedBy ? `${trigger} (${job.startedBy.displayName})` : trigger;
}

/** The job's title in its dialog: what it does, and how it stands, such as "Live scores · Failed". */
export function jobTitle(job: Pick<ActivityJobDto, 'type' | 'status'>): string {
  return `${enumLabel('BackgroundJobType', job.type)} · ${enumLabel('BackgroundJobStatus', job.status)}`;
}
