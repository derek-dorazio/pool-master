import { displayString } from '@poolmaster/contract/display-strings';
import { DateDisplay } from '@/features/shared/ui';

/** "Re-settle queued at …" for an override whose slot has one waiting, at the time the API gives (#3088). */
export function ResettleQueuedAt({ at, testId }: { at: string; testId: string }) {
  return <span data-testid={testId}>{displayString('page.rootAdmin.resettleQueuedAt')} <DateDisplay tone="inherit" value={at} /></span>;
}
