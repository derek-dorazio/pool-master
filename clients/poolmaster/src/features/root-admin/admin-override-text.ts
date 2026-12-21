import type { AutomaticResettleDto, ConsequenceContestReachDto } from '@/lib/api';
import { plural } from '@/lib/plural';

/**
 * The words of a root admin override's confirm (#3281, #3346; rules/ux-rules.md §12 items 17 and
 * 18) that the API's answer carries as counts and codes: the automatic Re-settle a change is
 * followed by, and why an action is no longer offered. It counts nothing and adds no clause the
 * answer has no field for.
 */
export const ADMIN_OVERRIDE_WORDS = {
  /** Why the confirm cannot be taken: the override no longer offers the action. */
  notOffered: 'This is no longer possible for this entry. Close and reload to see where it stands.',
  /** Why the confirm cannot be taken: the answer's `yearClosed`. */
  yearClosed: 'Every contest this result settled is in a championship year its league has closed, so the value can no longer be changed.',
  /** The toast's line once the action's answer names the Re-settle it left waiting, before its due time. */
  resettleQueued: 'Re-settle queued for',
} as const;

function reach(value: ConsequenceContestReachDto): string {
  return `${plural(value.contests, 'contest')} in ${plural(value.leagues, 'league')}`;
}

/**
 * The automatic Re-settle a change is followed by, from the answer's `automaticResettle` alone,
 * as a clause that follows the change's own sentence; nothing where no contest settled on the value.
 */
export function automaticResettleText(resettle: AutomaticResettleDto | null): string {
  if (resettle === null) return '';
  return [
    '',
    `Contests have settled on this result, so its slot settles again by itself after the change, reaching ${reach(resettle.resettles)}.`,
    ...(resettle.standsYearClosed.contests === 0 ? [] : [`${reach(resettle.standsYearClosed)} stand as they are: their leagues have closed the year.`]),
    'The root admins are emailed how it ended, and each league\'s commissioners where its results change.',
  ].join(' ');
}
