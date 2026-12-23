import { DateDisplay } from '@/features/shared/ui';
import { SLOT_RESETTLE_WORDS } from './slot-resettle-text';

/** "Re-settle queued at …" for a Re-settle finding whose slot has one waiting, at the time the API gives (#3088). */
export function ResettleQueuedAt({ at, testId }: { at: string; testId: string }) {
  return <span data-testid={testId}>{SLOT_RESETTLE_WORDS.queuedAt} <DateDisplay tone="inherit" value={at} /></span>;
}
