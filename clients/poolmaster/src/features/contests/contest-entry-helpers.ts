import { ContestStatus } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto } from '@/lib/api';

/**
 * The entry page says what an open contest means for this entry: its picks can change until
 * entries close, or, where the API says members do not pick (`membersPick`), it is open until the
 * draw. Every other status reads as it does on every contest page.
 */
export function getContestPhaseLabel(contest: Pick<ContestDetailDto, 'membersPick' | 'status'>, entriesOpen: boolean): string {
  if (entriesOpen) {
    return contest.membersPick
      ? displayString('page.contests.phaseEditable')
      : displayString('page.contests.phaseOpenUntilDraw');
  }
  // Still OPEN past its start means the event has teed off and the In Progress update is late.
  return contest.status === ContestStatus.OPEN ? displayString('page.contests.phaseEntriesClosed') : enumLabel('ContestStatus', contest.status);
}
